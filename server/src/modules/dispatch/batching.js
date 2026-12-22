import {
  DEFAULT_ROAD_MULTIPLIER,
  DEFAULT_SPEED_MPS,
  estimateEtaSecondsFromDistance,
  haversineDistanceMeters,
} from '../tracking/eta.js';

export const DEFAULT_MAX_BATCH_ORDERS = 2;
export const DEFAULT_MAX_PICKUP_DISTANCE_METERS = 1500;
export const DEFAULT_MAX_BATCH_DETOUR_SECONDS = 300; // 5 min added delay for existing order
export const DEFAULT_MAX_BATCH_ORDER_ETA_SECONDS = 3600;

function simulateSequence({ startPoint, stops, roadMultiplier, speedMetersPerSecond }) {
  let current = startPoint;
  let totalDistance = 0;
  const arrivalSeconds = {};

  for (const stop of stops) {
    totalDistance += haversineDistanceMeters(current, stop);
    const elapsedSeconds = estimateEtaSecondsFromDistance(totalDistance, {
      roadMultiplier,
      speedMetersPerSecond,
    });
    if (stop.type === 'DROPOFF') {
      arrivalSeconds[stop.orderId] = elapsedSeconds;
    }
    current = stop;
  }

  return {
    totalDistance,
    totalSeconds: estimateEtaSecondsFromDistance(totalDistance, {
      roadMultiplier,
      speedMetersPerSecond,
    }),
    arrivalSeconds,
  };
}

function generateValidPermutations(stops) {
  const results = [];
  const used = new Array(stops.length).fill(false);
  const current = [];
  const pickedUp = new Set();

  // Map which orders require a pickup stop before their dropoff stop.
  const needsPickup = new Set(stops.filter(s => s.type === 'PICKUP').map(s => s.orderId));

  function backtrack() {
    if (current.length === stops.length) {
      results.push([...current]);
      return;
    }

    for (let i = 0; i < stops.length; i += 1) {
      if (used[i]) continue;
      const stop = stops[i];
      if (stop.type === 'DROPOFF' && needsPickup.has(stop.orderId) && !pickedUp.has(stop.orderId)) {
        continue;
      }

      used[i] = true;
      current.push(stop);
      if (stop.type === 'PICKUP') pickedUp.add(stop.orderId);

      backtrack();

      if (stop.type === 'PICKUP') pickedUp.delete(stop.orderId);
      current.pop();
      used[i] = false;
    }
  }

  backtrack();
  return results;
}

function sequenceSignature(stops) {
  return stops.map(s => `${s.type}:${s.orderId}`).join('|');
}

function remainingStopsForOrder(order) {
  const stops = [];
  if (!order.pickedUp && order.status !== 'PICKED_UP') {
    stops.push({
      orderId: order.id,
      type: 'PICKUP',
      lat: order.pickup.lat,
      lng: order.pickup.lng,
    });
  }
  stops.push({
    orderId: order.id,
    type: 'DROPOFF',
    lat: order.dropoff.lat,
    lng: order.dropoff.lng,
  });
  return stops;
}

export function planBatchRoute({
  riderCapacity,
  riderLocation,
  existingOrders = [],
  candidateOrder,
  maxPickupDistanceMeters = DEFAULT_MAX_PICKUP_DISTANCE_METERS,
  maxDetourSeconds = DEFAULT_MAX_BATCH_DETOUR_SECONDS,
  maxOrderEtaSeconds = DEFAULT_MAX_BATCH_ORDER_ETA_SECONDS,
  roadMultiplier = DEFAULT_ROAD_MULTIPLIER,
  speedMetersPerSecond = DEFAULT_SPEED_MPS,
}) {
  if (existingOrders.length === 0) {
    const stops = remainingStopsForOrder({ ...candidateOrder, pickedUp: false });
    const sim = simulateSequence({
      startPoint: riderLocation ?? candidateOrder.pickup,
      stops,
      roadMultiplier,
      speedMetersPerSecond,
    });
    return {
      feasible: true,
      batched: false,
      stops,
      addedDelaySeconds: 0,
      totalSeconds: sim.totalSeconds,
      orderEtaSeconds: sim.arrivalSeconds,
    };
  }

  if (riderCapacity < DEFAULT_MAX_BATCH_ORDERS) {
    return { feasible: false, reason: 'CAPACITY_ONE_NO_BATCH' };
  }

  if (existingOrders.length >= DEFAULT_MAX_BATCH_ORDERS) {
    return { feasible: false, reason: 'MAX_BATCH_SIZE_REACHED' };
  }

  const orderA = existingOrders[0];
  const pickupDistanceMeters = haversineDistanceMeters(orderA.pickup, candidateOrder.pickup);
  if (pickupDistanceMeters > maxPickupDistanceMeters) {
    return {
      feasible: false,
      reason: 'PICKUP_TOO_FAR',
      pickupDistanceMeters: Math.round(pickupDistanceMeters),
    };
  }

  const startPoint = riderLocation ?? orderA.pickup;
  const remainingA = remainingStopsForOrder(orderA);
  const stopsB = remainingStopsForOrder({ ...candidateOrder, pickedUp: false });

  const baselineA = simulateSequence({
    startPoint,
    stops: remainingA,
    roadMultiplier,
    speedMetersPerSecond,
  });
  const baselineEtaA = baselineA.arrivalSeconds[orderA.id] ?? 0;

  const baselineB = simulateSequence({
    startPoint,
    stops: stopsB,
    roadMultiplier,
    speedMetersPerSecond,
  });
  const baselineEtaB = baselineB.arrivalSeconds[candidateOrder.id] ?? 0;

  const permutations = generateValidPermutations([...remainingA, ...stopsB]);
  let best = null;
  let minDetourSeconds = Number.POSITIVE_INFINITY;

  for (const stops of permutations) {
    const sim = simulateSequence({
      startPoint,
      stops,
      roadMultiplier,
      speedMetersPerSecond,
    });

    const arrivalA = sim.arrivalSeconds[orderA.id] ?? 0;
    const arrivalB = sim.arrivalSeconds[candidateOrder.id] ?? 0;
    const detourA = Math.max(0, arrivalA - baselineEtaA);
    const detourB = Math.max(0, arrivalB - baselineEtaB);
    const maxOrderDetour = Math.max(detourA, detourB);
    if (maxOrderDetour < minDetourSeconds) {
      minDetourSeconds = maxOrderDetour;
    }

    // Protect both customers from excessive detour, not just the first order.
    if (detourA > maxDetourSeconds || detourB > maxDetourSeconds || arrivalB > maxOrderEtaSeconds) {
      continue;
    }

    const sig = sequenceSignature(stops);
    if (
      !best
      || sim.totalSeconds < best.totalSeconds
      || (sim.totalSeconds === best.totalSeconds && detourA < best.addedDelaySeconds)
      || (
        sim.totalSeconds === best.totalSeconds
        && detourA === best.addedDelaySeconds
        && sig < best.signature
      )
    ) {
      best = {
        stops,
        addedDelaySeconds: detourA,
        totalSeconds: sim.totalSeconds,
        orderEtaSeconds: sim.arrivalSeconds,
        signature: sig,
        pickupDistanceMeters: Math.round(pickupDistanceMeters),
      };
    }
  }

  if (!best) {
    return {
      feasible: false,
      reason: 'EXCESSIVE_DETOUR',
      minDetourSeconds: Number.isFinite(minDetourSeconds) ? minDetourSeconds : null,
      pickupDistanceMeters: Math.round(pickupDistanceMeters),
    };
  }

  return {
    feasible: true,
    batched: true,
    stops: best.stops,
    addedDelaySeconds: best.addedDelaySeconds,
    totalSeconds: best.totalSeconds,
    orderEtaSeconds: best.orderEtaSeconds,
    pickupDistanceMeters: best.pickupDistanceMeters,
  };
}

export function computePerOrderRouteEtas({
  riderLocation,
  pendingStops,
  roadMultiplier = DEFAULT_ROAD_MULTIPLIER,
  speedMetersPerSecond = DEFAULT_SPEED_MPS,
}) {
  if (!riderLocation || !Array.isArray(pendingStops) || pendingStops.length === 0) {
    return {};
  }
  const sim = simulateSequence({
    startPoint: riderLocation,
    stops: pendingStops,
    roadMultiplier,
    speedMetersPerSecond,
  });
  return sim.arrivalSeconds;
}
