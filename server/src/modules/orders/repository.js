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

export async function createOrderRecords(
  tx,
  { customerId, restaurantId, dropLat, dropLng, total, items },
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

  return {
    ...order,
    items,
    paymentStatus: payment.status,
  };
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
