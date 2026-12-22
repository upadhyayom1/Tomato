import { expect, test } from 'vitest';
import {
  calculateOrderEta,
  estimateEtaSecondsFromDistance,
  haversineDistanceMeters,
} from '../../src/modules/tracking/eta.js';

test('computes Haversine distance and design example ETA accurately', () => {
  expect(estimateEtaSecondsFromDistance(1400, { roadMultiplier: 1.2, speedMetersPerSecond: 4 })).toBe(420);
  expect(haversineDistanceMeters({ lat: 28.61, lng: 77.21 }, { lat: 28.61, lng: 77.21 })).toBe(0);

  // ~0.01 deg latitude is ~1,112 meters.
  const oneHundredthDeg = haversineDistanceMeters(
    { lat: 28.61, lng: 77.21 },
    { lat: 28.62, lng: 77.21 },
  );
  expect(oneHundredthDeg).toBeGreaterThan(1100);
  expect(oneHundredthDeg).toBeLessThan(1125);
});

test('includes pickup leg before pickup and drops it after pickup', () => {
  const nowMs = 1_700_000_000_000;
  const pickup = { lat: 28.61, lng: 77.21 };
  const dropoff = { lat: 28.62, lng: 77.21 };
  const riderFar = { lat: 28.60, lng: 77.21, observedAtMs: nowMs - 5000 };
  const riderCloser = { lat: 28.605, lng: 77.21, observedAtMs: nowMs - 2000 };
  const riderAtPickup = { lat: 28.61, lng: 77.21, observedAtMs: nowMs - 1000 };

  const preFar = calculateOrderEta({ orderStatus: 'READY', pickup, dropoff, riderLocation: riderFar, nowMs });
  const preCloser = calculateOrderEta({ orderStatus: 'READY', pickup, dropoff, riderLocation: riderCloser, nowMs });
  expect(preFar.available).toBe(true);
  expect(preFar.route).toBe('rider_to_restaurant_to_customer');
  expect(preCloser.eta_seconds).toBeLessThan(preFar.eta_seconds);

  // Moving away increases ETA.
  const movingAway = calculateOrderEta({
    orderStatus: 'PICKED_UP',
    pickup,
    dropoff,
    riderLocation: { lat: 28.59, lng: 77.21, observedAtMs: nowMs - 1000 },
    nowMs,
  });
  const pickedUp = calculateOrderEta({
    orderStatus: 'PICKED_UP',
    pickup,
    dropoff,
    riderLocation: riderAtPickup,
    nowMs,
  });
  expect(pickedUp.route).toBe('rider_to_customer');
  expect(movingAway.eta_seconds).toBeGreaterThan(pickedUp.eta_seconds);
  expect(pickedUp.eta_seconds).toBeGreaterThanOrEqual(0);
});

test('handles missing, stale, delivered (0), and cancelled (null) cases distinctly', () => {
  const nowMs = 1_700_000_000_000;
  const pickup = { lat: 28.61, lng: 77.21 };
  const dropoff = { lat: 28.62, lng: 77.22 };

  const missing = calculateOrderEta({ orderStatus: 'READY', pickup, dropoff, riderLocation: null, nowMs });
  expect(missing).toMatchObject({ available: false, eta_seconds: null, fresh: false, reason: 'LOCATION_MISSING' });

  const stale = calculateOrderEta({
    orderStatus: 'PICKED_UP',
    pickup,
    dropoff,
    riderLocation: { lat: 28.61, lng: 77.21, observedAtMs: nowMs - 60_000 },
    nowMs,
  });
  expect(stale).toMatchObject({ available: false, eta_seconds: null, fresh: false, reason: 'LOCATION_STALE' });

  const delivered = calculateOrderEta({ orderStatus: 'DELIVERED', pickup, dropoff, riderLocation: null, nowMs });
  expect(delivered).toMatchObject({ available: true, eta_seconds: 0, distance_meters: 0, fresh: true, reason: 'DELIVERED' });

  const cancelled = calculateOrderEta({ orderStatus: 'CANCELLED', pickup, dropoff, riderLocation: null, nowMs });
  expect(cancelled).toMatchObject({ available: false, eta_seconds: null, fresh: false, reason: 'CANCELLED' });

  // Future-skewed observation timestamp never produces negative age or ETA.
  const future = calculateOrderEta({
    orderStatus: 'PICKED_UP',
    pickup,
    dropoff,
    riderLocation: { lat: 28.62, lng: 77.22, observedAtMs: nowMs + 5000 },
    nowMs,
  });
  expect(future.eta_seconds).toBe(0);
  expect(future.age_ms).toBe(0);
});
