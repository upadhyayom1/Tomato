import { orderAccessWhere } from '../auth/authorization.js';

export function findRestaurantById(db, restaurantId) {
  return db.restaurant.findUnique({
    where: { id: restaurantId },
    select: { id: true, lat: true, lng: true },
  });
}

export function findMenuItemsByIds(db, menuItemIds) {
  return db.menuItem.findMany({
    where: { id: { in: menuItemIds } },
    select: { id: true, restaurantId: true, name: true, price: true },
  });
}

export function findIdempotencyRecord(db, { customerId, key }) {
  return db.idempotencyRecord.findUnique({
    where: {
      customerId_key: { customerId, key },
    },
    select: {
      fingerprint: true,
      response: true,
      orderId: true,
    },
  });
}

export async function createOrderRecords(
  tx,
  { customerId, restaurantId, dropLat, dropLng, total, items, idempotencyKey, fingerprint, buildResponse },
) {
  // Insert the order and its dependent records in one round trip. The
  // idempotency record below remains in this same transaction.
  const [order] = await tx.$queryRaw`
    WITH placed AS (
      INSERT INTO "Order" (id, "customerId", "restaurantId", "dropLat", "dropLng", total)
      VALUES (gen_random_uuid(), ${customerId}::uuid, ${restaurantId}::uuid,
              ${dropLat}, ${dropLng}, ${total}::int)
      RETURNING *
    ), lines AS (
      INSERT INTO "OrderItem" ("orderId", "menuItemId", "unitPrice", quantity)
      SELECT p.id, item."menuItemId", item."unitPrice", item.quantity
      FROM placed p CROSS JOIN jsonb_to_recordset(${JSON.stringify(items)}::jsonb)
        AS item("menuItemId" uuid, "unitPrice" int, quantity int)
    ), history AS (
      INSERT INTO "StatusChange" (id, "orderId", status)
      SELECT gen_random_uuid(), id, status FROM placed
    ), bill AS (
      INSERT INTO "Payment" ("orderId") SELECT id FROM placed
      RETURNING status
    )
    SELECT p.*, bill.status AS "paymentStatus" FROM placed p CROSS JOIN bill
  `;
  const created = { ...order, items };

  if (idempotencyKey && fingerprint && buildResponse) {
    const response = buildResponse(created);
    await tx.idempotencyRecord.create({
      data: {
        customerId,
        key: idempotencyKey,
        fingerprint,
        response,
        orderId: order.id,
      },
    });
    return { ...created, response };
  }

  return created;
}

export function findOrderForActor(db, actor, orderId) {
  return db.order.findFirst({
    where: orderAccessWhere(actor, orderId),
    select: {
      id: true,
      customerId: true,
      restaurantId: true,
      dropLat: true,
      dropLng: true,
      total: true,
      status: true,
      createdAt: true,
      restaurant: { select: { lat: true, lng: true } },
      payment: { select: { status: true } },
      items: {
        orderBy: { menuItemId: 'asc' },
        select: {
          menuItemId: true,
          unitPrice: true,
          quantity: true,
          menuItem: { select: { name: true } },
        },
      },
      history: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { status: true, createdAt: true },
      },
      offers: {
        where: { assignment: { is: { releasedAt: null } } },
        take: 1,
        select: { riderId: true },
      },
    },
  });
}

export function findOrderExists(db, orderId) {
  return db.order.findUnique({
    where: { id: orderId },
    select: { id: true },
  });
}

// Serialize order writers while allowing FK checks from a sibling route's
// stop inserts. FOR UPDATE can deadlock those checks against the rider lock.
export async function lockOrderForTransition(tx, orderId) {
  const rows = await tx.$queryRaw`
    SELECT id, "customerId", "restaurantId", total, status
    FROM "Order"
    WHERE id = ${orderId}::uuid
    FOR NO KEY UPDATE
  `;
  return rows[0] ?? null;
}

export async function lockPaymentForOrder(tx, orderId) {
  const rows = await tx.$queryRaw`
    SELECT "orderId", status
    FROM "Payment"
    WHERE "orderId" = ${orderId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export function findActiveAssignmentForOrder(tx, orderId) {
  return tx.assignment.findFirst({
    where: { orderId, releasedAt: null },
    select: { offerId: true, orderId: true, riderId: true },
  });
}

export function findLatestAssignmentForOrder(tx, orderId) {
  return tx.assignment.findFirst({
    where: { orderId },
    orderBy: [{ assignedAt: 'desc' }, { offerId: 'desc' }],
    select: { offerId: true, orderId: true, riderId: true, releasedAt: true },
  });
}

export function findPendingOfferMetaForOrder(tx, orderId) {
  return tx.offer.findFirst({
    where: { orderId, status: 'PENDING' },
    select: { id: true, riderId: true },
  });
}

export async function lockRidersInOrder(tx, riderIds) {
  const uniqueSorted = [...new Set(riderIds)].sort();
  if (uniqueSorted.length === 0) return [];
  return tx.$queryRaw`
    SELECT id, reserved, active
    FROM "Rider"
    WHERE id = ANY(${uniqueSorted}::uuid[])
    ORDER BY id ASC
    FOR UPDATE
  `;
}

export async function releaseActiveAssignment(tx, { offerId, riderId }) {
  const released = await tx.$queryRaw`
    UPDATE "Assignment"
    SET "releasedAt" = clock_timestamp()
    WHERE "offerId" = ${offerId}::uuid AND "releasedAt" IS NULL
    RETURNING "offerId"
  `;
  if (released.length === 1) {
    const updatedRiders = await tx.$queryRaw`
      UPDATE "Rider"
      SET active = active - 1
      WHERE id = ${riderId}::uuid AND active > 0
      RETURNING id
    `;
    if (updatedRiders.length !== 1) {
      throw new Error('ACTIVE_COUNTER_UNDERFLOW');
    }
    return true;
  }
  return false;
}

export async function cancelPendingOfferAndReleaseSlot(tx, { offerId, riderId }) {
  const locked = await tx.$queryRaw`
    SELECT id, status
    FROM "Offer"
    WHERE id = ${offerId}::uuid
    FOR UPDATE
  `;
  if (!locked[0] || locked[0].status !== 'PENDING') return false;

  await tx.$queryRaw`
    UPDATE "Offer"
    SET status = 'CANCELLED'
    WHERE id = ${offerId}::uuid AND status = 'PENDING'
  `;
  const updatedRiders = await tx.$queryRaw`
    UPDATE "Rider"
    SET reserved = reserved - 1
    WHERE id = ${riderId}::uuid AND reserved > 0
    RETURNING id
  `;
  if (updatedRiders.length !== 1) {
    throw new Error('RESERVATION_COUNTER_UNDERFLOW');
  }
  return true;
}

export async function applyOrderStatusTransition(tx, { orderId, previousStatus, nextStatus }) {
  // Order is already locked and authorized. Derive history and the
  // outbox payload from the updated row, using the same timestamp for both.
  const eventType = nextStatus === 'READY' ? 'ORDER_READY' : 'ORDER_STATUS_CHANGED';
  const [result] = await tx.$queryRaw`
    WITH changed AS (
      UPDATE "Order" SET status = ${nextStatus}::"OrderStatus"
      WHERE id = ${orderId}::uuid
      RETURNING id, status, total
    ), history AS (
      INSERT INTO "StatusChange" (id, "orderId", status, "createdAt")
      SELECT gen_random_uuid(), id, status, clock_timestamp() FROM changed
      RETURNING "orderId", status, "createdAt"
    ), event AS (
      INSERT INTO "OutboxEvent" (id, "orderId", type, payload)
      SELECT gen_random_uuid(), "orderId", ${eventType}, jsonb_build_object(
        'order_id', "orderId", 'previous_status', ${previousStatus}::text,
        'status', status, 'occurred_at', "createdAt"
      ) FROM history
      RETURNING id
    )
    SELECT c.id, c.status, c.total, h."createdAt", event.id AS "outboxId"
    FROM changed c CROSS JOIN history h CROSS JOIN event
  `;
  return {
    id: result.id,
    status: result.status,
    previous_status: previousStatus,
    total: result.total,
    updated_at: result.createdAt.toISOString(),
    outbox_event_id: result.outboxId,
    outbox_event_type: eventType,
  };
}
