import { Worker } from 'bullmq';
import {
  DISPATCH_EVENT_TYPES,
  DISPATCH_QUEUE,
} from '../infrastructure/queues/dispatchQueue.js';
import { DEFAULT_QUEUE_PREFIX } from '../infrastructure/queues/systemQueue.js';
import { classifyErrorCode, log } from '../logger.js';
import { dispatchOrderWithOffers } from '../modules/dispatch/offers.js';
import { expireSingleOffer } from '../modules/dispatch/reconciler.js';

function getJobDurationMs(job) {
  if (typeof job?.finishedOn === 'number' && typeof job?.processedOn === 'number') {
    return Math.max(0, job.finishedOn - job.processedOn);
  }
  return undefined;
}

async function inspectOrderDispatchEligibility(prisma, orderId) {
  const rows = await prisma.$queryRaw`
    SELECT
      o.id,
      o.status,
      o."restaurantId",
      EXISTS (
        SELECT 1 FROM "Assignment" a
        WHERE a."orderId" = o.id AND a."releasedAt" IS NULL
      ) AS "hasActiveAssignment",
      EXISTS (
        SELECT 1 FROM "Offer" f
        WHERE f."orderId" = o.id
          AND f.status = 'PENDING'
          AND f."expiresAt" > clock_timestamp()
      ) AS "hasLiveOffer"
    FROM "Order" o
    WHERE o.id = ${orderId}::uuid
  `;
  return rows[0] ?? null;
}

async function defaultOnOrderReady({ order }) {
  return { outcome: 'eligible', order_id: order.id };
}

export function createDispatchWorker({
  connection,
  prisma,
  redis,
  city,
  searchRadiusMeters,
  pageSize,
  maxScanCandidates,
  offerTtlSeconds,
  maxRetries,
  retryBackoffSeconds,
  surgeEnabled = false,
  surge = {},
  concurrency = 5,
  prefix = DEFAULT_QUEUE_PREFIX,
  onOrderReady,
  onOfferExpire = (offerId, opts) => expireSingleOffer(prisma, offerId, opts),
}) {
  let lastWorkerErrorCode = null;

  const orderReadyHandler = onOrderReady ?? (redis
    ? async ({ prisma: db, job, order }) => {
      const payload = job.data?.payload ?? {};
      return dispatchOrderWithOffers({
        prisma: db,
        redis,
        city,
        orderId: order.id,
        restaurantId: order.restaurantId,
        excludedRiderIds: Array.isArray(payload.excluded_rider_ids)
          ? payload.excluded_rider_ids
          : [],
        round: Number.isInteger(payload.round) ? payload.round : 1,
        retryAttempt: Number.isInteger(payload.retry_attempt) ? payload.retry_attempt : 0,
        radiusMeters: searchRadiusMeters,
        pageSize,
        maxScanCandidates,
        offerTtlSeconds,
        maxRetries,
        retryBackoffSeconds,
        surge: { enabled: surgeEnabled, ...surge },
        jobId: job.id,
      });
    }
    : defaultOnOrderReady);

  const worker = new Worker(
    DISPATCH_QUEUE,
    async job => {
      const startedAt = Date.now();
      const eventType = job.data?.type || job.name;
      let result;

      if (eventType === DISPATCH_EVENT_TYPES.ORDER_READY) {
        const orderId = job.data?.order_id;
        if (!orderId) {
          result = { outcome: 'skipped', reason: 'MISSING_ORDER_ID' };
        } else {
          // Always recheck current database state before acting on a queued dispatch job.
          const order = await inspectOrderDispatchEligibility(prisma, orderId);
          if (!order) {
            result = { outcome: 'skipped', reason: 'ORDER_NOT_FOUND' };
          } else if (order.status !== 'READY') {
            result = { outcome: 'skipped', reason: 'ORDER_NOT_READY', status: order.status };
          } else if (order.hasActiveAssignment) {
            result = { outcome: 'skipped', reason: 'ALREADY_ASSIGNED' };
          } else if (order.hasLiveOffer) {
            result = { outcome: 'skipped', reason: 'OFFER_PENDING' };
          } else {
            result = await orderReadyHandler({ prisma, job, order });
          }
        }
      } else if (eventType === DISPATCH_EVENT_TYPES.OFFER_EXPIRE) {
        const payload = job.data?.payload ?? {};
        const offerId = payload.offer_id;
        result = offerId
          ? await onOfferExpire(offerId, {
            redispatch: true,
            round: Number.isInteger(payload.round) ? payload.round : undefined,
            excludedRiderIds: Array.isArray(payload.excluded_rider_ids)
              ? payload.excluded_rider_ids
              : undefined,
          })
          : { outcome: 'skipped', reason: 'MISSING_OFFER_ID' };
      } else {
        result = { outcome: 'skipped', reason: 'UNSUPPORTED_EVENT_TYPE' };
      }

      log.info('worker.job_completed', {
        queue: DISPATCH_QUEUE,
        role: 'worker',
        jobId: job.id,
        attempt: job.attemptsMade + 1,
        durationMs: Math.max(0, Date.now() - startedAt),
      });

      return result;
    },
    {
      connection,
      prefix,
      concurrency,
    },
  );

  worker.on('ready', () => {
    lastWorkerErrorCode = null;
    log.info('worker.ready', {
      queue: DISPATCH_QUEUE,
      role: 'worker',
      concurrency,
    });
  });

  worker.on('failed', (job, err) => {
    log.workerError('worker.job_failed', {
      queue: DISPATCH_QUEUE,
      role: 'worker',
      jobId: job?.id,
      attempt: job?.attemptsMade,
      durationMs: getJobDurationMs(job),
      code: classifyErrorCode(err, 'JOB_FAILED'),
    });
  });

  worker.on('stalled', jobId => {
    log.warn('worker.job_stalled', {
      queue: DISPATCH_QUEUE,
      role: 'worker',
      jobId,
      code: 'JOB_STALLED',
    });
  });

  worker.on('error', err => {
    const code = classifyErrorCode(err, 'WORKER_ERROR');
    if (code === lastWorkerErrorCode) return;
    lastWorkerErrorCode = code;
    log.workerError('worker.error', {
      queue: DISPATCH_QUEUE,
      role: 'worker',
      code,
    });
  });

  return worker;
}
