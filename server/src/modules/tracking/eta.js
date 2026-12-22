import { RIDER_MAX_AGE_MS } from '../riders/keys.js';

export const EARTH_RADIUS_METERS = 6_371_000;
export const DEFAULT_ROAD_MULTIPLIER = 1.2;
export const DEFAULT_SPEED_MPS = 4;

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceMeters(from, to) {
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);
  const deltaLat = toRadians(to.lat - from.lat);
  const deltaLng = toRadians(to.lng - from.lng);

  const sinLat = Math.sin(deltaLat / 2);
  const sinLng = Math.sin(deltaLng / 2);
  const a = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const clamped = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped));
  return Math.max(0, EARTH_RADIUS_METERS * c);
}

export function estimateEtaSecondsFromDistance(
  distanceMeters,
  {
    roadMultiplier = DEFAULT_ROAD_MULTIPLIER,
    speedMetersPerSecond = DEFAULT_SPEED_MPS,
  } = {},
) {
  if (!Number.isFinite(roadMultiplier) || roadMultiplier <= 0) {
    throw new Error('roadMultiplier must be a positive number');
  }
  if (!Number.isFinite(speedMetersPerSecond) || speedMetersPerSecond <= 0) {
    throw new Error('speedMetersPerSecond must be a positive number');
  }
  const safeDistance = Math.max(0, distanceMeters);
  return Math.max(0, Math.round((safeDistance * roadMultiplier) / speedMetersPerSecond));
}

export function calculateOrderEta({
  orderStatus,
  pickup,
  dropoff,
  riderLocation,
  roadMultiplier = DEFAULT_ROAD_MULTIPLIER,
  speedMetersPerSecond = DEFAULT_SPEED_MPS,
  maxAgeMs = RIDER_MAX_AGE_MS,
  nowMs = Date.now(),
}) {
  const calculatedAt = new Date(nowMs).toISOString();

  if (orderStatus === 'DELIVERED') {
    return {
      available: true,
      eta_seconds: 0,
      distance_meters: 0,
      fresh: true,
      reason: 'DELIVERED',
      calculated_at: calculatedAt,
    };
  }

  if (orderStatus === 'CANCELLED') {
    return {
      available: false,
      eta_seconds: null,
      distance_meters: null,
      fresh: false,
      reason: 'CANCELLED',
      calculated_at: calculatedAt,
    };
  }

  if (!riderLocation) {
    return {
      available: false,
      eta_seconds: null,
      distance_meters: null,
      fresh: false,
      reason: 'LOCATION_MISSING',
      calculated_at: calculatedAt,
    };
  }

  const rawAgeMs = riderLocation.ageMs !== undefined
    ? riderLocation.ageMs
    : nowMs - riderLocation.observedAtMs;
  const ageMs = Math.max(0, Math.round(rawAgeMs));

  if (riderLocation.fresh === false || rawAgeMs >= maxAgeMs) {
    return {
      available: false,
      eta_seconds: null,
      distance_meters: null,
      fresh: false,
      reason: 'LOCATION_STALE',
      observed_at: new Date(riderLocation.observedAtMs).toISOString(),
      age_ms: ageMs,
      calculated_at: calculatedAt,
    };
  }

  const riderPoint = { lat: riderLocation.lat, lng: riderLocation.lng };
  const afterPickup = orderStatus === 'PICKED_UP';
  const distanceMeters = afterPickup
    ? haversineDistanceMeters(riderPoint, dropoff)
    : haversineDistanceMeters(riderPoint, pickup) + haversineDistanceMeters(pickup, dropoff);

  const etaSeconds = estimateEtaSecondsFromDistance(distanceMeters, {
    roadMultiplier,
    speedMetersPerSecond,
  });

  return {
    available: true,
    eta_seconds: etaSeconds,
    distance_meters: Math.round(distanceMeters),
    fresh: true,
    route: afterPickup ? 'rider_to_customer' : 'rider_to_restaurant_to_customer',
    observed_at: new Date(riderLocation.observedAtMs).toISOString(),
    age_ms: ageMs,
    calculated_at: calculatedAt,
  };
}
