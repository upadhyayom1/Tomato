export type UserRole = 'customer' | 'restaurant' | 'rider' | 'admin';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus = 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED';

export type AssignmentStatus =
  | 'UNASSIGNED'
  | 'SEARCHING'
  | 'OFFERED'
  | 'ASSIGNED'
  | 'ARRIVING_PICKUP'
  | 'ARRIVED_PICKUP'
  | 'EN_ROUTE_DROP';

export type DelayCategory =
  | 'RESTAURANT_PREP_DELAY'
  | 'RIDER_UNAVAILABLE'
  | 'ASSIGNMENT_DELAY'
  | 'PICKUP_DELAY'
  | 'DELIVERY_DELAY'
  | 'LOCATION_UNAVAILABLE';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  name: string;
  description: string;
  category: string;
  pricePaise: number;
  isVeg: boolean;
  isPopular?: boolean;
  available: boolean;
  imageUrl: string | null;
  imageFallbackTone: 'amber' | 'crimson' | 'emerald' | 'stone' | 'indigo' | 'rose';
}

export interface Restaurant {
  id: string;
  name: string;
  cuisine: string;
  area: string;
  address: string;
  rating: number | null;
  etaMinutes: number;
  distanceKm: number;
  imageUrl: string | null;
  imageFallbackTone: 'amber' | 'crimson' | 'emerald' | 'stone';
  location: LatLng;
  isOpen: boolean;
  menu: MenuItem[];
}

export interface OrderItem {
  menuItemId: string;
  name: string;
  quantity: number;
  unitPricePaise: number;
  isVeg: boolean;
}

export interface RiderLocationSnapshot {
  lat: number;
  lng: number;
  headingDeg?: number;
  updatedAt: string;
  stale?: boolean;
}

export interface DispatchDecisionEvent {
  id: string;
  timestamp: string;
  title: string;
  detail: string;
  category: 'search' | 'exclusion' | 'selection' | 'batching' | 'surge' | 'expiry' | 'fallback';
  radiusMeters?: number;
  nearbyCount?: number;
  offlineExcluded?: number;
  capacityExcluded?: number;
  previouslyAttempted?: number;
  selectedRiderId?: string;
  selectedDistanceMeters?: number;
  detourMinutes?: number;
}

export interface DelayEvidence {
  orderId: string;
  category: DelayCategory;
  summary: string;
  elapsedMinutes: number;
  detectedAt: string;
  details: string[];
}

export interface RouteStop {
  orderId: string;
  sequence: number;
  type: 'PICKUP' | 'DELIVER';
  label: string;
  area: string;
  location: LatLng;
  completed: boolean;
}

export interface Order {
  id: string;
  shortCode: string;
  customerName: string;
  customerArea: string;
  customerAddress: string;
  customerLocation: LatLng;
  restaurantId: string;
  restaurantName: string;
  restaurantArea: string;
  restaurantLocation: LatLng;
  items: OrderItem[];
  specialInstructions?: string;
  subtotalPaise: number;
  deliveryFeePaise: number | null;
  taxesPaise: number | null;
  totalPaise: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  assignmentStatus: AssignmentStatus;
  riderId: string | null;
  riderName: string | null;
  riderVehicle?: string | null;
  riderLocation: RiderLocationSnapshot | null;
  loadingPickup?: boolean;
  pickupEtaSeconds?: number | null;
  approachStartedAt?: number;
  routePoints: LatLng[];
  isRoadGeometry: boolean;
  etaMinutes: number | null;
  createdAt: string;
  updatedAt: string;
  prepStartedAt?: string;
  readyAt?: string;
  pickedUpAt?: string;
  deliveredAt?: string;
  batchGroupId?: string | null;
  delayEvidence?: DelayEvidence | null;
  dispatchDecisions: DispatchDecisionEvent[];
  idempotencyKey?: string;
}

export interface Rider {
  id: string;
  name: string;
  phone: string;
  vehicle: string;
  status: 'AVAILABLE' | 'ASSIGNED' | 'BUSY' | 'OFFLINE';
  online: boolean;
  assignedOrderIds: string[];
  maxCapacity: number;
  location: LatLng;
  headingDeg: number;
  lastLocationUpdate: string;
  area: string;
  completedToday: number;
}

export interface DeliveryOffer {
  id: string;
  orderId: string;
  orderShortCode: string;
  restaurantName: string;
  pickupArea: string;
  pickupLocation: LatLng;
  deliveryArea: string;
  deliveryLocation: LatLng;
  pickupDistanceMeters: number;
  routeDistanceMeters: number | null;
  expiresAt: string;
  createdAt: string;
  payoutPaise?: number;
  batchCompatible?: boolean;
  additionalDetourMeters?: number;
}

export interface SurgeZone {
  id: string;
  name: string;
  center: LatLng;
  radiusMeters: number;
  multiplier: number;
  demandLevel: 'moderate' | 'high';
}

export interface CartItem {
  menuItem: MenuItem;
  quantity: number;
}

export interface SupportMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  provider?: string;
  evidence?: {
    orderStatus?: string;
    paymentStatus?: string;
    riderName?: string | null;
    etaMinutes?: number | null;
    delaySummary?: string | null;
  };
}

export interface ToastItem {
  id: string;
  message: string;
  tone: 'neutral' | 'success' | 'warning' | 'error';
}
