import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canRestaurantAccept,
  canRiderAcceptOffer,
  canTransitionOrderStatus,
  computeBearingDeg,
  formatDistance,
  formatINR,
  getOfferRemainingSeconds,
  haversineMeters,
  interpolateLatLng,
} from './orderRules';

test('formatINR formats integer paise cleanly in Indian Rupees', () => {
  assert.equal(formatINR(34900), '₹349');
  assert.equal(formatINR(124950), '₹1,249.50');
  assert.equal(formatINR(0), '₹0');
  assert.equal(formatINR(null), '—');
});

test('payment guard prevents accepting unpaid orders', () => {
  assert.equal(canRestaurantAccept({ status: 'PLACED', paymentStatus: 'PENDING' }), false);
  assert.equal(canRestaurantAccept({ status: 'PLACED', paymentStatus: 'FAILED' }), false);
  assert.equal(canRestaurantAccept({ status: 'PLACED', paymentStatus: 'PAID' }), true);
  assert.equal(canRestaurantAccept({ status: 'ACCEPTED', paymentStatus: 'PAID' }), false);
});

test('order state machine enforces sequential transitions and terminal states', () => {
  assert.equal(canTransitionOrderStatus('PLACED', 'ACCEPTED', 'PENDING').allowed, false);
  assert.equal(canTransitionOrderStatus('PLACED', 'ACCEPTED', 'PAID').allowed, true);
  assert.equal(canTransitionOrderStatus('PLACED', 'READY', 'PAID').allowed, false);
  assert.equal(canTransitionOrderStatus('ACCEPTED', 'READY', 'PAID').allowed, true);
  assert.equal(canTransitionOrderStatus('READY', 'PICKED_UP', 'PAID').allowed, true);
  assert.equal(canTransitionOrderStatus('PICKED_UP', 'DELIVERED', 'PAID').allowed, true);
  assert.equal(canTransitionOrderStatus('DELIVERED', 'CANCELLED', 'PAID').allowed, false);
  assert.equal(canTransitionOrderStatus('CANCELLED', 'ACCEPTED', 'PAID').allowed, false);
});

test('rider offer guard enforces server expiry and max capacity', () => {
  const now = 1_700_000_000_000;
  const validOffer = { expiresAt: new Date(now + 15_000).toISOString() };
  const expiredOffer = { expiresAt: new Date(now - 2_000).toISOString() };

  assert.equal(getOfferRemainingSeconds(validOffer.expiresAt, now), 15);
  assert.equal(getOfferRemainingSeconds(expiredOffer.expiresAt, now), 0);

  assert.equal(canRiderAcceptOffer(validOffer, 1, 2, now).allowed, true);
  assert.equal(canRiderAcceptOffer(validOffer, 2, 2, now).allowed, false);
  assert.equal(canRiderAcceptOffer(expiredOffer, 0, 2, now).allowed, false);
});

test('geo utilities calculate distance, bearing, and interpolation accurately', () => {
  const indiranagar = { lat: 12.9784, lng: 77.6408 };
  const ulsoor = { lat: 12.9817, lng: 77.6285 };
  const dist = haversineMeters(indiranagar, ulsoor);
  assert.ok(dist > 1200 && dist < 1600, `Expected ~1.4km, got ${dist}`);

  assert.equal(Math.round(computeBearingDeg({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })), 0);
  assert.equal(Math.round(computeBearingDeg({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })), 90);

  const mid = interpolateLatLng(indiranagar, ulsoor, 0.5);
  assert.ok(Math.abs(mid.lat - (indiranagar.lat + ulsoor.lat) / 2) < 1e-6);
  assert.equal(formatDistance(420), '420 m');
  assert.equal(formatDistance(1450), '1.5 km');
});
