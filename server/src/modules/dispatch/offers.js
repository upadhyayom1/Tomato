import { randomUUID } from 'node:crypto';
import { DISPATCH_EVENT_TYPES } from '../../infrastructure/queues/dispatchQueue.js';
import {
  DEFAULT_MAX_RETRY_ATTEMPTS,
  DEFAULT_MAX_SCAN_CANDIDATES,
  DEFAULT_PAGE_SIZE,
  DEFAULT_RETRY_BACKOFF_SECONDS,
  DEFAULT_SEARCH_RADIUS_METERS,
  findEligibleRidersForOrder,
  scheduleDispatchRetryOutbox,
} from './candidates.js';
import { DEFAULT_CITY, RIDER_MAX_AGE_MS } from '../riders/keys.js';

export const DEFAULT_OFFER_TTL_SECONDS = 30;

function isPendingOfferConflict(err) {
  if (err?.code !== 'P2002') return false;
  const meta = err.meta ?? {};
  const target = meta.target;
  if (typeof target === 'string' && target === 'one_pending_offer') return true;
  const adapterCause = meta.driverAdapterError?.cause;
  if (adapterCause?.constraint === 'one_pending_offer') return true;
  if (typeof adapterCause?.originalMessage === 'string') {
    return adapterCause.originalMessage.includes('one_pending_offer');
  }
  return false;
}

export async function reserveRiderAndCreateOffer({
  prisma,
  orderId,
  riderId,
  offerTtlSeconds = DEFAULT_OFFER_TTL_SECONDS,
  round = 1,
  excludedRiderIds = [],
}) {
  try {
    return await prisma.$transaction(async tx => {
      // Global lock order: Order first, then Rider.
      const orderRows = await tx.$queryRaw`
        SELECT id, status
        FROM "Order"
        WHERE id = ${orderId}::uuid
        FOR UPDATE
      `;
      const order = orderRows[0];
      if (!order) {
        return { created: false, terminal: true, reason: 'ORDER_NOT_FOUND' };
      }
      if (order.status !== 'READY') {
        return { created: false, terminal: true, reason: 'ORDER_NOT_READY', status: order.status };
      }

      const riderRows = await tx.$queryRaw`
        SELECT id, capacity, reserved, active
        FROM "Rider"
        WHERE id = ${riderId}::uuid
        FOR UPDATE
      `;
      const rider = riderRows[0];
      if (!rider) {
        return { created: false, retryNextCandidate: true, reason: 'RIDER_NOT_FOUND' };
      }

      const activeAssignment = await tx.assignment.findFirst({
        where: { orderId, releasedAt: null },
        select: { offerId: true },
      });
      if (activeAssignment) {
        return { created: false, terminal: true, reason: 'ALREADY_ASSIGNED' };
      }

      const existingPending = await tx.offer.findFirst({
        where: { orderId, status: 'PENDING' },
        select: { id: true },
      });
      if (existingPending) {
        return { created: false, terminal: true, reason: 'OFFER_PENDING' };
      }

      if (rider.reserved + rider.active >= rider.capacity) {
        return { created: false, retryNextCandidate: true, reason: 'RIDER_FULL' };
      }

      const updatedRiders = await tx.$queryRaw`
        UPDATE "Rider"
        SET reserved = reserved + 1
        WHERE id = ${riderId}::uuid
          AND reserved + active < capacity
        RETURNING id, capacity, reserved, active
      `;
      if (updatedRiders.length !== 1) {
        return { created: false, retryNextCandidate: true, reason: 'RIDER_FULL' };
      }

      const offerId = randomUUID();
      // Compute createdAt and expiresAt from one fresh database clock_timestamp() after lock wait.
      const offerRows = await tx.$queryRaw`
        WITH ts AS (SELECT clock_timestamp() AS t)
        INSERT INTO "Offer" (id, "orderId", "riderId", status, "createdAt", "expiresAt")
        SELECT
          ${offerId}::uuid,
          ${orderId}::uuid,
          ${riderId}::uuid,
          'PENDING',
          ts.t,
          ts.t + make_interval(secs => ${offerTtlSeconds})
        FROM ts
        RETURNING
          id,
          "orderId",
          "riderId",
          status,
          "createdAt",
          "expiresAt",
          "expiresAt"::text AS "expiresAtText"
      `;
      const offer = offerRows[0];

      const nextExcluded = [...new Set([...excludedRiderIds, riderId])];
      const payload = JSON.stringify({
        offer_id: offer.id,
        order_id: orderId,
        rider_id: riderId,
        round,
        excluded_rider_ids: nextExcluded,
      });

      await tx.$queryRaw`
        INSERT INTO "OutboxEvent" (id, "orderId", type, payload, "availableAt")
        VALUES (
          gen_random_uuid(),
          ${orderId}::uuid,
          ${DISPATCH_EVENT_TYPES.OFFER_EXPIRE},
          ${payload}::jsonb,
          ${offer.expiresAtText}::timestamptz
        )
      `;

      return {
        created: true,
        offer: {
          id: offer.id,
          orderId: offer.orderId,
          riderId: offer.riderId,
          status: offer.status,
          createdAt: offer.createdAt,
          expiresAt: offer.expiresAt,
        },
        rider: updatedRiders[0],
      };
    });
  } catch (err) {
    if (isPendingOfferConflict(err)) {
      return { created: false, terminal: true, reason: 'OFFER_PENDING' };
    }
    throw err;
  }
}

export async function dispatchOrderWithOffers({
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
  offerTtlSeconds = DEFAULT_OFFER_TTL_SECONDS,
  maxRetries = DEFAULT_MAX_RETRY_ATTEMPTS,
  retryBackoffSeconds = DEFAULT_RETRY_BACKOFF_SECONDS,
  maxContentionAttempts = 3,
  jobId,
  nowMs,
}) {
  let triedCount = 0;
  let lastStats = null;

  for (let attempt = 0; attempt < maxContentionAttempts; attempt += 1) {
    const selection = await findEligibleRidersForOrder({
      prisma,
      redis,
      city,
      orderId,
      restaurantId,
      excludedRiderIds,
      round,
      retryAttempt,
      radiusMeters,
      pageSize,
      maxScanCandidates,
      maxAgeMs,
      maxRetries,
      retryBackoffSeconds,
      jobId,
      nowMs,
    });

    if (selection.outcome !== 'selected') {
      return { ...selection, triedCount };
    }

    lastStats = selection.stats;

    for (const candidate of selection.candidates) {
      triedCount += 1;
      const reservation = await reserveRiderAndCreateOffer({
        prisma,
        orderId,
        riderId: candidate.riderId,
        offerTtlSeconds,
        round,
        excludedRiderIds,
      });

      if (reservation.created) {
        return {
          outcome: 'offer_created',
          order_id: orderId,
          offer: reservation.offer,
          stats: lastStats,
          triedCount,
        };
      }

      if (reservation.terminal) {
        return {
          outcome: 'skipped',
          reason: reservation.reason,
          order_id: orderId,
          stats: lastStats,
          triedCount,
        };
      }
      // On rider contention (full/missing), release locks and try the next candidate.
    }
  }

  const retry = await scheduleDispatchRetryOutbox(prisma, {
    orderId,
    round,
    retryAttempt,
    excludedRiderIds,
    reason: 'CANDIDATE_CONTENTION',
    maxRetries,
    retryBackoffSeconds,
    jobId,
  });

  return {
    outcome: retry.scheduled ? 'retry_scheduled' : retry.exhausted ? 'exhausted' : 'skipped',
    reason: 'CANDIDATE_CONTENTION',
    retry,
    stats: lastStats,
    triedCount,
  };
}

export async function listActiveOffersForRider(prisma, riderId) {
  const rows = await prisma.$queryRaw`
    SELECT id AS offer_id, "orderId" AS order_id
    FROM "Offer"
    WHERE "riderId" = ${riderId}::uuid
      AND status = 'PENDING'
      AND "expiresAt" > clock_timestamp()
    ORDER BY "expiresAt" ASC, id ASC
  `;
  return {
    offers: rows.map(row => ({
      offer_id: row.offer_id,
      order_id: row.order_id,
    })),
  };
}
