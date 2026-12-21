import { expect, test } from 'vitest';
import { REDIS_GEO_MAX_LAT, riderGeoKey, riderSeenKey, riderUpdatesChannel } from '../../src/modules/riders/keys.js';
import { validateRiderLocationInput } from '../../src/modules/riders/validation.js';

test('builds consistent city-scoped Redis keys', () => {
  expect(riderGeoKey('delhi')).toBe('riders:delhi:geo');
  expect(riderSeenKey('delhi')).toBe('riders:delhi:seen');
  expect(riderUpdatesChannel('delhi')).toBe('riders:delhi:updates');
});

test('validates Redis GEO boundary coordinates and rejects extra fields', () => {
  expect(validateRiderLocationInput({ lat: REDIS_GEO_MAX_LAT, lng: 180 })).toEqual({
    lat: REDIS_GEO_MAX_LAT,
    lng: 180,
  });
  expect(validateRiderLocationInput({ lat: -REDIS_GEO_MAX_LAT, lng: -180 })).toEqual({
    lat: -REDIS_GEO_MAX_LAT,
    lng: -180,
  });
  expect(validateRiderLocationInput({ lat: 0, lng: 0 })).toEqual({ lat: 0, lng: 0 });

  for (const bad of [
    { lat: 85.06, lng: 77 },
    { lat: 90, lng: 0 },
    { lat: -90, lng: 0 },
    { lat: 28, lng: 180.01 },
    { lat: 28, lng: -180.01 },
    { lat: '28.61', lng: 77.21 },
    { lat: 28.61, lng: 77.21, timestamp: 123 },
  ]) {
    expect(() => validateRiderLocationInput(bad)).toThrow(/Invalid location payload/);
  }
});
