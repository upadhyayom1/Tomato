import { orderAccessWhere } from '../auth/authorization.js';

export async function findRestaurantById(tx, restaurantId) {
  const [row] = await tx.sql`SELECT id FROM "Restaurant" WHERE id = ${restaurantId}::uuid`;
  return row;
}

export function findMenuItemsByIds(tx, menuItemIds) {
  return tx.sql`
    SELECT id, "restaurantId", name, price FROM "MenuItem"
    WHERE id = ANY(${menuItemIds}::uuid[])
  `;
}

export async function findIdempotencyRecord(db, { customerId, key }) {
  const [row] = await db.sql`
    SELECT fingerprint, response, "orderId" FROM "IdempotencyRecord"
    WHERE "customerId" = ${customerId}::uuid AND key = ${key}
  `;
  return row;
}

export async function createOrderRecords(
  tx,
  { customerId, restaurantId, dropLat, dropLng, total, items, idempotencyKey, fingerprint, buildResponse },
) {
  // Insert the order and its dependent records in one round trip. The
  // idempotency record below remains in this same transaction.
  const [order] = await tx.sql`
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
    await tx.sql`
      INSERT INTO "IdempotencyRecord" ("customerId", key, fingerprint, response, "orderId")
      VALUES (${customerId}::uuid, ${idempotencyKey}, ${fingerprint},
              ${JSON.stringify(response)}::jsonb, ${order.id}::uuid)
    `;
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
  const rows = await tx.sql`
    SELECT id, "customerId", "restaurantId", total, status
    FROM "Order"
    WHERE id = ${orderId}::uuid
    FOR NO KEY UPDATE
  `;
  return rows[0] ?? null;
}

export async function lockPaymentForOrder(tx, orderId) {
  const rows = await tx.sql`
    SELECT "orderId", status
    FROM "Payment"
    WHERE "orderId" = ${orderId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function findActiveAssignmentForOrder(tx, orderId) {
  const [row] = await tx.sql`
    SELECT "offerId", "orderId", "riderId" FROM "Assignment"
    WHERE "orderId" = ${orderId}::uuid AND "releasedAt" IS NULL
  `;
  return row;
}

export async function findLatestAssignmentForOrder(tx, orderId) {
  const [row] = await tx.sql`
    SELECT "offerId", "orderId", "riderId", "releasedAt" FROM "Assignment"
    WHERE "orderId" = ${orderId}::uuid ORDER BY "assignedAt" DESC, "offerId" DESC LIMIT 1
  `;
  return row;
}

export async function findPendingOfferMetaForOrder(tx, orderId) {
  const [row] = await tx.sql`
    SELECT id, "riderId" FROM "Offer" WHERE "orderId" = ${orderId}::uuid AND status = 'PENDING'
  `;
  return row;
}

export async function lockRidersInOrder(tx, riderIds) {
  const uniqueSorted = [...new Set(riderIds)].sort();
  if (uniqueSorted.length === 0) return [];
  return tx.sql`
    SELECT id, reserved, active
    FROM "Rider"
    WHERE id = ANY(${uniqueSorted}::uuid[])
    ORDER BY id ASC
    FOR UPDATE
  `;
}

export async function releaseActiveAssignment(tx, { offerId, riderId }) {
  const released = await tx.sql`
    UPDATE "Assignment"
    SET "releasedAt" = clock_timestamp()
    WHERE "offerId" = ${offerId}::uuid AND "releasedAt" IS NULL
    RETURNING "offerId"
  `;
  if (released.length === 1) {
    const updatedRiders = await tx.sql`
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
  const locked = await tx.sql`
    SELECT id, status
    FROM "Offer"
    WHERE id = ${offerId}::uuid
    FOR UPDATE
  `;
  if (!locked[0] || locked[0].status !== 'PENDING') return false;

  await tx.sql`
    UPDATE "Offer"
    SET status = 'CANCELLED'
    WHERE id = ${offerId}::uuid AND status = 'PENDING'
  `;
  const updatedRiders = await tx.sql`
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
  const [result] = await tx.sql`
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
