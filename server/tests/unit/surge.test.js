import { describe, expect, test } from 'vitest';
import {
  areaBoundsForPoint,
  areaKeyForPoint,
  computeSurgeRatio,
  decideSurgeState,
  normalizeRadiusStages,
} from '../../src/modules/dispatch/surge.js';

describe('surge-aware dispatch helpers', () => {
  test('groups nearby coordinates into consistent grid cells', () => {
    const a = areaKeyForPoint({ lat: 28.6101, lng: 77.2102 }, 0.02);
    const b = areaKeyForPoint({ lat: 28.6199, lng: 77.2198 }, 0.02);
    const c = areaKeyForPoint({ lat: 28.6301, lng: 77.2102 }, 0.02);
    expect(a).toBe(b);
    expect(c).not.toBe(a);

    const bounds = areaBoundsForPoint({ lat: 28.6101, lng: 77.2102 }, 0.02);
    expect(bounds.areaKey).toBe(a);
    expect(28.6101).toBeGreaterThanOrEqual(bounds.minLat);
    expect(28.6101).toBeLessThan(bounds.maxLat);
    expect(77.2102).toBeGreaterThanOrEqual(bounds.minLng);
    expect(77.2102).toBeLessThan(bounds.maxLng);
  });

  test('computes ratio and handles zero supply explicitly', () => {
    expect(computeSurgeRatio({ waitingOrders: 0, availableSlots: 0 })).toEqual({
      ratio: null,
      zeroSupply: false,
    });
    expect(computeSurgeRatio({ waitingOrders: 3, availableSlots: 0 })).toEqual({
      ratio: null,
      zeroSupply: true,
    });
    expect(computeSurgeRatio({ waitingOrders: 3, availableSlots: 2 })).toEqual({
      ratio: 1.5,
      zeroSupply: false,
    });
  });

  test('applies hysteresis, staged escalation, recovery, and hard radius cap', () => {
    expect(
      normalizeRadiusStages({
        baseRadiusMeters: 5000,
        radiusStages: [5000, 8000, 25000],
        maxRadiusMeters: 10000,
      }),
    ).toEqual([5000, 8000, 10000]);

    // Normal demand stays at base radius.
    const normal = decideSurgeState({ waitingOrders: 1, availableSlots: 1 });
    expect(normal).toMatchObject({ active: false, stage: 0, radiusMeters: 5000, reason: 'NORMAL_DEMAND' });

    // Enter surge at ratio >= 2.0.
    const entered = decideSurgeState({ waitingOrders: 2, availableSlots: 1, previousState: normal });
    expect(entered).toMatchObject({ active: true, stage: 1, radiusMeters: 7500, reason: 'HIGH_DEMAND_SURGE' });

    // Sustained surge escalates to stage 2 (hard cap 10000m).
    const escalated = decideSurgeState({ waitingOrders: 4, availableSlots: 1, previousState: entered });
    expect(escalated).toMatchObject({ active: true, stage: 2, radiusMeters: 10000, reason: 'HIGH_DEMAND_ESCALATED' });

    // Further demand cannot exceed hard cap.
    const capped = decideSurgeState({ waitingOrders: 10, availableSlots: 1, previousState: escalated });
    expect(capped).toMatchObject({ active: true, stage: 2, radiusMeters: 10000, maxRadiusMeters: 10000 });

    // Hysteresis holds surge between exit (1.3) and enter (2.0).
    const held = decideSurgeState({ waitingOrders: 3, availableSlots: 2, previousState: entered });
    expect(held).toMatchObject({ active: true, stage: 1, radiusMeters: 7500, reason: 'SURGE_HYSTERESIS_HOLD' });

    // Recovery drops back below exit threshold (1.3).
    const recovered = decideSurgeState({ waitingOrders: 1, availableSlots: 1, previousState: held });
    expect(recovered).toMatchObject({ active: false, stage: 0, radiusMeters: 5000, reason: 'SURGE_RECOVERED' });

    // Zero supply with waiting orders enters surge explicitly.
    const zeroSupply = decideSurgeState({ waitingOrders: 1, availableSlots: 0 });
    expect(zeroSupply).toMatchObject({
      active: true,
      stage: 1,
      radiusMeters: 7500,
      ratio: null,
      zeroSupply: true,
      reason: 'ZERO_SUPPLY_SURGE',
    });
  });
});
