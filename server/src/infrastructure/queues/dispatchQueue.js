import { Queue } from 'bullmq';
import { classifyErrorCode, log } from '../../logger.js';
import { DEFAULT_QUEUE_PREFIX } from './systemQueue.js';

export const DISPATCH_QUEUE = 'dispatch';
export const DISPATCH_EVENT_TYPES = Object.freeze({
  ORDER_READY: 'ORDER_READY',
  OFFER_EXPIRE: 'OFFER_EXPIRE',
});
export const RELAYABLE_DISPATCH_TYPES = Object.freeze(Object.values(DISPATCH_EVENT_TYPES));

export function createDispatchQueue(connection, { prefix = DEFAULT_QUEUE_PREFIX } = {}) {
  const queue = new Queue(DISPATCH_QUEUE, {
    connection,
    prefix,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: { count: 1000, age: 86400 },
      removeOnFail: { count: 2000, age: 86400 * 3 },
    },
  });

  queue.on('error', err => {
    log.error('queue.error', {
      queue: DISPATCH_QUEUE,
      role: 'queue',
      code: classifyErrorCode(err, 'QUEUE_ERROR'),
    });
  });

  return queue;
}

export async function enqueueDispatchJob(queue, event) {
  // Use the outbox UUID as the BullMQ job ID so redeliveries after a crash deduplicate safely.
  const job = await queue.add(
    event.type,
    {
      outbox_event_id: event.id,
      order_id: event.orderId,
      type: event.type,
      payload: event.payload,
    },
    {
      jobId: event.id,
    },
  );
  return { jobId: job.id, queue: DISPATCH_QUEUE };
}
