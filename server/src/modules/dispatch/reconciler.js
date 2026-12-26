import { DISPATCH_EVENT_TYPES, DISPATCH_QUEUE } from '../../infrastructure/queues/dispatchQueue.js';
import { classifyErrorCode, log } from '../../logger.js';

export async function expireSingleOffer(
  prisma,
  offerId,
  { redispatch = true, round, excludedRiderIds } = {},
) {
  // Most expiry jobs are for already accepted offers. Terminal states
  // never return to PENDING. Still recheck pending offers under all locks.
  const candidate = await prisma.offer.findUnique({
    where: { id: offerId },
    select: { orderId: true, riderId: true, status: true },
  });
  if (!candidate) return { expired: false, reason: 'OFFER_NOT_FOUND' };
  if (candidate.status !== 'PENDING') {
    return { expired: false, reason: 'OFFER_NOT_PENDING', status: candidate.status };
  }

  return prisma.$transaction(async tx => {
    // Global lock order: Order -> Rider -> Offer.
    const orderRows = await tx.$queryRaw`
      SELECT id, status
      FROM "Order"
      WHERE id = ${candidate.orderId}::uuid
      FOR NO KEY UPDATE
    `;
    const riderRows = await tx.$queryRaw`
      SELECT id, reserved, active
      FROM "Rider"
      WHERE id = ${candidate.riderId}::uuid
      FOR UPDATE
    `;
    const offerRows = await tx.$queryRaw`
      SELECT
        id,
        "orderId",
        "riderId",
        status,
        ("expiresAt" <= clock_timestamp()) AS "isExpired"
      FROM "Offer"
      WHERE id = ${offerId}::uuid
      FOR UPDATE
    `;

    const order = orderRows[0];
    const rider = riderRows[0];
    const offer = offerRows[0];
    if (!order || !rider || !offer) {
      return { expired: false, reason: 'OFFER_NOT_FOUND' };
    }
    if (offer.status !== 'PENDING') {
      return { expired: false, reason: 'OFFER_NOT_PENDING', status: offer.status };
    }
    if (!offer.isExpired) {
      return { expired: false, reason: 'OFFER_NOT_EXPIRED' };
    }

    await tx.offer.update({
      where: { id: offer.id },
      data: { status: 'EXPIRED' },
    });

    const updatedRiders = await tx.$queryRaw`
      UPDATE "Rider"
      SET reserved = reserved - 1
      WHERE id = ${offer.riderId}::uuid AND reserved > 0
      RETURNING id
    `;
    if (updatedRiders.length !== 1) {
      throw new Error('RESERVATION_COUNTER_UNDERFLOW');
    }

    const activeAssignment = await tx.assignment.findFirst({
      where: { orderId: order.id, releasedAt: null },
      select: { offerId: true },
    });

    let redispatched = false;
    let nextExcludedRiderIds = [];
    let propagatedRound = Number.isInteger(round) ? round : 1;

    if (redispatch && order.status === 'READY' && !activeAssignment) {
      // Recover round & excluded riders from the durable OFFER_EXPIRE outbox row if omitted.
      let storedExcluded = [];
      if (excludedRiderIds === undefined || round === undefined) {
        const expireRows = await tx.$queryRaw`
          SELECT payload
          FROM "OutboxEvent"
          WHERE "orderId" = ${order.id}::uuid
            AND type = ${DISPATCH_EVENT_TYPES.OFFER_EXPIRE}
            AND payload->>'offer_id' = ${offer.id}
          ORDER BY "createdAt" DESC
          LIMIT 1
        `;
        const storedPayload = expireRows[0]?.payload;
        if (storedPayload) {
          if (round === undefined && Number.isInteger(storedPayload.round)) {
            propagatedRound = storedPayload.round;
          }
          if (Array.isArray(storedPayload.excluded_rider_ids)) {
            storedExcluded = storedPayload.excluded_rider_ids;
          }
        }
      }

      nextExcludedRiderIds = [
        ...new Set([
          ...(Array.isArray(excludedRiderIds) ? excludedRiderIds : []),
          ...storedExcluded,
          offer.riderId,
        ]),
      ];

      await tx.outboxEvent.create({
        data: {
          orderId: order.id,
          type: DISPATCH_EVENT_TYPES.ORDER_READY,
          payload: {
            order_id: order.id,
            reason: 'OFFER_EXPIRED',
            expired_offer_id: offer.id,
            round: propagatedRound,
            retry_attempt: 0,
            excluded_rider_ids: nextExcludedRiderIds,
          },
        },
      });
      redispatched = true;
    }

    return {
      expired: true,
      orderId: order.id,
      riderId: offer.riderId,
      round: propagatedRound,
      excludedRiderIds: nextExcludedRiderIds,
      redispatched,
    };
  });
}

export async function expireOverdueOffers(prisma, { batchSize = 50 } = {}) {
  const overdue = await prisma.$queryRaw`
    SELECT id
    FROM "Offer"
    WHERE status = 'PENDING' AND "expiresAt" <= clock_timestamp()
    ORDER BY "expiresAt" ASC, id ASC
    LIMIT ${batchSize}
  `;

  let expiredCount = 0;
  for (const row of overdue) {
    const result = await expireSingleOffer(prisma, row.id, { redispatch: true });
    if (result.expired) expiredCount += 1;
  }
  return expiredCount;
}

export async function reconcileStrandedReadyOrders(
  prisma,
  { batchSize = 50, strandedAfterSeconds = 15 } = {},
) {
  const stranded = await prisma.$queryRaw`
    SELECT o.id
    FROM "Order" o
    WHERE o.status = 'READY'
      AND NOT EXISTS (
        SELECT 1 FROM "Assignment" a
        WHERE a."orderId" = o.id AND a."releasedAt" IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM "Offer" f
        WHERE f."orderId" = o.id AND f.status = 'PENDING' AND f."expiresAt" > clock_timestamp()
      )
      AND NOT EXISTS (
        SELECT 1 FROM "OutboxEvent" e
        WHERE e."orderId" = o.id
          AND e.type = 'ORDER_READY'
          AND e."publishedAt" IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM "OutboxEvent" e
        WHERE e."orderId" = o.id
          AND e.type = 'ORDER_READY'
          AND e."createdAt" > clock_timestamp() - make_interval(secs => ${strandedAfterSeconds})
      )
    ORDER BY o."createdAt" ASC, o.id ASC
    LIMIT ${batchSize}
  `;

  let reenqueuedCount = 0;

  for (const row of stranded) {
    const enqueued = await prisma.$transaction(async tx => {
      const locked = await tx.$queryRaw`
        SELECT id, status
        FROM "Order"
        WHERE id = ${row.id}::uuid
        FOR UPDATE
      `;
      const order = locked[0];
      if (!order || order.status !== 'READY') return false;

      const stillEligible = await tx.$queryRaw`
        SELECT 1 AS ok
        WHERE NOT EXISTS (
          SELECT 1 FROM "Assignment" a
          WHERE a."orderId" = ${row.id}::uuid AND a."releasedAt" IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM "Offer" f
          WHERE f."orderId" = ${row.id}::uuid
            AND f.status = 'PENDING'
            AND f."expiresAt" > clock_timestamp()
        )
        AND NOT EXISTS (
          SELECT 1 FROM "OutboxEvent" e
          WHERE e."orderId" = ${row.id}::uuid
            AND e.type = 'ORDER_READY'
            AND (
              e."publishedAt" IS NULL
              OR e."createdAt" > clock_timestamp() - make_interval(secs => ${strandedAfterSeconds})
            )
        )
      `;
      if (stillEligible.length === 0) return false;

      await tx.outboxEvent.create({
        data: {
          orderId: row.id,
          type: DISPATCH_EVENT_TYPES.ORDER_READY,
          payload: {
            order_id: row.id,
            reason: 'RECONCILED_STRANDED',
          },
        },
      });
      return true;
    });

    if (enqueued) reenqueuedCount += 1;
  }

  return reenqueuedCount;
}

export async function runDispatchReconciliation({
  prisma,
  batchSize = 50,
  strandedAfterSeconds = 15,
}) {
  const expiredOffers = await expireOverdueOffers(prisma, { batchSize });
  const reenqueuedOrders = await reconcileStrandedReadyOrders(prisma, {
    batchSize,
    strandedAfterSeconds,
  });
  return { expiredOffers, reenqueuedOrders };
}

export function startDispatchReconciler({
  prisma,
  intervalMs = 10_000,
  batchSize = 50,
  strandedAfterSeconds = 15,
}) {
  let running = false;

  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await runDispatchReconciliation({ prisma, batchSize, strandedAfterSeconds });
    } catch (err) {
      log.error('dispatch.reconcile_failed', {
        queue: DISPATCH_QUEUE,
        role: 'reconciler',
        code: classifyErrorCode(err, 'DATABASE_ERROR'),
      });
    } finally {
      running = false;
    }
  }, intervalMs);

  timer.unref?.();

  return function stop() {
    clearInterval(timer);
  };
}
