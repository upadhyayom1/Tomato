import type { DeliveryOffer, LatLng, Order, OrderStatus, PaymentStatus } from '../types/domain';

/**
 * Formats integer minor currency units (paise) into Indian Rupees (INR).
 */
export function formatINR(paise: number | null | undefined): string {
  if (paise == null || Number.isNaN(paise)) return '—';
  const rupees = paise / 100;
  const hasDecimals = paise % 100 !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(rupees);
}

/**
 * Strict backend order state machine transitions.
 * CANCELLED is a separate terminal state allowed prior to delivery.
 */
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export function canRestaurantAccept(order: Pick<Order, 'status' | 'paymentStatus'>): boolean {
  return order.status === 'PLACED' && order.paymentStatus === 'PAID';
}

export function canTransitionOrderStatus(
  current: OrderStatus,
  next: OrderStatus,
  paymentStatus: PaymentStatus
): { allowed: boolean; reason?: string } {
  if (next === 'ACCEPTED' && paymentStatus !== 'PAID') {
    return {
      allowed: false,
      reason: 'Unpaid orders cannot be accepted. Confirm payment first.',
    };
  }
  const allowedNext = ALLOWED_TRANSITIONS[current] ?? [];
  if (!allowedNext.includes(next)) {
    return {
      allowed: false,
      reason: `Cannot transition order from ${current} to ${next}.`,
    };
  }
  return { allowed: true };
}

export function getOfferRemainingSeconds(expiresAtIso: string, nowMs: number = Date.now()): number {
  const expiresMs = Date.parse(expiresAtIso);
  if (Number.isNaN(expiresMs)) return 0;
  return Math.max(0, Math.ceil((expiresMs - nowMs) / 1000));
}

export function canRiderAcceptOffer(
  offer: Pick<DeliveryOffer, 'expiresAt'>,
  assignedCount: number,
  maxCapacity: number,
  nowMs: number = Date.now()
): { allowed: boolean; reason?: string } {
  if (getOfferRemainingSeconds(offer.expiresAt, nowMs) <= 0) {
    return { allowed: false, reason: 'This delivery offer has expired.' };
  }
  if (assignedCount >= maxCapacity) {
    return {
      allowed: false,
      reason: `Capacity reached (${assignedCount} of ${maxCapacity} orders).`,
    };
  }
  return { allowed: true };
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Bearing angle in degrees (0 = North, 90 = East, 180 = South, 270 = West).
 */
export function computeBearingDeg(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const dLng = toRad(to.lng - from.lng);
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function interpolateLatLng(from: LatLng, to: LatLng, t: number): LatLng {
  const clamped = Math.max(0, Math.min(1, t));
  return {
    lat: from.lat + (to.lat - from.lat) * clamped,
    lng: from.lng + (to.lng - from.lng) * clamped,
  };
}

export function formatDistance(meters: number | null | undefined): string {
  if (meters == null || Number.isNaN(meters)) return '—';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(Math.round(meters / 100) / 10).toFixed(1)} km`;
}

export function formatElapsedSince(isoDate: string, nowMs: number = Date.now()): string {
  const ms = Date.parse(isoDate);
  if (Number.isNaN(ms)) return '—';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  return `${hrs}h ${diffMin % 60}m ago`;
}

export interface TimelineStep {
  key: string;
  label: string;
  state: 'done' | 'active' | 'pending' | 'cancelled';
}

/**
 * Synchronizes customer-facing vertical progress timeline directly with
 * the backend's separate order status, payment status, and assignment status.
 */
export function buildCustomerTimeline(order: Order): TimelineStep[] {
  const isCancelled = order.status === 'CANCELLED';
  const orderIdxMap: Record<OrderStatus, number> = {
    PLACED: 0,
    ACCEPTED: 1,
    READY: 2,
    PICKED_UP: 3,
    DELIVERED: 4,
    CANCELLED: -1,
  };
  const idx = orderIdxMap[order.status];
  const isPaid = order.paymentStatus === 'PAID';
  const hasRider = Boolean(order.riderId);

  const steps: { key: string; label: string; done: boolean; active: boolean }[] = [
    { key: 'placed', label: 'Order placed', done: true, active: idx === 0 && !isPaid },
    {
      key: 'paid',
      label: 'Payment confirmed',
      done: isPaid,
      active: idx === 0 && isPaid,
    },
    { key: 'accepted', label: 'Restaurant accepted', done: idx >= 1, active: idx === 1 },
    { key: 'preparing', label: 'Preparing food', done: idx >= 2, active: idx === 1 },
    {
      key: 'ready',
      label: 'Ready for pickup',
      done: idx >= 2,
      active: idx === 2 && !hasRider,
    },
    {
      key: 'rider_assigned',
      label: 'Rider assigned',
      done: hasRider || idx >= 3,
      active: idx === 2 && hasRider,
    },
    { key: 'picked_up', label: 'Picked up', done: idx >= 3, active: idx === 3 },
    {
      key: 'on_way',
      label: 'On the way',
      done: idx >= 4,
      active: idx === 3,
    },
    { key: 'delivered', label: 'Delivered', done: idx >= 4, active: false },
  ];

  return steps.map((s) => ({
    key: s.key,
    label: s.label,
    state: isCancelled ? (s.done ? 'done' : 'cancelled') : s.done ? (s.active ? 'active' : 'done') : s.active ? 'active' : 'pending',
  }));
}

export function getStatusLabel(status: OrderStatus): string {
  switch (status) {
    case 'PLACED':
      return 'Placed';
    case 'ACCEPTED':
      return 'Preparing';
    case 'READY':
      return 'Ready';
    case 'PICKED_UP':
      return 'On the way';
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Cancelled';
  }
}

export function getAssignmentLabel(order: Pick<Order, 'assignmentStatus' | 'status'>): string {
  if (order.status === 'DELIVERED') return 'Delivered';
  if (order.status === 'CANCELLED') return 'Cancelled';
  switch (order.assignmentStatus) {
    case 'SEARCHING':
      return 'Finding rider';
    case 'OFFERED':
      return 'Rider notified';
    case 'ASSIGNED':
      return 'Rider assigned';
    case 'ARRIVING_PICKUP':
      return 'Rider arriving';
    case 'ARRIVED_PICKUP':
      return 'Rider arrived';
    case 'EN_ROUTE_DROP':
      return 'En route to customer';
    case 'UNASSIGNED':
    default:
      return 'Unassigned';
  }
}

export function generateIdempotencyKey(prefix = 'ord'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

// Match the API's 1.2 road factor and 4 m/s speed. Preparation and
// assignment time are unknown until the kitchen and rider respond.
export function kitchenTiming(order: Order): string {
  if (order.status === 'READY') {
    const seconds = order.pickupEtaSeconds;
    if (seconds == null) return 'Waiting for GPS';
    if (seconds === 0) return 'At kitchen';
    return seconds < 60 ? 'Pickup in <1 min' : 'Pickup in ' + Math.ceil(seconds / 60) + ' min';
  }
  if (order.etaMinutes == null) return 'Waiting for GPS';
  return order.etaMinutes === 0 ? 'At drop-off' : 'Delivery in ' + order.etaMinutes + ' min';
}

export function deliveryTiming(order: Order): string {
  if (order.status === 'PICKED_UP' && order.etaMinutes === 0) return 'Rider at drop-off';
  if (order.status === 'DELIVERED') return 'Delivered';
  if (order.status === 'CANCELLED') return 'Order cancelled';
  if (order.etaMinutes != null) {
    return order.etaMinutes <= 1 ? 'Arriving soon' : 'Arriving in ' + order.etaMinutes + ' min';
  }
  if (order.riderId || order.status === 'PICKED_UP') return 'Waiting for rider GPS';
  const meters = order.isRoadGeometry
    ? order.routePoints.reduce((total, point, i, points) => i ? total + haversineMeters(points[i-1], point) : total, 0)
    : haversineMeters(order.restaurantLocation, order.customerLocation) * 1.2;
  const minutes = Math.max(1, Math.ceil(Math.round(meters / 4) / 60));
  return 'About ' + minutes + ' min after pickup';
}
