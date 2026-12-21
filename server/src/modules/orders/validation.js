import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors/appError.js';

export const MAX_PG_INT = 2_147_483_647;
export const ORDER_CURRENCY = 'INR';

const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(value => !/[\r\n\0]/.test(value), 'Invalid header characters');

const orderIdSchema = z.uuid();

const statusTransitionSchema = z.strictObject({
  status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']),
});

const createOrderSchema = z.strictObject({
  restaurant_id: z.uuid(),
  items: z
    .array(
      z.strictObject({
        menu_item_id: z.uuid(),
        quantity: z.int().min(1).max(MAX_PG_INT),
      }),
    )
    .min(1)
    .max(100),
  dropoff: z.strictObject({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
  }),
});

export function validateIdempotencyKey(rawHeader) {
  const parsed = idempotencyKeySchema.safeParse(rawHeader);
  if (!parsed.success) {
    throw AppError.badRequest(
      'INVALID_IDEMPOTENCY_KEY',
      'A valid Idempotency-Key header (1-255 characters) is required',
    );
  }
  return parsed.data;
}

export function validateOrderId(rawId) {
  const parsed = orderIdSchema.safeParse(rawId);
  if (!parsed.success) {
    throw AppError.badRequest('INVALID_INPUT', 'Invalid order id');
  }
  return parsed.data;
}

export function validateStatusTransitionInput(body) {
  const parsed = statusTransitionSchema.safeParse(body);
  if (!parsed.success) {
    throw AppError.badRequest(
      'INVALID_INPUT',
      'Invalid status transition payload',
    );
  }
  return { targetStatus: parsed.data.status };
}

export function normalizeOrderItems(items) {
  const quantities = new Map();

  for (const item of items) {
    const previous = quantities.get(item.menu_item_id) ?? 0;
    const combined = previous + item.quantity;
    if (!Number.isSafeInteger(combined) || combined > MAX_PG_INT) {
      throw AppError.badRequest('INVALID_INPUT', 'Order item quantity exceeds supported limit');
    }
    quantities.set(item.menu_item_id, combined);
  }

  return [...quantities.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([menu_item_id, quantity]) => ({ menu_item_id, quantity }));
}

export function computeOrderFingerprint({ restaurantId, items, dropoff }) {
  const canonical = JSON.stringify({
    restaurant_id: restaurantId,
    items: items.map(item => ({
      menu_item_id: item.menu_item_id,
      quantity: item.quantity,
    })),
    dropoff: {
      lat: dropoff.lat === 0 ? 0 : dropoff.lat,
      lng: dropoff.lng === 0 ? 0 : dropoff.lng,
    },
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function validateCreateOrderInput(body) {
  const parsed = createOrderSchema.safeParse(body);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path.join('.') || 'body'))];
    throw AppError.badRequest(
      'INVALID_INPUT',
      'Invalid order payload: ' + fields.join(', '),
    );
  }

  return {
    restaurantId: parsed.data.restaurant_id,
    items: normalizeOrderItems(parsed.data.items),
    dropoff: parsed.data.dropoff,
  };
}
