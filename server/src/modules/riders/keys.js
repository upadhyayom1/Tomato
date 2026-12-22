export const DEFAULT_CITY = 'default';
export const RIDER_MAX_AGE_MS = 60_000;
export const REDIS_GEO_MAX_LAT = 85.05112878;

export function riderGeoKey(city = DEFAULT_CITY) {
  return `riders:${city}:geo`;
}

export function riderSeenKey(city = DEFAULT_CITY) {
  return `riders:${city}:seen`;
}

export function riderUpdatesChannel(city = DEFAULT_CITY) {
  return `riders:${city}:updates`;
}

export function orderUpdatesChannel(city = DEFAULT_CITY) {
  return `orders:${city}:updates`;
}
