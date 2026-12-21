import { AppError } from '../../errors/appError.js';
import { presentCreatedOrder, presentOrderForRole } from './presenter.js';
import {
  createOrderRecords,
  findMenuItemsByIds,
  findOrderExists,
  findOrderForActor,
  findRestaurantById,
} from './repository.js';
import { MAX_PG_INT } from './validation.js';

export function priceOrderItems({ restaurantId, requestedItems, menuItems }) {
  const menuById = new Map(menuItems.map(item => [item.id, item]));
  let total = 0n;
  const maxInt = BigInt(MAX_PG_INT);
  const pricedItems = [];

  for (const requested of requestedItems) {
    const menuItem = menuById.get(requested.menu_item_id);
    if (!menuItem) {
      throw AppError.badRequest('INVALID_INPUT', 'One or more menu items were not found');
    }
    if (menuItem.restaurantId !== restaurantId) {
      throw AppError.badRequest(
        'MIXED_RESTAURANT_ITEMS',
        'All order items must belong to the selected restaurant',
      );
    }

    const lineTotal = BigInt(menuItem.price) * BigInt(requested.quantity);
    if (lineTotal <= 0n || lineTotal > maxInt) {
      throw AppError.badRequest('INVALID_INPUT', 'Order total exceeds supported limit');
    }

    total += lineTotal;
    if (total > maxInt) {
      throw AppError.badRequest('INVALID_INPUT', 'Order total exceeds supported limit');
    }

    pricedItems.push({
      menuItemId: menuItem.id,
      name: menuItem.name,
      unitPrice: menuItem.price,
      quantity: requested.quantity,
    });
  }

  return { pricedItems, total: Number(total) };
}

export async function createOrder({ prisma, customerId, input }) {
  const created = await prisma.$transaction(async tx => {
    const restaurant = await findRestaurantById(tx, input.restaurantId);
    if (!restaurant) {
      throw AppError.notFound('NOT_FOUND', 'Restaurant not found');
    }

    const requestedIds = input.items.map(item => item.menu_item_id);
    const menuItems = await findMenuItemsByIds(tx, requestedIds);
    const { pricedItems, total } = priceOrderItems({
      restaurantId: input.restaurantId,
      requestedItems: input.items,
      menuItems,
    });

    return createOrderRecords(tx, {
      customerId,
      restaurantId: input.restaurantId,
      dropLat: input.dropoff.lat,
      dropLng: input.dropoff.lng,
      total,
      items: pricedItems,
    });
  });

  return presentCreatedOrder(created);
}

export async function getOrderForActor({ prisma, actor, orderId }) {
  const order = await findOrderForActor(prisma, actor, orderId);
  if (!order) {
    const exists = await findOrderExists(prisma, orderId);
    if (exists) {
      throw AppError.forbidden('FORBIDDEN', 'You do not have permission to access this resource');
    }
    throw AppError.notFound('NOT_FOUND', 'Order not found');
  }

  return presentOrderForRole(order, actor.role);
}
