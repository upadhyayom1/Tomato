export const DEFAULT_DELAY_THRESHOLDS = Object.freeze({
  prepSeconds: 900, // 15 min from ACCEPTED to READY
  pickupSeconds: 600, // 10 min from assignment/READY to PICKED_UP
  deliverySeconds: 1800, // 30 min from PICKED_UP to DELIVERED
  riderStaleSeconds: 60, // Redis online cutoff
});

function findStageTimestampMs(history, status) {
  const entry = history.find(item => item.status === status);
  return entry ? new Date(entry.createdAt).getTime() : null;
}

function secondsBetween(startMs, endMs) {
  if (startMs === null || endMs === null) return null;
  return Math.max(0, Math.round((endMs - startMs) / 1000));
}

export function classifyDelayEvidence({
  order,
  history = [],
  offers = [],
  assignedRiderId = null,
  assignedAtMs = null,
  riderLocation = null,
  redisHealthy = true,
  recentOutboxEvents = [],
  dispatchDecisions = [],
  nowMs = Date.now(),
  thresholds = DEFAULT_DELAY_THRESHOLDS,
}) {
  const evidence = [];
  const acceptedMs = findStageTimestampMs(history, 'ACCEPTED');
  const readyMs = findStageTimestampMs(history, 'READY');
  const pickedUpMs = findStageTimestampMs(history, 'PICKED_UP');
  const deliveredMs = findStageTimestampMs(history, 'DELIVERED');

  const expiredOffers = offers.filter(offer => offer.status === 'EXPIRED').length;
  const shortageOutboxEvents = recentOutboxEvents.filter(
    event => event.type === 'ORDER_READY' && event.payload?.reason === 'NO_ELIGIBLE_RIDERS',
  ).length;
  const shortageDecisions = dispatchDecisions.filter(
    decision => decision.reason === 'NO_ELIGIBLE_RIDERS',
  ).length;
  const shortageEvents = Math.max(shortageOutboxEvents, shortageDecisions);

  let category = 'UNKNOWN';

  // Check active rider offline only when location storage is healthy.
  if (assignedRiderId) {
    if (!redisHealthy) {
      evidence.push({ signal: 'location_storage_unavailable' });
    } else if (
      riderLocation
      && (riderLocation.fresh === false || riderLocation.ageMs >= thresholds.riderStaleSeconds * 1000)
    ) {
      const ageSeconds = Math.round((riderLocation.ageMs ?? (nowMs - riderLocation.observedAtMs)) / 1000);
      evidence.push({ signal: 'rider_ping_stale', age_seconds: ageSeconds, threshold_seconds: thresholds.riderStaleSeconds });
      category = 'RIDER_OFFLINE';
    }
  }

  // Delivery stage delay.
  if (pickedUpMs !== null) {
    const deliverySeconds = secondsBetween(pickedUpMs, deliveredMs ?? nowMs);
    if (deliverySeconds !== null && deliverySeconds > thresholds.deliverySeconds) {
      evidence.push({
        signal: 'delivery_duration_exceeded',
        duration_seconds: deliverySeconds,
        threshold_seconds: thresholds.deliverySeconds,
      });
      if (category === 'UNKNOWN') category = 'DELIVERY_DELAY';
    }
  }

  // Pickup stage delay (assigned and waiting at READY).
  if (assignedRiderId && order.status === 'READY') {
    const waitStartMs = assignedAtMs ?? readyMs;
    const pickupWaitSeconds = secondsBetween(waitStartMs, nowMs);
    if (pickupWaitSeconds !== null && pickupWaitSeconds > thresholds.pickupSeconds) {
      evidence.push({
        signal: 'pickup_wait_exceeded',
        duration_seconds: pickupWaitSeconds,
        threshold_seconds: thresholds.pickupSeconds,
      });
      if (category === 'UNKNOWN') category = 'PICKUP_DELAY';
    }
  }

  // Unassigned READY offer timeouts.
  if (!assignedRiderId && expiredOffers > 0) {
    evidence.push({ signal: 'expired_offers_present', expired_count: expiredOffers });
    if (category === 'UNKNOWN') category = 'OFFER_TIMEOUT';
  }

  // Unassigned READY rider shortage from recorded candidate searches.
  if (!assignedRiderId && shortageEvents > 0) {
    evidence.push({ signal: 'no_eligible_riders_recorded', retry_count: shortageEvents });
    if (category === 'UNKNOWN') category = 'RIDER_SHORTAGE';
  }

  // Preparation stage delay.
  if (acceptedMs !== null) {
    const prepSeconds = secondsBetween(acceptedMs, readyMs ?? nowMs);
    if (prepSeconds !== null && prepSeconds > thresholds.prepSeconds) {
      evidence.push({
        signal: 'preparation_duration_exceeded',
        duration_seconds: prepSeconds,
        threshold_seconds: thresholds.prepSeconds,
      });
      if (category === 'UNKNOWN') category = 'RESTAURANT_DELAY';
    }
  }

  const summary = buildDelaySummary({ category, orderStatus: order.status, evidence, expiredOffers });

  return {
    category,
    observed_at: new Date(nowMs).toISOString(),
    thresholds,
    evidence,
    summary,
  };
}

function buildDelaySummary({ category, orderStatus, evidence, expiredOffers }) {
  switch (category) {
    case 'RIDER_OFFLINE': {
      const item = evidence.find(e => e.signal === 'rider_ping_stale');
      return `Assigned rider has not sent a fresh ping for ${item.age_seconds} seconds (threshold ${item.threshold_seconds}s).`;
    }
    case 'OFFER_TIMEOUT':
      return `Order is ${orderStatus} and ${expiredOffers} rider offer${expiredOffers === 1 ? '' : 's'} expired without acceptance. The recorded history does not explain why riders did not respond.`;
    case 'RIDER_SHORTAGE':
      return `Order is ${orderStatus} and recent dispatch searches recorded no available eligible riders.`;
    case 'RESTAURANT_DELAY': {
      const item = evidence.find(e => e.signal === 'preparation_duration_exceeded');
      return `Restaurant preparation lasted ${item.duration_seconds} seconds (target ${item.threshold_seconds}s).`;
    }
    case 'PICKUP_DELAY': {
      const item = evidence.find(e => e.signal === 'pickup_wait_exceeded');
      return `Order has waited ${item.duration_seconds} seconds for pickup after assignment (target ${item.threshold_seconds}s).`;
    }
    case 'DELIVERY_DELAY': {
      const item = evidence.find(e => e.signal === 'delivery_duration_exceeded');
      return `Delivery transit lasted ${item.duration_seconds} seconds (target ${item.threshold_seconds}s).`;
    }
    default:
      return `Order is currently ${orderStatus}. Available evidence does not establish a specific delay cause.`;
  }
}
