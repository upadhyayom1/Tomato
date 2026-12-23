import { create } from 'zustand';
import type {
  CartItem,
  DeliveryOffer,
  LatLng,
  MenuItem,
  Order,
  OrderStatus,
  PaymentStatus,
  Restaurant,
  Rider,
  SurgeZone,
  ToastItem,
  UserRole,
} from '../types/domain';
import {
  BENGALURU_AREAS,
  DEMO_OFFERS,
  DEMO_ORDERS,
  DEMO_RESTAURANTS,
  DEMO_RIDERS,
  DEMO_SURGE_ZONES,
} from '../mocks/demoData';
import {
  canRiderAcceptOffer,
  canTransitionOrderStatus,
  computeBearingDeg,
  generateIdempotencyKey,
  interpolateLatLng,
} from '../utils/orderRules';

const initialDemoMode =
  location.search === '?preview' ||
  (sessionStorage.getItem('tomato.mode') ??
    (import.meta.env.VITE_DEMO_MODE === 'true' ? 'demo' : 'connected')) === 'demo';

function getInitialTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  const stored = window.localStorage.getItem('tomato_theme');
  if (stored === 'dark' || stored === 'light') return stored;
  return 'light';
}

function applyThemeClass(theme: 'light' | 'dark') {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }
}

interface AppState {
  theme: 'light' | 'dark';
  mode: 'demo' | 'connected';
  role: UserRole;
  tokens: Record<UserRole, string | null>;
  deliveryLocationName: string;
  deliveryAddress: string;
  deliveryCoords: LatLng;
  searchQuery: string;
  selectedCategory: string | null;

  restaurants: Restaurant[];
  orders: Order[];
  riders: Rider[];
  offers: DeliveryOffer[];
  surgeZones: SurgeZone[];

  activeRestaurantId: string;
  activeRiderId: string;
  cart: CartItem[];
  cartRestaurantId: string | null;
  checkoutIdempotencyKey: string | null;

  selectedAdminOrderId: string | null;
  selectedAdminRiderId: string | null;

  toasts: ToastItem[];

  // Actions
  toggleTheme: () => void;
  setTheme: (theme: 'light' | 'dark') => void;
  setMode: (mode: 'demo' | 'connected') => void;
  setRole: (role: UserRole) => void;
  setToken: (role: UserRole, token: string | null) => void;
  setDeliveryLocation: (name: string, address: string, coords: LatLng) => void;
  setSearchQuery: (q: string) => void;
  setSelectedCategory: (cat: string | null) => void;

  // Cart & Checkout
  addToCart: (item: MenuItem) => void;
  updateCartQty: (menuItemId: string, delta: number) => void;
  clearCart: () => void;
  placeDemoOrder: (params: {
    specialInstructions?: string;
    paymentStatus: PaymentStatus;
  }) => Order | null;
  payOrder: (orderId: string) => void;

  // Restaurant & Order Lifecycle
  transitionOrderStatus: (
    orderId: string,
    nextStatus: OrderStatus,
  ) => { ok: boolean; error?: string };
  attachGeneratedDishImage: (restaurantId: string, dishId: string, imageUrl: string) => void;
  addMenuDish: (restaurantId: string, dish: Omit<MenuItem, 'id' | 'restaurantId'>) => void;

  // Rider Operations
  toggleRiderOnline: (riderId: string) => void;
  updateRiderLocation: (riderId: string, location: LatLng, headingDeg?: number) => void;
  acceptOffer: (riderId: string, offerId: string) => { ok: boolean; error?: string };
  dismissOffer: (offerId: string) => void;
  spawnDemoOffer: () => void;
  stepActiveDeliveries: () => void;

  // Admin selection
  setSelectedAdminOrderId: (id: string | null) => void;
  setSelectedAdminRiderId: (id: string | null) => void;

  // Toasts
  pushToast: (message: string, tone?: ToastItem['tone']) => void;
  removeToast: (id: string) => void;
}

const initialTheme = getInitialTheme();
applyThemeClass(initialTheme);

export const useAppStore = create<AppState>((set, get) => ({
  theme: initialTheme,
  mode: initialDemoMode ? 'demo' : 'connected',
  role: 'customer',
  tokens: {
    customer: null,
    restaurant: null,
    rider: null,
    admin: null,
  },
  deliveryLocationName: BENGALURU_AREAS[0].name,
  deliveryAddress: BENGALURU_AREAS[0].address,
  deliveryCoords: { lat: BENGALURU_AREAS[0].lat, lng: BENGALURU_AREAS[0].lng },
  searchQuery: '',
  selectedCategory: null,

  restaurants: initialDemoMode ? DEMO_RESTAURANTS : [],
  orders: initialDemoMode ? DEMO_ORDERS : [],
  riders: initialDemoMode ? DEMO_RIDERS : [],
  offers: initialDemoMode ? DEMO_OFFERS : [],
  surgeZones: initialDemoMode ? DEMO_SURGE_ZONES : [],

  activeRestaurantId: 'rest-nizam',
  activeRiderId: 'rider-104',
  cart: [],
  cartRestaurantId: null,
  checkoutIdempotencyKey: null,

  selectedAdminOrderId: initialDemoMode ? 'ord-1024' : null,
  selectedAdminRiderId: null,
  toasts: [],

  toggleTheme: () => {
    const next = get().theme === 'light' ? 'dark' : 'light';
    applyThemeClass(next);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('tomato_theme', next);
    }
    set({ theme: next });
  },

  setTheme: (theme) => {
    applyThemeClass(theme);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('tomato_theme', theme);
    }
    set({ theme });
  },

  setMode: (mode) => {
    sessionStorage.setItem('tomato.mode', mode);
    location.assign('/customer');
  },

  setRole: (role) => set({ role }),

  setToken: (role, token) =>
    set((state) => ({
      tokens: { ...state.tokens, [role]: token },
    })),

  setDeliveryLocation: (name, address, coords) =>
    set({ deliveryLocationName: name, deliveryAddress: address, deliveryCoords: coords }),

  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSelectedCategory: (selectedCategory) => set({ selectedCategory }),

  addToCart: (item) => {
    const state = get();
    const isSwitchingRestaurant =
      state.cartRestaurantId !== null && state.cartRestaurantId !== item.restaurantId;

    if (isSwitchingRestaurant) {
      set({
        cart: [{ menuItem: item, quantity: 1 }],
        cartRestaurantId: item.restaurantId,
        checkoutIdempotencyKey: generateIdempotencyKey('chk'),
      });
      get().pushToast('Started a new cart for this restaurant.', 'neutral');
      return;
    }

    const existing = state.cart.find((c) => c.menuItem.id === item.id);
    const nextCart = existing
      ? state.cart.map((c) => (c.menuItem.id === item.id ? { ...c, quantity: c.quantity + 1 } : c))
      : [...state.cart, { menuItem: item, quantity: 1 }];

    set({
      cart: nextCart,
      cartRestaurantId: item.restaurantId,
      checkoutIdempotencyKey: state.checkoutIdempotencyKey ?? generateIdempotencyKey('chk'),
    });
  },

  updateCartQty: (menuItemId, delta) => {
    const state = get();
    const nextCart = state.cart
      .map((c) => (c.menuItem.id === menuItemId ? { ...c, quantity: c.quantity + delta } : c))
      .filter((c) => c.quantity > 0);
    set({
      cart: nextCart,
      cartRestaurantId: nextCart.length > 0 ? state.cartRestaurantId : null,
      checkoutIdempotencyKey: nextCart.length > 0 ? state.checkoutIdempotencyKey : null,
    });
  },

  clearCart: () => set({ cart: [], cartRestaurantId: null, checkoutIdempotencyKey: null }),

  placeDemoOrder: ({ specialInstructions, paymentStatus }) => {
    const state = get();
    if (state.cart.length === 0 || !state.cartRestaurantId) return null;
    const restaurant = state.restaurants.find((r) => r.id === state.cartRestaurantId);
    if (!restaurant) return null;

    const subtotalPaise = state.cart.reduce(
      (sum, entry) => sum + entry.menuItem.pricePaise * entry.quantity,
      0,
    );
    const deliveryFeePaise = 3500;
    const taxesPaise = Math.round(subtotalPaise * 0.05);
    const totalPaise = subtotalPaise + deliveryFeePaise + taxesPaise;
    const orderNum = 1030 + state.orders.length;
    const nowIso = new Date().toISOString();
    const midLat = (restaurant.location.lat + state.deliveryCoords.lat) / 2;
    const midLng = (restaurant.location.lng + state.deliveryCoords.lng) / 2;

    const newOrder: Order = {
      id: `ord-${orderNum}`,
      shortCode: `TM${orderNum}`,
      customerName: 'Ananya Sharma',
      customerArea: state.deliveryLocationName,
      customerAddress: state.deliveryAddress,
      customerLocation: { ...state.deliveryCoords },
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      restaurantArea: restaurant.area,
      restaurantLocation: { ...restaurant.location },
      items: state.cart.map((c) => ({
        menuItemId: c.menuItem.id,
        name: c.menuItem.name,
        quantity: c.quantity,
        unitPricePaise: c.menuItem.pricePaise,
        isVeg: c.menuItem.isVeg,
      })),
      specialInstructions: specialInstructions?.trim() || undefined,
      subtotalPaise,
      deliveryFeePaise,
      taxesPaise,
      totalPaise,
      status: 'PLACED',
      paymentStatus,
      assignmentStatus: 'UNASSIGNED',
      riderId: null,
      riderName: null,
      riderLocation: null,
      routePoints: [
        { ...restaurant.location },
        { lat: midLat + 0.0012, lng: midLng - 0.0008 },
        { ...state.deliveryCoords },
      ],
      isRoadGeometry: false,
      etaMinutes: restaurant.etaMinutes,
      createdAt: nowIso,
      updatedAt: nowIso,
      delayEvidence: null,
      dispatchDecisions: [],
      idempotencyKey: state.checkoutIdempotencyKey ?? generateIdempotencyKey('chk'),
    };

    set({
      orders: [newOrder, ...state.orders],
      cart: [],
      cartRestaurantId: null,
      checkoutIdempotencyKey: null,
      selectedAdminOrderId: newOrder.id,
    });
    get().pushToast(
      paymentStatus === 'PAID'
        ? `Order #${newOrder.shortCode} placed and paid.`
        : `Order #${newOrder.shortCode} created. Payment pending.`,
      paymentStatus === 'PAID' ? 'success' : 'warning',
    );
    return newOrder;
  },

  payOrder: (orderId) => {
    set((state) => ({
      orders: state.orders.map((o) =>
        o.id === orderId ? { ...o, paymentStatus: 'PAID', updatedAt: new Date().toISOString() } : o,
      ),
    }));
    get().pushToast('Test payment confirmed.', 'success');
  },

  transitionOrderStatus: (orderId, nextStatus) => {
    const state = get();
    const order = state.orders.find((o) => o.id === orderId);
    if (!order) return { ok: false, error: 'Order not found.' };

    const check = canTransitionOrderStatus(order.status, nextStatus, order.paymentStatus);
    if (!check.allowed) {
      get().pushToast(check.reason ?? 'Invalid status change.', 'warning');
      return { ok: false, error: check.reason };
    }

    const nowIso = new Date().toISOString();
    set({
      orders: state.orders.map((o) => {
        if (o.id !== orderId) return o;
        const nextAssignment =
          nextStatus === 'READY' && o.assignmentStatus === 'UNASSIGNED'
            ? 'SEARCHING'
            : nextStatus === 'PICKED_UP'
              ? 'EN_ROUTE_DROP'
              : o.assignmentStatus;
        return {
          ...o,
          status: nextStatus,
          assignmentStatus: nextAssignment,
          updatedAt: nowIso,
          prepStartedAt: nextStatus === 'ACCEPTED' ? nowIso : o.prepStartedAt,
          readyAt: nextStatus === 'READY' ? nowIso : o.readyAt,
          pickedUpAt: nextStatus === 'PICKED_UP' ? nowIso : o.pickedUpAt,
          deliveredAt: nextStatus === 'DELIVERED' ? nowIso : o.deliveredAt,
          etaMinutes: nextStatus === 'DELIVERED' ? 0 : o.etaMinutes,
          riderLocation:
            nextStatus === 'PICKED_UP' && !o.riderLocation
              ? {
                  lat: o.restaurantLocation.lat,
                  lng: o.restaurantLocation.lng,
                  updatedAt: nowIso,
                }
              : o.riderLocation,
        };
      }),
      riders:
        nextStatus === 'DELIVERED' || nextStatus === 'CANCELLED'
          ? state.riders.map((r) => {
              if (!r.assignedOrderIds.includes(orderId)) return r;
              const remaining = r.assignedOrderIds.filter((id) => id !== orderId);
              return {
                ...r,
                assignedOrderIds: remaining,
                status: remaining.length === 0 ? (r.online ? 'AVAILABLE' : 'OFFLINE') : 'ASSIGNED',
                completedToday:
                  nextStatus === 'DELIVERED' ? r.completedToday + 1 : r.completedToday,
              };
            })
          : state.riders,
    });

    get().pushToast(`Order #${order.shortCode} updated to ${nextStatus}.`, 'success');
    return { ok: true };
  },

  attachGeneratedDishImage: (restaurantId, dishId, imageUrl) => {
    set((state) => ({
      restaurants: state.restaurants.map((r) =>
        r.id !== restaurantId
          ? r
          : {
              ...r,
              menu: r.menu.map((m) => (m.id === dishId ? { ...m, imageUrl } : m)),
            },
      ),
    }));
    get().pushToast('Generated photo applied to menu item.', 'success');
  },

  addMenuDish: (restaurantId, dish) => {
    const newId = `dish-${Date.now()}`;
    set((state) => ({
      restaurants: state.restaurants.map((r) =>
        r.id !== restaurantId
          ? r
          : {
              ...r,
              menu: [{ ...dish, id: newId, restaurantId }, ...r.menu],
            },
      ),
    }));
    get().pushToast(`Added "${dish.name}" to menu.`, 'success');
  },

  toggleRiderOnline: (riderId) => {
    set((state) => ({
      riders: state.riders.map((r) => {
        if (r.id !== riderId) return r;
        const nextOnline = !r.online;
        return {
          ...r,
          online: nextOnline,
          status: nextOnline
            ? r.assignedOrderIds.length > 0
              ? 'ASSIGNED'
              : 'AVAILABLE'
            : 'OFFLINE',
          lastLocationUpdate: new Date().toISOString(),
        };
      }),
    }));
  },

  updateRiderLocation: (riderId, location, headingDeg) => {
    const nowIso = new Date().toISOString();
    set((state) => ({
      riders: state.riders.map((r) =>
        r.id === riderId
          ? {
              ...r,
              location,
              headingDeg: headingDeg ?? computeBearingDeg(r.location, location),
              lastLocationUpdate: nowIso,
            }
          : r,
      ),
      orders: state.orders.map((o) =>
        o.riderId === riderId && (o.status === 'READY' || o.status === 'PICKED_UP')
          ? {
              ...o,
              riderLocation: {
                lat: location.lat,
                lng: location.lng,
                headingDeg:
                  headingDeg ??
                  (o.riderLocation ? computeBearingDeg(o.riderLocation, location) : 0),
                updatedAt: nowIso,
                stale: false,
              },
            }
          : o,
      ),
    }));
  },

  acceptOffer: (riderId, offerId) => {
    const state = get();
    const rider = state.riders.find((r) => r.id === riderId);
    const offer = state.offers.find((o) => o.id === offerId);
    if (!rider || !offer) return { ok: false, error: 'Offer is no longer available.' };

    const check = canRiderAcceptOffer(offer, rider.assignedOrderIds.length, rider.maxCapacity);
    if (!check.allowed) {
      get().pushToast(check.reason ?? 'Offer cannot be accepted.', 'warning');
      return { ok: false, error: check.reason };
    }

    const nowIso = new Date().toISOString();
    set({
      offers: state.offers.filter((o) => o.id !== offerId),
      riders: state.riders.map((r) => {
        if (r.id !== riderId) return r;
        const nextAssigned = [...r.assignedOrderIds, offer.orderId];
        return {
          ...r,
          assignedOrderIds: nextAssigned,
          status: nextAssigned.length >= r.maxCapacity ? 'BUSY' : 'ASSIGNED',
        };
      }),
      // Accepting an offer assigns the rider WITHOUT changing READY to PICKED_UP.
      orders: state.orders.map((o) =>
        o.id !== offer.orderId
          ? o
          : {
              ...o,
              assignmentStatus: 'ARRIVING_PICKUP',
              riderId: rider.id,
              riderName: rider.name,
              riderVehicle: rider.vehicle,
              riderLocation: {
                lat: rider.location.lat,
                lng: rider.location.lng,
                headingDeg: rider.headingDeg,
                updatedAt: nowIso,
              },
              dispatchDecisions: [
                ...o.dispatchDecisions,
                {
                  id: `dd-${Date.now()}`,
                  timestamp: nowIso,
                  title: `Accepted by ${rider.name}`,
                  detail: `Rider accepted offer ${offer.id} (${Math.round(offer.pickupDistanceMeters)} m to pickup).`,
                  category: 'selection',
                  selectedRiderId: rider.id,
                  selectedDistanceMeters: offer.pickupDistanceMeters,
                },
              ],
            },
      ),
    });

    get().pushToast(`Offer accepted for #${offer.orderShortCode}. Head to pickup.`, 'success');
    return { ok: true };
  },

  dismissOffer: (offerId) =>
    set((state) => ({
      offers: state.offers.filter((o) => o.id !== offerId),
    })),

  spawnDemoOffer: () => {
    const newOffer: DeliveryOffer = {
      id: `offer-${Math.floor(100 + Math.random() * 899)}`,
      orderId: 'ord-1028',
      orderShortCode: 'TM1028',
      restaurantName: 'Copper Handi Kitchen',
      pickupArea: 'HSR Layout Sector 2',
      pickupLocation: { lat: 12.9148, lng: 77.6419 },
      deliveryArea: 'HSR Layout Sector 1',
      deliveryLocation: { lat: 12.9121, lng: 77.6446 },
      pickupDistanceMeters: 520,
      routeDistanceMeters: 1120,
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
      createdAt: new Date().toISOString(),
      payoutPaise: 4800,
      batchCompatible: true,
      additionalDetourMeters: 210,
    };
    set((state) => ({
      offers: [newOffer, ...state.offers.filter((o) => o.orderId !== 'ord-1028')],
    }));
    get().pushToast('New delivery offer arrived (30s window).', 'neutral');
  },

  stepActiveDeliveries: () => {
    const state = get();
    const nowIso = new Date().toISOString();
    const activeOrder = state.orders.find(
      (o) => o.id === 'ord-1024' && o.status === 'PICKED_UP' && o.riderLocation,
    );
    if (!activeOrder || !activeOrder.riderLocation) return;

    const current = activeOrder.riderLocation;
    const target = activeOrder.customerLocation;
    const nextPos = interpolateLatLng(current, target, 0.14);
    const heading = computeBearingDeg(current, nextPos);
    const latDelta = Math.abs(target.lat - nextPos.lat);
    const lngDelta = Math.abs(target.lng - nextPos.lng);
    const reached = latDelta < 0.0005 && lngDelta < 0.0005;

    const nextLoc = reached
      ? { lat: activeOrder.restaurantLocation.lat, lng: activeOrder.restaurantLocation.lng }
      : nextPos;

    set({
      orders: state.orders.map((o) =>
        o.id !== activeOrder.id
          ? o
          : {
              ...o,
              riderLocation: {
                ...nextLoc,
                headingDeg: heading,
                updatedAt: nowIso,
              },
              etaMinutes: reached ? 12 : Math.max(1, (o.etaMinutes ?? 9) - 1),
            },
      ),
      riders: state.riders.map((r) =>
        r.id === activeOrder.riderId
          ? {
              ...r,
              location: nextLoc,
              headingDeg: heading,
              lastLocationUpdate: nowIso,
            }
          : r,
      ),
    });
  },

  setSelectedAdminOrderId: (selectedAdminOrderId) => set({ selectedAdminOrderId }),
  setSelectedAdminRiderId: (selectedAdminRiderId) => set({ selectedAdminRiderId }),

  pushToast: (message, tone = 'neutral') => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, message, tone }],
    }));
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        get().removeToast(id);
      }, 4200);
    }
  },

  removeToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),
}));
