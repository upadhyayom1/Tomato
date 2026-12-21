import { ROLES } from '../auth/roles.js';
import { ORDER_CURRENCY } from './validation.js';

export function presentCreatedOrder(order) {
  return {
    id: order.id,
    status: order.status,
    total: order.total,
    currency: ORDER_CURRENCY,
    restaurant_id: order.restaurantId,
    dropoff: { lat: order.dropLat, lng: order.dropLng },
    items: order.items.map(item => ({
      menu_item_id: item.menuItemId,
      name: item.name,
      unit_price: item.unitPrice,
      quantity: item.quantity,
    })),
    payment_status: order.paymentStatus,
    created_at: order.createdAt.toISOString(),
  };
}

export function presentOrderForRole(order, role) {
  const activeOffer = order.offers?.[0] ?? null;
  const assignedRiderId = activeOffer?.riderId ?? null;

  const base = {
    id: order.id,
    status: order.status,
    total: order.total,
    currency: ORDER_CURRENCY,
    restaurant_id: order.restaurantId,
    pickup: { lat: order.restaurant.lat, lng: order.restaurant.lng },
    dropoff: { lat: order.dropLat, lng: order.dropLng },
    items: order.items.map(item => ({
      menu_item_id: item.menuItemId,
      name: item.menuItem.name,
      unit_price: item.unitPrice,
      quantity: item.quantity,
    })),
    assigned_rider_id: assignedRiderId,
    history: order.history.map(entry => ({
      status: entry.status,
      at: entry.createdAt.toISOString(),
    })),
    created_at: order.createdAt.toISOString(),
  };

  if (role === ROLES.ADMIN) {
    return {
      ...base,
      customer_id: order.customerId,
      payment_status: order.payment?.status ?? null,
    };
  }

  if (role === ROLES.CUSTOMER || role === ROLES.RESTAURANT) {
    return {
      ...base,
      payment_status: order.payment?.status ?? null,
    };
  }

  // Riders see delivery details only—no customer identity or payment status.
  return base;
}
