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
  const order = await tx.order.create({
    data: {
      customerId,
      restaurantId,
      dropLat,
      dropLng,
      total,
      status: 'PLACED',
    },
    select: {
      id: true,
      customerId: true,
      restaurantId: true,
      dropLat: true,
      dropLng: true,
      total: true,
      status: true,
      createdAt: true,
    },
  });

  await tx.orderItem.createMany({
    data: items.map(item => ({
      orderId: order.id,
      menuItemId: item.menuItemId,
      unitPrice: item.unitPrice,
      quantity: item.quantity,
    })),
  });

  await tx.statusChange.create({
    data: {
      orderId: order.id,
      status: 'PLACED',
    },
  });

  const payment = await tx.payment.create({
    data: {
      orderId: order.id,
      status: 'PENDING',
    },
    select: { status: true },
  });

  const created = {
    ...order,
    items,
    paymentStatus: payment.status,
  };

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
  const updated = await tx.order.update({
    where: { id: orderId },
    data: { status: nextStatus },
    select: { id: true, status: true, total: true },
  });

  const history = await tx.statusChange.create({
    data: { orderId, status: nextStatus },
    select: { createdAt: true },
  });

  const eventType = nextStatus === 'READY' ? 'ORDER_READY' : 'ORDER_STATUS_CHANGED';
  const outboxEvent = await tx.outboxEvent.create({
    data: {
      orderId,
      type: eventType,
      payload: {
        order_id: orderId,
        previous_status: previousStatus,
        status: nextStatus,
        occurred_at: history.createdAt.toISOString(),
      },
    },
    select: { id: true, type: true },
  });

  return {
    id: updated.id,
    status: updated.status,
    previous_status: previousStatus,
    total: updated.total,
    updated_at: history.createdAt.toISOString(),
    outbox_event_id: outboxEvent.id,
    outbox_event_type: outboxEvent.type,
  };
}
