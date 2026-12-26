import {
  DISPATCH_QUEUE,
  RELAYABLE_DISPATCH_TYPES,
  enqueueDispatchJob,
} from '../../infrastructure/queues/dispatchQueue.js';
import { classifyErrorCode, log } from '../../logger.js';

export async function claimDueOutboxEvents(
  prisma,
  {
    types = RELAYABLE_DISPATCH_TYPES,
    batchSize = 20,
    leaseSeconds = 30,
  } = {},
) {
  // A single statement already holds row locks until the lease update commits.
  return prisma.sql`
    WITH candidates AS (
      SELECT id
      FROM "OutboxEvent"
      WHERE "publishedAt" IS NULL
        AND type = ANY(${types}::text[])
        AND "availableAt" <= clock_timestamp()
        AND ("leaseUntil" IS NULL OR "leaseUntil" <= clock_timestamp())
      ORDER BY "availableAt" ASC, "createdAt" ASC, id ASC
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "OutboxEvent" AS e
    SET "leaseUntil" = clock_timestamp() + make_interval(secs => ${leaseSeconds})
    FROM candidates
    WHERE e.id = candidates.id
    RETURNING
      e.id,
      e."orderId",
      e.type,
      e.payload,
      e."availableAt",
      e."leaseUntil"::text AS "leaseUntilText"
  `;
}

export async function markOutboxEventPublished(prisma, { id, leaseUntilText }) {
  const rows = await prisma.sql`
    UPDATE "OutboxEvent"
    SET "publishedAt" = clock_timestamp(),
        "leaseUntil" = NULL
    WHERE id = ${id}::uuid
      AND "publishedAt" IS NULL
      AND "leaseUntil" = ${leaseUntilText}::timestamptz
    RETURNING id
  `;
  return rows.length > 0;
}

export async function releaseOutboxEventWithBackoff(
  prisma,
  { id, leaseUntilText, backoffSeconds = 5 },
) {
  const rows = await prisma.sql`
    UPDATE "OutboxEvent"
    SET "availableAt" = clock_timestamp() + make_interval(secs => ${backoffSeconds}),
        "leaseUntil" = NULL
    WHERE id = ${id}::uuid
      AND "publishedAt" IS NULL
      AND "leaseUntil" = ${leaseUntilText}::timestamptz
    RETURNING id
  `;
  return rows.length > 0;
}

export async function relayDueOutboxEvents({
  prisma,
  queue,
  types = RELAYABLE_DISPATCH_TYPES,
  batchSize = 20,
  leaseSeconds = 30,
  failureBackoffSeconds = 5,
  publishFn = enqueueDispatchJob,
}) {
  const claimed = await claimDueOutboxEvents(prisma, { types, batchSize, leaseSeconds });
  let published = 0;
  let failed = 0;
  let skipped = 0;

  // Publish strictly outside the database transaction so row locks never span Redis I/O.
  async function publish(event) {
    try {
      await publishFn(queue, event);
      const marked = await markOutboxEventPublished(prisma, {
        id: event.id,
        leaseUntilText: event.leaseUntilText,
      });
      if (marked) published += 1;
      else skipped += 1;
    } catch (err) {
      failed += 1;
      await releaseOutboxEventWithBackoff(prisma, {
        id: event.id,
        leaseUntilText: event.leaseUntilText,
        backoffSeconds: failureBackoffSeconds,
      }).catch(() => {});
      log.warn('dispatch.relay_publish_failed', {
        queue: DISPATCH_QUEUE,
        role: 'relay',
        jobId: event.id,
        code: classifyErrorCode(err, 'QUEUE_ERROR'),
      });
    }
  }

  // A slow publication should not delay all the other orders in a batch.
  // Keep concurrency bounded and preserve individual leases and retries.
  for (let i = 0; i < claimed.length; i += 4) {
    await Promise.all(claimed.slice(i, i + 4).map(publish));
  }

  return {
    claimed: claimed.length,
    published,
    failed,
    skipped,
  };
}

export function startOutboxRelay({
  prisma,
  queue,
  intervalMs = 1000,
  batchSize = 20,
  leaseSeconds = 30,
  baseBackoffSeconds = 2,
  maxBackoffSeconds = 30,
}) {
  let running = false;
  let consecutiveFailures = 0;
  let busyUntil = 0;
  let nextIdleCheck = 0;

  const timer = setInterval(async () => {
    // Check more often during a burst without raising the idle query rate.
    const now = Date.now();
    if (running || (now >= busyUntil && now < nextIdleCheck)) return;
    nextIdleCheck = now + intervalMs;
    running = true;
    try {
      const backoffSeconds = Math.min(
        maxBackoffSeconds,
        baseBackoffSeconds * (2 ** Math.min(consecutiveFailures, 4)),
      );
      const result = await relayDueOutboxEvents({
        prisma,
        queue,
        batchSize,
        leaseSeconds,
        failureBackoffSeconds: backoffSeconds,
      });
      if (result.claimed > 0) busyUntil = Date.now() + 3000;
      if (result.failed > 0 && result.published === 0) {
        consecutiveFailures += 1;
      } else if (result.published > 0) {
        consecutiveFailures = 0;
      }
    } catch (err) {
      consecutiveFailures += 1;
      log.error('dispatch.relay_tick_failed', {
        queue: DISPATCH_QUEUE,
        role: 'relay',
        code: classifyErrorCode(err, 'DATABASE_ERROR'),
      });
    } finally {
      running = false;
    }
  }, Math.min(250, intervalMs));

  timer.unref?.();

  return function stop() {
    clearInterval(timer);
  };
}
