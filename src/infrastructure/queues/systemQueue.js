import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { classifyErrorCode, log } from '../../logger.js';

export const SYSTEM_CHECK_QUEUE = 'system-check';
export const DEFAULT_QUEUE_PREFIX = 'tomato';

export function createSystemCheckQueue(connection, { prefix = DEFAULT_QUEUE_PREFIX } = {}) {
  const queue = new Queue(SYSTEM_CHECK_QUEUE, {
    connection,
    prefix,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: { count: 100, age: 3600 },
      removeOnFail: { count: 500, age: 86400 },
    },
  });

  queue.on('error', err => {
    log.error('queue.error', {
      queue: SYSTEM_CHECK_QUEUE,
      role: 'queue',
      code: classifyErrorCode(err, 'QUEUE_ERROR'),
    });
  });

  return queue;
}

export async function enqueueSystemCheck(queue, { jobId = randomUUID(), probe = 'manual', delayMs = 0 } = {}) {
  const job = await queue.add(
    'ping',
    { probe, enqueuedAt: new Date().toISOString() },
    { jobId, delay: delayMs },
  );
  return { jobId: job.id, queue: SYSTEM_CHECK_QUEUE, delayMs };
}
