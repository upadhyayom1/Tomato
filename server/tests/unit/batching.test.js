import { expect, test } from 'vitest';
import { planBatchRoute } from '../../src/modules/dispatch/batching.js';

const riderAt = { lat: 28.6100, lng: 77.2100 };

test('batches two compatible nearby orders respecting pickup-before-dropoff and detour budget', () => {
  const plan = planBatchRoute({
    riderCapacity: 2,
    riderLocation: riderAt,
    existingOrders: [{
      id: 'order-a',
      status: 'READY',
      pickedUp: false,
      pickup: { lat: 28.6102, lng: 77.2100 },
      dropoff: { lat: 28.6160, lng: 77.2100 },
    }],
    candidateOrder: {
      id: 'order-b',
      status: 'READY',
      pickup: { lat: 28.6105, lng: 77.2100 },
      dropoff: { lat: 28.6180, lng: 77.2100 },
    },
  });

  expect(plan.feasible).toBe(true);
  expect(plan.batched).toBe(true);
  expect(plan.addedDelaySeconds).toBeLessThanOrEqual(300);

  const indexOf = (orderId, type) => plan.stops.findIndex(s => s.orderId === orderId && s.type === type);
  expect(indexOf('order-a', 'PICKUP')).toBeLessThan(indexOf('order-a', 'DROPOFF'));
  expect(indexOf('order-b', 'PICKUP')).toBeLessThan(indexOf('order-b', 'DROPOFF'));
});

test('never batches capacity-one riders, third orders, distant pickups, or excessive detours', () => {
  const orderA = {
    id: 'order-a',
    status: 'READY',
    pickedUp: false,
    pickup: { lat: 28.6100, lng: 77.2100 },
    dropoff: { lat: 28.6200, lng: 77.2100 },
  };
  const closeOrderB = {
    id: 'order-b',
    status: 'READY',
    pickup: { lat: 28.6105, lng: 77.2100 },
    dropoff: { lat: 28.6220, lng: 77.2100 },
  };

  expect(planBatchRoute({
    riderCapacity: 1,
    riderLocation: riderAt,
    existingOrders: [orderA],
    candidateOrder: closeOrderB,
  })).toMatchObject({ feasible: false, reason: 'CAPACITY_ONE_NO_BATCH' });

  expect(planBatchRoute({
    riderCapacity: 3,
    riderLocation: riderAt,
    existingOrders: [orderA, closeOrderB],
    candidateOrder: { ...closeOrderB, id: 'order-c' },
  })).toMatchObject({ feasible: false, reason: 'MAX_BATCH_SIZE_REACHED' });

  expect(planBatchRoute({
    riderCapacity: 2,
    riderLocation: riderAt,
    existingOrders: [orderA],
    candidateOrder: {
      id: 'order-far-pickup',
      status: 'READY',
      pickup: { lat: 28.6400, lng: 77.2100 },
      dropoff: { lat: 28.6500, lng: 77.2100 },
    },
  })).toMatchObject({ feasible: false, reason: 'PICKUP_TOO_FAR' });

  expect(planBatchRoute({
    riderCapacity: 2,
    riderLocation: riderAt,
    existingOrders: [orderA],
    candidateOrder: {
      id: 'order-detour',
      status: 'READY',
      pickup: { lat: 28.6105, lng: 77.2100 },
      // Opposite direction dropoff adds far more than 300s to order A.
      dropoff: { lat: 28.5600, lng: 77.2100 },
    },
  })).toMatchObject({ feasible: false, reason: 'EXCESSIVE_DETOUR' });
});

test('respects already-completed pickup stop for an in-transit order', () => {
  const plan = planBatchRoute({
    riderCapacity: 2,
    riderLocation: { lat: 28.6100, lng: 77.2100 },
    existingOrders: [{
      id: 'order-a',
      status: 'PICKED_UP',
      pickedUp: true,
      pickup: { lat: 28.6100, lng: 77.2100 },
      dropoff: { lat: 28.6150, lng: 77.2100 },
    }],
    candidateOrder: {
      id: 'order-b',
      status: 'READY',
      pickup: { lat: 28.6104, lng: 77.2100 },
      dropoff: { lat: 28.6170, lng: 77.2100 },
    },
  });

  expect(plan.feasible).toBe(true);
  expect(plan.stops.some(s => s.orderId === 'order-a' && s.type === 'PICKUP')).toBe(false);
  expect(plan.stops).toHaveLength(3);
});
