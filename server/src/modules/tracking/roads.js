import { haversineDistanceMeters, DEFAULT_SPEED_MPS } from './eta.js';

// Only interactive map requests contact OSRM. Dispatch and GPS ingestion
// never wait for routing. Bound both public provider usage and cache memory.
const cache = new Map();
let nextRequest = 0;
const provider = process.env.OSRM_BASE_URL || 'https://routing.openstreetmap.de/routed-car';

async function fetchRoute({ pickup, dropoff }) {
  const coordinates = [pickup, dropoff].map(p => p.lng + ',' + p.lat).join(';');
  const url = provider + '/route/v1/driving/' + coordinates + '?overview=full&geometries=geojson&steps=false';
  const response = await fetch(url, {
    signal: AbortSignal.timeout(6500),
    headers: { 'User-Agent': 'TomatoLive/1.0 (https://github.com/upadhyayom1/Tomato)' },
  });
  if (!response.ok) return null;
  const route = (await response.json()).routes?.[0];
  const coords = route?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2 || coords.length > 4000) return null;
  const points = coords.map(([lng, lat]) => ({ lat, lng }));
  if (points.some(p => !Number.isFinite(p.lat) || !Number.isFinite(p.lng))) return null;
  if (haversineDistanceMeters(pickup, points[0]) > 500 ||
      haversineDistanceMeters(dropoff, points.at(-1)) > 500) return null;

  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    distances.push(distances[i - 1] + haversineDistanceMeters(points[i - 1], points[i]));
  }
  if (distances.at(-1) < 1) return null;
  return { points, distances, distance: distances.at(-1) };
}

export async function getRoadRoute(order) {
  const now = Date.now();
  const entry = cache.get(order.id);
  if (entry?.expires > now) return entry.pending;
  if (now < nextRequest || haversineDistanceMeters(order.pickup, order.dropoff) > 50000) return null;
  nextRequest = now + 1100;
  if (cache.size >= 200) cache.delete(cache.keys().next().value);
  const record = { expires: now + 3600000 };
  record.pending = fetchRoute(order).catch(() => null).then(route => {
    record.route = route;
    if (!route) record.expires = Date.now() + 30000;
    return route;
  });
  cache.set(order.id, record);
  return record.pending;
}

export function cachedRoad(id) {
  const entry = cache.get(id);
  return entry?.expires > Date.now() ? entry.route : null;
}

// Project a fresh ping onto the nearest street segment. Keep the previous
// estimator for off-route riders or a route with multiple outstanding stops.
export function pickupSeconds(id, riderId, location, pickup) {
  const route = cachedRoad(id + ':pickup:' + riderId);
  const meters = (route && remainingMeters(route, location)) ??
    (haversineDistanceMeters(location, pickup) * 1.2);
  return Math.round(meters / DEFAULT_SPEED_MPS);
}

export function roadEta(id, location, stops, fallback, riderId) {
  const route = cachedRoad(id);
  if (!route || !stops?.length || stops.some(stop => stop.orderId !== id)) return fallback;
  if (stops.length === 2 && stops[0].type === 'PICKUP') {
    return pickupSeconds(id, riderId, location, stops[0]) + Math.round(route.distance / DEFAULT_SPEED_MPS);
  }
  if (stops.length !== 1) return fallback;
  const meters = remainingMeters(route, location);
  return meters == null ? fallback : Math.round(meters / DEFAULT_SPEED_MPS);
}

function remainingMeters(route, location) {
  const scale = Math.cos(location.lat * Math.PI / 180);
  let closest = 60;
  let remaining;
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1], b = route.points[i];
    const x = (b.lng - a.lng) * scale, y = b.lat - a.lat;
    const dot = (location.lng - a.lng) * scale * x + (location.lat - a.lat) * y;
    const t = Math.max(0, Math.min(1, dot / (x*x + y*y || 1)));
    const distance = haversineDistanceMeters(location, {
      lat: a.lat + t*y, lng: a.lng + t*(b.lng - a.lng),
    });
    if (distance < closest) {
      closest = distance;
      remaining = route.distance - route.distances[i - 1] - t*(route.distances[i] - route.distances[i - 1]);
    }
  }
  return remaining == null ? null : Math.max(0, remaining);
}
