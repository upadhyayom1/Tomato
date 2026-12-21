import { z } from 'zod';
import { AppError } from '../../errors/appError.js';
import { MAX_PG_INT } from '../orders/validation.js';

const webhookEventSchema = z.object({
  id: z.string().trim().min(1).max(255),
  type: z.string().min(1),
  data: z.object({
    order_id: z.uuid(),
    amount: z.int().min(1).max(MAX_PG_INT),
  }),
});

export function parsePaymentWebhookBody(rawBody) {
  let json;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw AppError.badRequest('INVALID_JSON', 'Malformed JSON body');
  }

  const parsed = webhookEventSchema.safeParse(json);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path.join('.') || 'body'))];
    throw AppError.badRequest('INVALID_INPUT', 'Invalid payment webhook payload: ' + fields.join(', '));
  }

  if (parsed.data.type !== 'payment.succeeded') {
    throw AppError.badRequest('UNSUPPORTED_EVENT_TYPE', 'Unsupported payment event type');
  }

  return {
    id: parsed.data.id,
    type: parsed.data.type,
    orderId: parsed.data.data.order_id,
    amount: parsed.data.data.amount,
  };
}
