import { expect, test } from 'vitest';
import { DEFAULT_DELAY_THRESHOLDS, classifyDelayEvidence } from '../../src/modules/support/delays.js';

const nowMs = 1_700_000_000_000;

test('classifies every operational delay category strictly from observed evidence', () => {
  expect(classifyDelayEvidence({
    order: { status: 'READY' },
    assignedRiderId: 'rider-1',
    riderLocation: { fresh: false, ageMs: 75_000 },
    redisHealthy: true,
    nowMs,
  }).category).toBe('RIDER_OFFLINE');

  // If Redis is unavailable, never claim RIDER_OFFLINE.
  expect(classifyDelayEvidence({
    order: { status: 'READY' },
    assignedRiderId: 'rider-1',
    riderLocation: null,
    redisHealthy: false,
    nowMs,
  })).toMatchObject({
    category: 'UNKNOWN',
    evidence: [{ signal: 'location_storage_unavailable' }],
  });

  expect(classifyDelayEvidence({
    order: { status: 'READY' },
    offers: [{ status: 'EXPIRED' }, { status: 'EXPIRED' }],
    assignedRiderId: null,
    nowMs,
  }).category).toBe('OFFER_TIMEOUT');

  expect(classifyDelayEvidence({
    order: { status: 'READY' },
    assignedRiderId: null,
    recentOutboxEvents: [{ type: 'ORDER_READY', payload: { reason: 'NO_ELIGIBLE_RIDERS' } }],
    nowMs,
  }).category).toBe('RIDER_SHORTAGE');

  expect(classifyDelayEvidence({
    order: { status: 'ACCEPTED' },
    history: [{ status: 'ACCEPTED', createdAt: new Date(nowMs - (DEFAULT_DELAY_THRESHOLDS.prepSeconds + 10) * 1000) }],
    nowMs,
  }).category).toBe('RESTAURANT_DELAY');

  expect(classifyDelayEvidence({
    order: { status: 'READY' },
    assignedRiderId: 'rider-1',
    assignedAtMs: nowMs - (DEFAULT_DELAY_THRESHOLDS.pickupSeconds + 10) * 1000,
    riderLocation: { fresh: true, ageMs: 5_000 },
    nowMs,
  }).category).toBe('PICKUP_DELAY');

  expect(classifyDelayEvidence({
    order: { status: 'PICKED_UP' },
    history: [{ status: 'PICKED_UP', createdAt: new Date(nowMs - (DEFAULT_DELAY_THRESHOLDS.deliverySeconds + 10) * 1000) }],
    assignedRiderId: 'rider-1',
    riderLocation: { fresh: true, ageMs: 5_000 },
    nowMs,
  }).category).toBe('DELIVERY_DELAY');

  expect(classifyDelayEvidence({
    order: { status: 'PLACED' },
    nowMs,
  }).category).toBe('UNKNOWN');
});
