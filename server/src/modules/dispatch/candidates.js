import { DISPATCH_EVENT_TYPES, DISPATCH_QUEUE } from '../../infrastructure/queues/dispatchQueue.js';
import { log } from '../../logger.js';
import { DEFAULT_CITY, RIDER_MAX_AGE_MS } from '../riders/keys.js';
import { findGeoCandidatesWithFreshness } from '../riders/locationIndex.js';
import { evaluateSurgeForPickup } from './surge.js';

export const DEFAULT_SEARCH_RADIUS_METERS = 5_000;
export const DEFAULT_PAGE_SIZE = 20;
export const DEFAULT_MAX_SCAN_CANDIDATES = 200;
export const DEFAULT_MAX_RETRY_ATTEMPTS = 5;
export const DEFAULT_MAX_DISPATCH_ROUNDS = 3;
export const DEFAULT_ROUND_RESET_BACKOFF_SECONDS = 60;
export const DEFAULT_RETRY_BACKOFF_SECONDS = Object.freeze([5, 10, 20, 30, 60]);

export function computeDispatchRetryBackoffSeconds(
  retryAttempt,
  schedule = DEFAULT_RETRY_BACKOFF_SECONDS,
) {
  const index = Math.min(Math.max(0, retryAttempt), schedule.length - 1);
  return schedule[index];
}

export async function selectEligibleRiders({
  prisma,
  redis,
  city = DEFAULT_CITY,
  pickupLat,
  pickupLng,
  radiusMeters = DEFAULT_SEARCH_RADIUS_METERS,
  pageSize = DEFAULT_PAGE_SIZE,
  maxScanCandidates = DEFAULT_MAX_SCAN_CANDIDATES,
  maxAgeMs = RIDER_MAX_AGE_MS,
  excludedRiderIds = [],
  nowMs,
}) {
  const excludedSet = new Set(excludedRiderIds);
  const inspectedOnlineIds = new Set();
  const eligible = [];

  const stats = {
    radiusMeters,
    rawCount: 0,
    staleCount: 0,
    excludedCount: 0,
    fullCount: 0,
    missingProfileCount: 0,
    pagesScanned: 0,
    eligibleCount: 0,
  };

  let pageLimit = Math.min(pageSize, maxScanCandidates);

  // Expand the GEO search page whenever closer candidates are stale, excluded, or full.
  while (pageLimit <= maxScanCandidates) {
    stats.pagesScanned += 1;
    const { rawCount, staleCount, online } = await findGeoCandidatesWithFreshness(redis, {
      city,
      lat: pickupLat,
      lng: pickupLng,
      radiusMeters,
      count: pageLimit,
      maxAgeMs,
      nowMs,
    });

    stats.rawCount = rawCount;
    stats.staleCount = staleCount;

    const batchCandidates = [];
    for (const candidate of online) {
      if (inspectedOnlineIds.has(candidate.riderId)) continue;
      inspectedOnlineIds.add(candidate.riderId);

      if (excludedSet.has(candidate.riderId)) {
        stats.excludedCount += 1;
        continue;
      }
      batchCandidates.push(candidate);
    }

    if (batchCandidates.length > 0) {
      const ids = batchCandidates.map(c => c.riderId);
      const capacities = await prisma.sql`
        SELECT id, capacity, reserved, active FROM "Rider" WHERE id = ANY(${ids}::uuid[])
      `;
      const capacityById = new Map(capacities.map(row => [row.id, row]));

      for (const candidate of batchCandidates) {
        const rider = capacityById.get(candidate.riderId);
        if (!rider) {
          stats.missingProfileCount += 1;
          continue;
        }
        const availableSlots = rider.capacity - (rider.reserved + rider.active);
        if (availableSlots <= 0) {
          stats.fullCount += 1;
          continue;
        }
        eligible.push({
          ...candidate,
          capacity: rider.capacity,
          reserved: rider.reserved,
          active: rider.active,
          availableSlots,
        });
      }
    }

    if (eligible.length > 0 || rawCount < pageLimit || pageLimit >= maxScanCandidates) {
      break;
    }

    pageLimit = Math.min(maxScanCandidates, pageLimit + pageSize);
  }

  eligible.sort((a, b) => {
    if (a.distanceMeters !== b.distanceMeters) {
      return a.distanceMeters - b.distanceMeters;
    }
    return a.riderId.localeCompare(b.riderId);
  });

  stats.eligibleCount = eligible.length;
  return { candidates: eligible, stats };
}

export async function scheduleDispatchRetryOutbox(
  prisma,
  {
    orderId,
    round = 1,
    retryAttempt = 0,
    excludedRiderIds = [],
    reason = 'NO_ELIGIBLE_RIDERS',
    maxRetries = DEFAULT_MAX_RETRY_ATTEMPTS,
    maxRounds = DEFAULT_MAX_DISPATCH_ROUNDS,
    roundResetBackoffSeconds = DEFAULT_ROUND_RESET_BACKOFF_SECONDS,
    retryBackoffSeconds = DEFAULT_RETRY_BACKOFF_SECONDS,
    jobId,
  },
) {
  const isRoundExhausted = retryAttempt >= maxRetries;
  const shouldResetRound = isRoundExhausted && excludedRiderIds.length > 0 && round < maxRounds;

  if (isRoundExhausted && !shouldResetRound) {
    log.warn('dispatch.candidates_exhausted', {
      queue: DISPATCH_QUEUE,
      role: 'worker',
      jobId,
      attempt: retryAttempt,
      code: 'NO_ELIGIBLE_RIDERS',
    });
    return { scheduled: false, exhausted: true, round, retryAttempt };
  }

  const backoffSeconds = shouldResetRound
    ? roundResetBackoffSeconds
    : computeDispatchRetryBackoffSeconds(retryAttempt, retryBackoffSeconds);
  const nextRound = shouldResetRound ? round + 1 : round;
  const nextRetryAttempt = shouldResetRound ? 0 : retryAttempt + 1;
  const nextExcluded = shouldResetRound ? [] : excludedRiderIds;
  const nextReason = shouldResetRound ? 'ROUND_RESET' : reason;

  const created = await prisma.$transaction(async tx => {
    const orderRows = await tx.$queryRaw`
      SELECT id, status
      FROM "Order"
      WHERE id = ${orderId}::uuid
      FOR UPDATE
    `;
    const order = orderRows[0];
    if (!order || order.status !== 'READY') return false;

    const existingBlock = await tx.$queryRaw`
      SELECT 1 AS blocked
      WHERE EXISTS (
        SELECT 1 FROM "Assignment" a
        WHERE a."orderId" = ${orderId}::uuid AND a."releasedAt" IS NULL
      )
      OR EXISTS (
        SELECT 1 FROM "Offer" f
        WHERE f."orderId" = ${orderId}::uuid
          AND f.status = 'PENDING'
          AND f."expiresAt" > clock_timestamp()
      )
    `;
    if (existingBlock.length > 0) return false;

    const payload = JSON.stringify({
      order_id: orderId,
      reason: nextReason,
      round: nextRound,
      retry_attempt: nextRetryAttempt,
      excluded_rider_ids: nextExcluded,
    });

    await tx.$queryRaw`
      INSERT INTO "OutboxEvent" (id, "orderId", type, payload, "availableAt")
      VALUES (
        gen_random_uuid(),
        ${orderId}::uuid,
        ${DISPATCH_EVENT_TYPES.ORDER_READY},
        ${payload}::jsonb,
        clock_timestamp() + make_interval(secs => ${backoffSeconds})
      )
    `;
    return true;
  });

  return {
    scheduled: created,
    exhausted: false,
    roundReset: shouldResetRound,
    backoffSeconds,
    round: nextRound,
    nextRetryAttempt,
  };
}

export async function findEligibleRidersForOrder({
  prisma,
  redis,
  city = DEFAULT_CITY,
  orderId,
  restaurantId,
  excludedRiderIds = [],
  round = 1,
  retryAttempt = 0,
  radiusMeters = DEFAULT_SEARCH_RADIUS_METERS,
  pageSize = DEFAULT_PAGE_SIZE,
  maxScanCandidates = DEFAULT_MAX_SCAN_CANDIDATES,
  maxAgeMs = RIDER_MAX_AGE_MS,
  maxRetries = DEFAULT_MAX_RETRY_ATTEMPTS,
  retryBackoffSeconds = DEFAULT_RETRY_BACKOFF_SECONDS,
  surge = {},
  jobId,
  nowMs,
}) {
  // Fetch pickup coordinates and search candidates outside database row locks.
  const [restaurant] = await prisma.sql`
    SELECT lat, lng FROM "Restaurant" WHERE id = ${restaurantId}::uuid
  `;
  if (!restaurant) {
    return { outcome: 'skipped', reason: 'RESTAURANT_NOT_FOUND' };
  }

  const surgeOptions = {
    prisma,
    redis,
    city,
    pickupLat: restaurant.lat,
    pickupLng: restaurant.lng,
    baseRadiusMeters: surge?.baseRadiusMeters ?? radiusMeters,
    cellDegrees: surge?.cellDegrees,
    radiusStages: surge?.radiusStages,
    maxRadiusMeters: surge?.maxRadiusMeters,
    enterRatio: surge?.enterRatio,
    exitRatio: surge?.exitRatio,
    stateTtlSeconds: surge?.stateTtlSeconds,
    supplyScanLimit: surge?.supplyScanLimit,
    maxAgeMs,
    nowMs,
    enabled: Boolean(surge?.enabled),
  };
  const search = radius => selectEligibleRiders({
    prisma,
    redis,
    city,
    pickupLat: restaurant.lat,
    pickupLng: restaurant.lng,
    radiusMeters: radius,
    pageSize,
    maxScanCandidates,
    maxAgeMs,
    excludedRiderIds,
    nowMs,
  });

  // The common case uses the base radius. Overlap that read with surge
  // evaluation. Only use expanded results after the surge decision is known.
  const [surgeDecision, nearby] = await Promise.all([
    evaluateSurgeForPickup(surgeOptions),
    search(radiusMeters),
  ]);
  const { candidates, stats } = surgeDecision.enabled && surgeDecision.radiusMeters !== radiusMeters
    ? await search(surgeDecision.radiusMeters)
    : nearby;

  if (candidates.length === 0) {
    const retry = await scheduleDispatchRetryOutbox(prisma, {
      orderId,
      round,
      retryAttempt,
      excludedRiderIds,
      reason: 'NO_ELIGIBLE_RIDERS',
      maxRetries,
      retryBackoffSeconds,
      jobId,
    });
    return {
      outcome: retry.scheduled ? 'retry_scheduled' : retry.exhausted ? 'exhausted' : 'skipped',
      reason: 'NO_ELIGIBLE_RIDERS',
      retry,
      stats,
      surge: surgeDecision,
    };
  }

  return {
    outcome: 'selected',
    order_id: orderId,
    candidate: candidates[0],
    candidates,
    stats,
    surge: surgeDecision,
  };
}
