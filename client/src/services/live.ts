import { measureRoad } from '../utils/road';
import { useAppStore as store } from '../store/useAppStore';
import type { Order, OrderStatus, LatLng, Restaurant, Rider, DeliveryOffer } from '../types/domain';
import { apiRequest as request } from './api';
import { subscribeAuthenticatedSSE } from './sse';
import { haversineMeters, computeBearingDeg } from '../utils/orderRules';
import { FOOD_CATEGORIES, HERO_BANNER_IMAGE } from '../mocks/demoData';

type Actor = { id: string; token: string };
type Session = {
  customers: Actor[];
  restaurants: Actor[];
  riders: (Actor & { capacity: number })[];
  near: LatLng;
  until: number;
};
type ApiOrder = {
  id: string;
  status: OrderStatus;
  total: number;
  created_at: string;
  restaurant_id: string;
  pickup?: LatLng;
  dropoff: LatLng;
  assigned_rider_id?: string;
  payment_status: string;
  history?: { status: string; at: string }[];
  items: { menu_item_id: string; name: string; unit_price: number; quantity: number }[];
};
const key = 'tomato.live.2';
const get = store.getState,
  set = store.setState;
const active = (o: Order) => !['DELIVERED', 'CANCELLED'].includes(o.status);
let locked = false;
const streams = new Map<string, () => void>();
const fail = (err: unknown) =>
  get().pushToast(err instanceof Error ? err.message : 'Connection failed', 'error');
async function run<T>(task: () => Promise<T>) {
  if (locked) return;
  locked = true;
  document.body.classList.add('saving');
  try {
    return await task();
  } catch (err) {
    fail(err);
  } finally {
    locked = false;
    document.body.classList.remove('saving');
  }
}
export function resetSession() {
  if (confirm('End this test session? Orders remain on the server.')) {
    sessionStorage.removeItem(key);
    location.assign('/customer');
  }
}
export async function startLive() {
  const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
  let session: Session = saved?.session;
  if (!session || session.until < Date.now()) {
    const near = {
      lat: 12.976 + (Math.random() - 0.5) * 0.04,
      lng: 77.62 + (Math.random() - 0.5) * 0.05,
    };
    const actors = await request<Session>('/eval/actors?menu=storefront', {
      method: 'POST',
      body: { near, restaurants: 1, customers: 1, riders: 1, rider_capacity: 2 },
    });
    session = { ...actors, near, until: Date.now() + 3550000 };
    sessionStorage.setItem(key, JSON.stringify({ session }));
  }
  const {
    customers: [c],
    restaurants: [k],
    riders: [r],
    near,
  } = session;
  const same = saved?.session.customers[0].id === c.id;
  const menu = await request<{ items: { id: string; name: string; price: number }[] }>(
    '/restaurants/' + k.id + '/menu',
  );
  const kitchen: Restaurant = {
    id: k.id,
    name: 'Tomato Kitchen',
    area: 'Bengaluru',
    address: 'Bengaluru',
    location: near,
    cuisine: 'Biryani · North Indian · South Indian · Pizza · Burgers',
    rating: null,
    etaMinutes: 0,
    distanceKm: 0,
    isOpen: true,
    imageUrl: HERO_BANNER_IMAGE,
    imageFallbackTone: 'amber',
    menu: menu.items.map((i) => {
      const category = i.name.includes('Biryani')
        ? 'Biryani'
        : i.name.includes('Pizza')
          ? 'Pizza'
          : i.name.includes('Burger')
            ? 'Burgers'
            : i.name.includes('Dosa')
              ? 'South Indian'
              : 'North Indian';
      return {
        id: i.id,
        restaurantId: k.id,
        name: i.name,
        description: category,
        category,
        pricePaise: i.price,
        isVeg: true,
        available: true,
        isPopular: true,
        imageUrl: FOOD_CATEGORIES.find((x) => x.id === category)?.imageUrl ?? null,
        imageFallbackTone: 'amber',
      };
    }),
  };
  const rider: Rider = {
    id: r.id,
    name: 'Test rider',
    phone: '',
    vehicle: 'Scooter',
    status: 'OFFLINE',
    online: false,
    assignedOrderIds: [],
    maxCapacity: r.capacity,
    location: (same && saved.riderPosition) || near,
    headingDeg: 0,
    lastLocationUpdate: '',
    area: 'Bengaluru',
    completedToday: 0,
  };
  const orders: Order[] = same ? saved.orders || [] : [];
  set({
    restaurants: [kitchen],
    orders,
    riders: [rider],
    activeRestaurantId: k.id,
    activeRiderId: r.id,
    tokens: { customer: c.token, rider: r.token, restaurant: k.token, admin: null },
    ...(same ? saved.basket : {}),
  });
  function save() {
    const {
      orders,
      cart,
      cartRestaurantId,
      checkoutIdempotencyKey,
      deliveryCoords,
      deliveryLocationName,
      deliveryAddress,
    } = get();
    sessionStorage.setItem(
      key,
      JSON.stringify({
        session,
        riderPosition: get().riders[0].location,
        orders: orders.map(o => ({ ...o, routePoints: [], isRoadGeometry: false })),
        basket: {
          cart,
          cartRestaurantId,
          checkoutIdempotencyKey,
          deliveryCoords,
          deliveryLocationName,
          deliveryAddress,
        },
      }),
    );
  }
  store.subscribe((s, prev) => {
    if (
      s.orders !== prev.orders ||
      s.riders[0]?.location !== prev.riders[0]?.location ||
      s.cart !== prev.cart ||
      s.deliveryCoords !== prev.deliveryCoords
    )
      save();
  });
  function updateBike(patch: Partial<Rider> = {}) {
    const bike = { ...get().riders[0], ...patch };
    bike.assignedOrderIds = get()
      .orders.filter((o) => active(o) && o.riderId === r.id)
      .map((o) => o.id);
    bike.status = !bike.online
      ? 'OFFLINE'
      : bike.assignedOrderIds.length >= r.capacity
        ? 'BUSY'
        : bike.assignedOrderIds.length
          ? 'ASSIGNED'
          : 'AVAILABLE';
    set({ riders: [bike] });
  }
  function put(o: Order) {
    const list = get().orders;
    set({
      orders: list.some((x) => x.id === o.id)
        ? list.map((x) => (x.id === o.id ? o : x))
        : [o, ...list],
    });
    updateBike();
    if (!active(o)) {
      streams.get(o.id)?.();
      streams.delete(o.id);
      return;
    }
    if (streams.has(o.id)) return;
    streams.set(
      o.id,
      subscribeAuthenticatedSSE({
        path: '/orders/' + o.id + '/track',
        token: c.token,
        onEvent: (_, data) => {
          const event = data as {
            status?: string;
            observed_at?: string;
            lat: number;
            lng: number;
            eta_seconds: number;
            pickup_eta_seconds?: number | null;
          };
          const current = get().orders.find((x) => x.id === o.id);
          if (!current || !active(current)) return;
          if (event.status && event.status !== current.status && !locked)
            void refresh(o.id).catch(fail);
          if (event.observed_at && Number.isFinite(event.lat) && Number.isFinite(event.lng)) {
            put({
              ...current,
              riderLocation: { lat: event.lat, lng: event.lng, updatedAt: event.observed_at },
              pickupEtaSeconds: event.pickup_eta_seconds,
              etaMinutes: event.eta_seconds == null ? null : Math.ceil(event.eta_seconds / 60),
            });
          }
        },
      }),
    );
  }
  const retryAt = new Map<string, number>();
  const legKey = (order: Order) => order.status === 'READY' && order.riderId
    ? order.id + ':pickup:' + order.riderId : order.id;
  const roads = new Map<string, LatLng[]>();
  const loadingPickup = new Set<string>();
  async function loadRoad(order: Order) {
    const key = legKey(order);
    if ((retryAt.get(key) ?? 0) > Date.now()) return;
    retryAt.set(key, Date.now() + 8000);
    const pickup = key !== order.id;
    if (pickup) {
      loadingPickup.add(key);
      put({ ...order, loadingPickup: true });
    }
    try {
      const path = '/orders/' + order.id + '/route' + (pickup ? '?leg=pickup' : '');
      const { points } = await request<{ points: LatLng[] }>(path, { token: c.token });
      const current = get().orders.find(o => o.id === order.id);
      if (!current || !active(current)) return;
      if (points.length >= 2) {
        roads.set(key, points);
        if (key === legKey(current)) {
          put({ ...current, routePoints: points, isRoadGeometry: true,
            approachStartedAt: pickup ? current.approachStartedAt ?? Date.now() : undefined });
        }
      }
    } catch {
      // A missing route must not block the order or reset the last rider position.
    } finally {
      if (pickup) {
        loadingPickup.delete(key);
        const current = get().orders.find(o => o.id === order.id);
        if (current && legKey(current) === key) put({ ...current, loadingPickup: false });
      }
    }
  }

  function apply(data: ApiOrder) {
    const prev = get().orders.find((o) => o.id === data.id);
    const pickup = data.pickup ?? near;
    const id = data.assigned_rider_id ?? null;
    const done = ['CANCELLED', 'DELIVERED'].includes(data.status);
    const at = (status: string) => data.history?.find((x) => x.status === status)?.at;
    const approach = data.status === 'READY' && id;
    const road = roads.get(approach ? data.id + ':pickup:' + id : data.id);
    const origin = id === r.id ? get().riders[0].location : prev?.riderLocation;
    const o: Order = {
      id: data.id,
      shortCode: data.id.slice(0, 8).toUpperCase(),
      createdAt: data.created_at,
      updatedAt: data.history?.at(-1)?.at || data.created_at,
      customerName: 'Test customer',
      customerArea: prev?.customerArea || get().deliveryLocationName,
      customerAddress: prev?.customerAddress || get().deliveryAddress,
      customerLocation: data.dropoff,
      restaurantId: k.id,
      restaurantName: kitchen.name,
      restaurantArea: kitchen.area,
      restaurantLocation: pickup,
      items: data.items.map((i) => ({
        menuItemId: i.menu_item_id,
        name: i.name,
        unitPricePaise: i.unit_price,
        quantity: i.quantity,
        isVeg: true,
      })),
      subtotalPaise: data.total,
      totalPaise: data.total,
      deliveryFeePaise: null,
      taxesPaise: null,
      status: data.status,
      paymentStatus: data.payment_status === 'SUCCEEDED' ? 'PAID' : 'PENDING',
      riderId: id,
      riderName: id === r.id ? rider.name : id ? 'Assigned rider' : null,
      riderLocation: done ? null : (prev?.riderLocation ?? null),
      assignmentStatus:
        data.status === 'PICKED_UP'
          ? 'EN_ROUTE_DROP'
          : id
            ? 'ASSIGNED'
            : data.status === 'READY'
              ? 'SEARCHING'
              : 'UNASSIGNED',
      etaMinutes: done ? null : (prev?.etaMinutes ?? null),
      loadingPickup: loadingPickup.has(data.id + ':pickup:' + id),
      pickupEtaSeconds: approach ? prev?.pickupEtaSeconds : null,
      approachStartedAt: approach && prev?.riderId === id ? prev.approachStartedAt : undefined,
      routePoints: road ?? (approach ? (origin ? [origin, pickup] : []) : [pickup, data.dropoff]),
      isRoadGeometry: Boolean(road),
      dispatchDecisions: [],
      pickedUpAt: at('PICKED_UP'),
      prepStartedAt: at('ACCEPTED'),
      readyAt: at('READY'),
      deliveredAt: at('DELIVERED'),
    };
    put(o);
    if (active(o) && !o.isRoadGeometry && data.pickup) void loadRoad(o);
    return o;
  }
  const versions = new Map<string, number>();
  async function refresh(id: string) {
    const v = (versions.get(id) || 0) + 1;
    versions.set(id, v);
    const data = await request<ApiOrder>('/orders/' + id, { token: c.token });
    if (versions.get(id) === v) apply(data);
  }
  async function pay(id: string) {
    await request('/eval/orders/' + id + '/pay', { method: 'POST', body: {}, token: c.token });
    await refresh(id);
  }
  let pinging = false;
  async function ping() {
    if (pinging) return;
    pinging = true;
    try {
      const trip = get().orders.find((o) => o.status === 'PICKED_UP' && o.riderId === r.id);
      const assigned = get().orders.find(o => o.status === 'READY' && o.riderId === r.id);
      let pos = get().riders[0].location;
      if (!trip && assigned?.isRoadGeometry && assigned.approachStartedAt) {
        const road = measureRoad(assigned.routePoints);
        // Compress the pickup leg for the live evaluation, as with the delivery leg.
        const duration = Math.max(20000, Math.min(45000, road.length * 40));
        const progress = Math.max(0, (Date.now() - assigned.approachStartedAt) / duration);
        pos = road.at(road.length * progress);
      }
      if (trip) {
        const road = measureRoad(trip.routePoints);
        const elapsed = Date.now() - Date.parse(trip.pickedUpAt || trip.updatedAt);
        pos = trip.isRoadGeometry
          ? road.at(road.length * Math.max(0, elapsed / 90000))
          : pos;
      }
      await request('/riders/' + r.id + '/location', { method: 'POST', token: r.token, body: pos });
      updateBike({
        location: pos,
        headingDeg: computeBearingDeg(get().riders[0].location, pos),
        lastLocationUpdate: new Date().toISOString(),
      });
    } finally {
      pinging = false;
    }
  }
  async function online() {
    updateBike({ online: true });
    try {
      await ping();
    } catch (e) {
      updateBike({ online: false });
      throw e;
    }
  }
  let polling = false;
  async function poll() {
    const waiting = get().orders.filter((o) => o.status === 'READY' && !o.riderId);
    if (!waiting.length || polling || locked) return;
    polling = true;
    try {
      const { offers } = await request<{
        offers: { offer_id: string; order_id: string; expires_at: string }[];
      }>('/riders/' + r.id + '/offers?expiry=true', { token: r.token });
      const list: DeliveryOffer[] = [];
      for (const f of offers) {
        const o = waiting.find((x) => x.id === f.order_id);
        if (!o) continue;
        list.push({
          id: f.offer_id,
          orderId: o.id,
          orderShortCode: o.shortCode,
          restaurantName: kitchen.name,
          pickupArea: kitchen.area,
          pickupLocation: o.restaurantLocation,
          deliveryArea: o.customerArea,
          deliveryLocation: o.customerLocation,
          pickupDistanceMeters: haversineMeters(get().riders[0].location, o.restaurantLocation),
          routeDistanceMeters: null,
          expiresAt: f.expires_at,
          createdAt: new Date(Date.parse(f.expires_at) - 30000).toISOString(),
        });
      }
      if (!locked)
        set({
          offers: list.filter((f) =>
            get().orders.some((o) => o.id === f.orderId && !o.riderId && o.status === 'READY'),
          ),
        });
    } catch (e) {
      fail(e);
    } finally {
      polling = false;
    }
  }
  set({
    payOrder: (id) => void run(() => pay(id)),
    transitionOrderStatus: (id, status) => {
      void run(async () => {
        if (status === 'READY') await online();
        const token = location.pathname.startsWith('/restaurant')
          ? k.token
          : location.pathname.startsWith('/rider')
            ? r.token
            : c.token;
        await request('/orders/' + id + '/status', { method: 'POST', token, body: { status } });
        await refresh(id);
        if (status === 'PICKED_UP') await ping();
        if (status === 'READY')
          get().pushToast('Ready for dispatch. Open Rider to accept the offer.', 'success');
        if (!get().orders.some(active)) updateBike({ online: false });
      });
      return { ok: true };
    },
    toggleRiderOnline: () => {
      if (get().riders[0].online) updateBike({ online: false });
      else void run(online);
    },
    acceptOffer: (_, id) => {
      void run(async () => {
        const offer = get().offers.find((f) => f.id === id);
        if (!offer) return;
        try {
          await request('/riders/' + r.id + '/offers/' + id + '/accept', {
            method: 'POST',
            token: r.token,
            body: {},
          });
        } finally {
          set({ offers: get().offers.filter((f) => f.id !== id) });
          await refresh(offer.orderId);
        }
      });
      return { ok: true };
    },
  });
  for (const order of orders.filter(active)) {
    put(order);
    void refresh(order.id).catch(fail);
  }
  if (orders.some((o) => active(o) && (o.status === 'READY' || o.riderId === r.id)))
    void online().catch(fail);
  window.setInterval(() => {
    if (get().riders[0].online)
      void ping().catch((e) => {
        updateBike({ online: false });
        fail(e);
      });
  }, 5000);
  window.setInterval(() => {
    for (const order of get().orders) {
      const observed = order.riderLocation?.updatedAt;
      if (active(order) && observed && Date.now() - Date.parse(observed) >= 60000) {
        put({ ...order, riderLocation: null, etaMinutes: null, pickupEtaSeconds: null });
      }
    }
    void poll();
  }, 2400);
  window.setInterval(() => {
    if (!locked) for (const o of get().orders.filter(active)) void refresh(o.id).catch(fail);
  }, 20000);
  checkout = async (paid) =>
    run(async () => {
      const { cart, deliveryCoords } = get();
      const body = {
        restaurant_id: k.id,
        dropoff: { lat: deliveryCoords.lat, lng: deliveryCoords.lng },
        items: cart.map((x) => ({ menu_item_id: x.menuItem.id, quantity: x.quantity })),
      };
      const hash = JSON.stringify(body);
      const retry = JSON.parse(sessionStorage.getItem('tomato.retry') || 'null');
      const idempotencyKey = retry?.hash === hash ? retry.id : crypto.randomUUID();
      sessionStorage.setItem('tomato.retry', JSON.stringify({ hash, id: idempotencyKey }));
      const data = await request<ApiOrder>('/orders', {
        method: 'POST',
        body,
        token: c.token,
        idempotencyKey,
      });
      const o = apply(data);
      get().clearCart();
      sessionStorage.removeItem('tomato.retry');
      try {
        if (paid) await pay(o.id);
        else await refresh(o.id);
      } catch (e) {
        fail(e);
      }
      return o;
    });
}
export let checkout: (paid: boolean) => Promise<Order | undefined>;
