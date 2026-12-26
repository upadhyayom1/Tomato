import { randomUUID } from 'node:crypto';
import { AppError } from '../../errors/appError.js';
import { DISPATCH_EVENT_TYPES } from '../../infrastructure/queues/dispatchQueue.js';
import { DEFAULT_CITY, RIDER_MAX_AGE_MS } from '../riders/keys.js';
import { getRiderLocation } from '../riders/locationIndex.js';
import { planBatchRoute } from './batching.js';
import {
  DEFAULT_MAX_RETRY_ATTEMPTS,
  DEFAULT_MAX_SCAN_CANDIDATES,
  DEFAULT_PAGE_SIZE,
  DEFAULT_RETRY_BACKOFF_SECONDS,
  DEFAULT_SEARCH_RADIUS_METERS,
  findEligibleRidersForOrder,
  scheduleDispatchRetryOutbox,
} from './candidates.js';
import { recordDispatchDecision } from './decisions.js';
import {
  loadActiveOrdersForRider,
  replaceRiderPendingRouteStops,
} from './routeRepository.js';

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
  riderLocation = null,
  batching = {},
  offerTtlSeconds = DEFAULT_OFFER_TTL_SECONDS,
  round = 1,
  excludedRiderIds = [],
}) {
  try {
    return await prisma.$transaction(async tx => {
      // Global lock order: Order first, then Rider.
      const orderRows = await tx.$queryRaw`
        SELECT o.id, o.status, o."dropLat", o."dropLng", r.lat AS "pickupLat", r.lng AS "pickupLng"
        FROM "Order" o
        JOIN "Restaurant" r ON r.id = o."restaurantId"
        WHERE o.id = ${orderId}::uuid
        FOR NO KEY UPDATE OF o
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

      const [blocked] = await tx.$queryRaw`
        SELECT EXISTS (
          SELECT 1 FROM "Assignment" WHERE "orderId" = ${orderId}::uuid AND "releasedAt" IS NULL
        ) AS assigned, EXISTS (
          SELECT 1 FROM "Offer" WHERE "orderId" = ${orderId}::uuid AND status = 'PENDING'
        ) AS pending
      `;
      if (blocked.assigned) {
        return { created: false, terminal: true, reason: 'ALREADY_ASSIGNED' };
      }
      if (blocked.pending) {
        return { created: false, terminal: true, reason: 'OFFER_PENDING' };
      }

      if (rider.reserved + rider.active >= rider.capacity) {
        return { created: false, retryNextCandidate: true, reason: 'RIDER_FULL' };
      }

      let routePlan = null;
      if (batching?.enabled !== false && rider.active > 0) {
        const existingOrders = await loadActiveOrdersForRider(tx, riderId, { excludeOrderId: orderId });
        if (existingOrders.length > 0) {
          routePlan = planBatchRoute({
            riderCapacity: rider.capacity,
            riderLocation,
            existingOrders,
            candidateOrder: {
              id: order.id,
              status: order.status,
              pickup: { lat: order.pickupLat, lng: order.pickupLng },
              dropoff: { lat: order.dropLat, lng: order.dropLng },
            },
            ...batching,
          });
          if (!routePlan.feasible) {
            return {
              created: false,
              retryNextCandidate: true,
              batchRejected: true,
              reason: routePlan.reason,
            };
          }
        }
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
        batched: Boolean(routePlan?.batched),
        batchDetourSeconds: routePlan?.addedDelaySeconds ?? 0,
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
  batching = {},
  surge = {},
  jobId,
  nowMs,
}) {
  let triedCount = 0;
  let batchRejectedCount = 0;
  let lastStats = null;
  let lastSurge = null;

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
      surge,
      jobId,
      nowMs,
    });

    if (selection.outcome !== 'selected') {
      if (selection.stats) {
        await recordDispatchDecision(prisma, {
          orderId,
          outboxEventId: jobId,
          round,
          retryAttempt,
          radiusMeters,
          stats: selection.stats,
          surge: selection.surge,
          batchRejectedCount,
          outcome: selection.outcome,
          reason: selection.reason ?? null,
        });
      }
      return { ...selection, triedCount };
    }

    lastStats = selection.stats;
    lastSurge = selection.surge;

    for (const candidate of selection.candidates) {
      triedCount += 1;
      const reservation = await reserveRiderAndCreateOffer({
        prisma,
        orderId,
        riderId: candidate.riderId,
        riderLocation: await getRiderLocation(redis, { city, riderId: candidate.riderId }).catch(() => null),
        batching,
        offerTtlSeconds,
        round,
        excludedRiderIds,
      });

      if (reservation.batchRejected) {
        batchRejectedCount += 1;
      }

      if (reservation.created) {
        await recordDispatchDecision(prisma, {
          orderId,
          outboxEventId: jobId,
          round,
          retryAttempt,
          radiusMeters,
          stats: lastStats,
          surge: lastSurge,
          batchRejectedCount,
          selectedRiderId: candidate.riderId,
          selectedDistanceMeters: candidate.distanceMeters,
          batchDetourSeconds: reservation.batched ? reservation.batchDetourSeconds : null,
          outcome: 'offer_created',
          reason: lastSurge?.active ? lastSurge.reason : null,
        });
        return {
          outcome: 'offer_created',
          order_id: orderId,
          offer: reservation.offer,
          batched: reservation.batched,
          batchDetourSeconds: reservation.batchDetourSeconds,
          stats: lastStats,
          surge: lastSurge,
          triedCount,
        };
      }

      if (reservation.terminal) {
        await recordDispatchDecision(prisma, {
          orderId,
          outboxEventId: jobId,
          round,
          retryAttempt,
          radiusMeters,
          stats: lastStats,
          surge: lastSurge,
          batchRejectedCount,
          outcome: 'skipped',
          reason: reservation.reason ?? null,
        });
        return {
          outcome: 'skipped',
          reason: reservation.reason,
          order_id: orderId,
          stats: lastStats,
          surge: lastSurge,
          triedCount,
        };
      }
      // On rider contention (full/missing/batch rejected), release locks and try the next candidate.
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

  const outcome = retry.scheduled ? 'retry_scheduled' : retry.exhausted ? 'exhausted' : 'skipped';
  await recordDispatchDecision(prisma, {
    orderId,
    outboxEventId: jobId,
    round,
    retryAttempt,
    radiusMeters,
    stats: lastStats,
    surge: lastSurge,
    batchRejectedCount,
    outcome,
    reason: 'CANDIDATE_CONTENTION',
  });

  return {
    outcome,
    reason: 'CANDIDATE_CONTENTION',
    retry,
    stats: lastStats,
    surge: lastSurge,
    triedCount,
  };
}

function presentOffers(rows, includeExpiry) {
  return {
    offers: rows.map(row => ({
      offer_id: row.offer_id,
      order_id: row.order_id,
      ...(includeExpiry && { expires_at: row.expiresAt.toISOString() }),
    })),
  };
}

async function readPendingOffers(prisma, ids) {
  return prisma.$queryRaw`
    SELECT "riderId", id AS offer_id, "orderId" AS order_id, "expiresAt"
    FROM "Offer"
    WHERE "riderId" = ANY(${ids}::uuid[])
      AND status = 'PENDING' AND "expiresAt" > clock_timestamp()
    ORDER BY "expiresAt" ASC, id ASC
  `;
}

export async function listActiveOffersForRider(prisma, riderId, includeExpiry = false) {
  return presentOffers(await readPendingOffers(prisma, [riderId]), includeExpiry);
}

// Combine nearby polls into a single fresh read. No results are cached.
// Each caller has already authenticated and is scoped to its own rider ID.
export function createOfferInbox(prisma) {
  let pending = [];
  let timer;
  async function flush() {
    clearTimeout(timer);
    const batch = pending;
    pending = [];
    try {
      const byRider = new Map(batch.map(req => [req.id, []]));
      const rows = await readPendingOffers(prisma, [...byRider.keys()]);
      for (const row of rows) byRider.get(row.riderId).push(row);
      for (const req of batch) req.resolve(presentOffers(byRider.get(req.id), req.expiry));
    } catch (error) {
      for (const req of batch) req.reject(error);
    }
  }
  return (riderId, expiry) => new Promise((resolve, reject) => {
    pending.push({ id: riderId.toLowerCase(), expiry, resolve, reject });
    if (pending.length === 1) timer = setTimeout(flush, 30);
    if (pending.length === 128) void flush();
  });
}

function isActiveAssignmentConflict(err) {
  if (err?.code !== 'P2002') return false;
  const meta = err.meta ?? {};
  if (meta.target === 'one_active_assignment') return true;
  const adapterCause = meta.driverAdapterError?.cause;
  if (adapterCause?.constraint === 'one_active_assignment') return true;
  if (typeof adapterCause?.originalMessage === 'string') {
    return adapterCause.originalMessage.includes('one_active_assignment');
  }
  return false;
}

export async function acceptOffer({ prisma, riderId, offerId, redis = null, city = DEFAULT_CITY, batching = {} }) {
  // Read rider location strictly outside the database transaction.
  const riderLocation = redis
    ? await getRiderLocation(redis, { city, riderId }).catch(() => null)
    : null;

  try {
    return await prisma.$transaction(async tx => {
      const lookup = await tx.offer.findUnique({
        where: { id: offerId },
        select: { id: true, orderId: true, riderId: true },
      });
      if (!lookup) {
        throw AppError.notFound('NOT_FOUND', 'Offer not found');
      }

      // Global lock order: Order -> Rider -> Offer.
      const orderRows = await tx.$queryRaw`
        SELECT o.id, o.status, o."dropLat", o."dropLng", r.lat AS "pickupLat", r.lng AS "pickupLng"
        FROM "Order" o
        JOIN "Restaurant" r ON r.id = o."restaurantId"
        WHERE o.id = ${lookup.orderId}::uuid
        FOR NO KEY UPDATE OF o
      `;
      const order = orderRows[0];
      if (!order) {
        throw AppError.notFound('NOT_FOUND', 'Order not found');
      }

      const riderRows = await tx.$queryRaw`
        SELECT id, reserved, active, capacity
        FROM "Rider"
        WHERE id = ${lookup.riderId}::uuid
        FOR UPDATE
      `;
      const rider = riderRows[0];
      if (!rider) {
        throw AppError.notFound('NOT_FOUND', 'Rider not found');
      }

      // Use PostgreSQL clock_timestamp() after acquiring locks so waits never extend the deadline.
      const offerRows = await tx.$queryRaw`
        SELECT
          id,
          "orderId",
          "riderId",
          status,
          ("expiresAt" > clock_timestamp()) AS "isFresh"
        FROM "Offer"
        WHERE id = ${offerId}::uuid
        FOR UPDATE
      `;
      const offer = offerRows[0];
      if (!offer) {
        throw AppError.notFound('NOT_FOUND', 'Offer not found');
      }

      if (offer.riderId !== riderId) {
        throw AppError.forbidden('FORBIDDEN', 'You do not have permission to accept this offer');
      }

      if (offer.status === 'EXPIRED') {
        throw AppError.conflict('OFFER_EXPIRED', 'This offer has expired.');
      }
      if (offer.status === 'ACCEPTED') {
        throw AppError.conflict('OFFER_ALREADY_ACCEPTED', 'This offer has already been accepted.');
      }
      if (offer.status !== 'PENDING') {
        throw AppError.conflict('OFFER_NOT_PENDING', 'This offer is no longer available.');
      }

      // Equality counts as expired; expiry worker/reconciler performs the single slot release.
      if (!offer.isFresh) {
        throw AppError.conflict('OFFER_EXPIRED', 'This offer has expired.');
      }

      if (order.status !== 'READY') {
        throw AppError.conflict('ORDER_NOT_READY', 'Order is not ready for assignment.');
      }

      const existingAssignment = await tx.assignment.findFirst({
        where: { orderId: order.id, releasedAt: null },
        select: { offerId: true },
      });
      if (existingAssignment) {
        throw AppError.conflict('ALREADY_ASSIGNED', 'Order already has an active assignment.');
      }

      // Recheck two-order route compatibility under lock before committing assignment.
      const existingOrders = rider.active > 0
        ? await loadActiveOrdersForRider(tx, offer.riderId, { excludeOrderId: order.id })
        : [];
      const routePlan = planBatchRoute({
        riderCapacity: rider.capacity,
        riderLocation,
        existingOrders,
        candidateOrder: {
          id: order.id,
          status: order.status,
          pickup: { lat: order.pickupLat, lng: order.pickupLng },
          dropoff: { lat: order.dropLat, lng: order.dropLng },
        },
        ...batching,
      });
      if (!routePlan.feasible) {
        throw AppError.conflict(
          'ROUTE_INCOMPATIBLE',
          'This order is not compatible with the rider current route.',
        );
      }

      const updatedOffers = await tx.$queryRaw`
        UPDATE "Offer"
        SET status = 'ACCEPTED'
        WHERE id = ${offer.id}::uuid AND status = 'PENDING'
        RETURNING id
      `;
      if (updatedOffers.length !== 1) {
        throw AppError.conflict('OFFER_NOT_PENDING', 'This offer is no longer available.');
      }

      const updatedRiders = await tx.$queryRaw`
        UPDATE "Rider"
        SET reserved = reserved - 1,
            active = active + 1
        WHERE id = ${offer.riderId}::uuid AND reserved > 0
        RETURNING id
      `;
      if (updatedRiders.length !== 1) {
        throw new Error('RESERVATION_COUNTER_UNDERFLOW');
      }

      const assignmentRows = await tx.$queryRaw`
        INSERT INTO "Assignment" ("offerId", "orderId", "riderId", "assignedAt")
        VALUES (${offer.id}::uuid, ${order.id}::uuid, ${offer.riderId}::uuid, clock_timestamp())
        RETURNING "assignedAt"
      `;
      const assignedAt = assignmentRows[0].assignedAt;

      const routeMeta = await replaceRiderPendingRouteStops(tx, {
        riderId: offer.riderId,
        stops: routePlan.stops,
      });

      await tx.outboxEvent.create({
        data: {
          orderId: order.id,
          type: 'ORDER_ASSIGNED',
          payload: {
            order_id: order.id,
            offer_id: offer.id,
            rider_id: offer.riderId,
            status: 'READY',
            batched: routePlan.batched,
            route_version: routeMeta.version,
            added_delay_seconds: routePlan.addedDelaySeconds,
            occurred_at: assignedAt.toISOString(),
          },
        },
      });

      // Accepting an offer keeps the order READY until physical pickup.
      return {
        offer_id: offer.id,
        order_id: order.id,
        rider_id: offer.riderId,
        status: 'ACCEPTED',
        order_status: order.status,
        batched: routePlan.batched,
        route_version: routeMeta.version,
        added_delay_seconds: routePlan.addedDelaySeconds,
        assigned_at: assignedAt.toISOString(),
      };
    });
  } catch (err) {
    if (isActiveAssignmentConflict(err)) {
      throw AppError.conflict('ALREADY_ASSIGNED', 'Order already has an active assignment.');
    }
    throw err;
  }
}
