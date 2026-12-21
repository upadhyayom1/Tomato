import { randomUUID } from 'node:crypto';
import { QueueEvents } from 'bullmq';
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import {
  SYSTEM_CHECK_QUEUE,
  createSystemCheckQueue,
  enqueueSystemCheck,
} from '../../src/infrastructure/queues/systemQueue.js';
import {
  checkNoEvictionPolicy,
  closeRedisClient,
  createApiRedisClient,
  createQueueClient,
  createSubscriberRedisClient,
  createWorkerRedisClient,
  ensureRedisConnected,
  pingRedis,
} from '../../src/infrastructure/redis/client.js';
import { createSystemCheckWorker } from '../../src/workers/systemCheck.js';

const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379';
const prefix = `tomato-test-${randomUUID()}`;

async function canReachRedis() {
  const probe = createApiRedisClient(REDIS_URL);
  try {
    await pingRedis(probe, 1000);
    return true;
  } catch {
    return false;
  } finally {
    await closeRedisClient(probe);
  }
}

const redisAvailable = await canReachRedis();

async function deletePrefixedKeys(client, keyPrefix) {
  let cursor = '0';
  do {
    const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `${keyPrefix}:*`, 'COUNT', 100);
    cursor = nextCursor;
    if (keys.length > 0) {
      await client.del(...keys);
    }
  } while (cursor !== '0');
}

describe.skipIf(!redisAvailable)('Redis, BullMQ, and worker lifecycle', () => {
  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    const cleanup = createApiRedisClient(REDIS_URL);
    try {
      await ensureRedisConnected(cleanup);
      await deletePrefixedKeys(cleanup, prefix);
    } finally {
      await closeRedisClient(cleanup);
    }
  });

  test('verifies noeviction policy and isolates command and subscriber connections', async () => {
    const apiClient = createApiRedisClient(REDIS_URL);
    const subscriberClient = createSubscriberRedisClient(REDIS_URL);
    const channel = `${prefix}:channel`;

    try {
      await Promise.all([ensureRedisConnected(apiClient), ensureRedisConnected(subscriberClient)]);
      const policy = await checkNoEvictionPolicy(apiClient);
      expect(policy).toEqual({ verified: true, policy: 'noeviction', safe: true });

      const received = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('pubsub timeout')), 2000);
        subscriberClient.once('message', (chan, payload) => {
          clearTimeout(timer);
          resolve({ chan, payload });
        });
      });

      await subscriberClient.subscribe(channel);
      await apiClient.publish(channel, 'hello');
      await expect(received).resolves.toEqual({ chan: channel, payload: 'hello' });
      expect(await apiClient.ping()).toBe('PONG');
    } finally {
      await Promise.allSettled([closeRedisClient(subscriberClient), closeRedisClient(apiClient)]);
    }
  });

  test('enqueues a test job, completes it across a worker restart, and logs safely', async () => {
    const infoLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    const queueClient = createQueueClient(REDIS_URL);
    const eventsClient = createWorkerRedisClient(REDIS_URL);
    const apiClient = createApiRedisClient(REDIS_URL);
    const workerClient1 = createWorkerRedisClient(REDIS_URL);
    const workerClient2 = createWorkerRedisClient(REDIS_URL);

    let queue;
    let queueEvents;
    let worker1;
    let worker2;

    try {
      await Promise.all([
        ensureRedisConnected(queueClient),
        ensureRedisConnected(eventsClient),
        ensureRedisConnected(apiClient),
        ensureRedisConnected(workerClient1),
      ]);

      queue = createSystemCheckQueue(queueClient, { prefix });
      queueEvents = new QueueEvents(SYSTEM_CHECK_QUEUE, { connection: eventsClient, prefix });
      await queueEvents.waitUntilReady();

      // Enqueue while no worker is active, then start worker1 to process it.
      const first = await enqueueSystemCheck(queue, { probe: 'initial' });
      const firstJob = await queue.getJob(first.jobId);
      worker1 = createSystemCheckWorker({
        connection: workerClient1,
        prefix,
        concurrency: 2,
        database: { ping: async () => true },
        redis: apiClient,
      });

      const firstResult = await firstJob.waitUntilFinished(queueEvents, 5000);
      expect(firstResult).toMatchObject({ status: 'ok', database: 'ok', redis: 'ok' });

      // Stop worker1, enqueue a delayed job while offline, then start worker2.
      await worker1.close();
      worker1 = undefined;
      await closeRedisClient(workerClient1);

      const pending = await enqueueSystemCheck(queue, { probe: 'after-restart', delayMs: 250 });
      const pendingJob = await queue.getJob(pending.jobId);
      expect(await pendingJob.getState()).toBe('delayed');

      await ensureRedisConnected(workerClient2);
      worker2 = createSystemCheckWorker({
        connection: workerClient2,
        prefix,
        concurrency: 2,
        database: { ping: async () => true },
        redis: apiClient,
      });

      const secondResult = await pendingJob.waitUntilFinished(queueEvents, 5000);
      expect(secondResult).toMatchObject({ status: 'ok', database: 'ok', redis: 'ok' });

      const completedLogs = infoLog.mock.calls
        .map(call => JSON.parse(call[0]))
        .filter(entry => entry.event === 'worker.job_completed');
      expect(completedLogs).toHaveLength(2);
      expect(completedLogs[0]).toMatchObject({
        level: 'info',
        queue: SYSTEM_CHECK_QUEUE,
        role: 'worker',
        job_id: first.jobId,
        attempt: 1,
        duration_ms: expect.any(Number),
      });
    } finally {
      await Promise.allSettled([worker1?.close(), worker2?.close(), queueEvents?.close(), queue?.close()]);
      await Promise.allSettled([
        closeRedisClient(workerClient1),
        closeRedisClient(workerClient2),
        closeRedisClient(apiClient),
        closeRedisClient(eventsClient),
        closeRedisClient(queueClient),
      ]);
    }
  });

  test('logs worker job failures safely without leaking dependency errors', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const queueClient = createQueueClient(REDIS_URL);
    const eventsClient = createWorkerRedisClient(REDIS_URL);
    const workerClient = createWorkerRedisClient(REDIS_URL);
    let queue;
    let queueEvents;
    let worker;

    try {
      await Promise.all([
        ensureRedisConnected(queueClient),
        ensureRedisConnected(eventsClient),
        ensureRedisConnected(workerClient),
      ]);

      queue = createSystemCheckQueue(queueClient, { prefix });
      queueEvents = new QueueEvents(SYSTEM_CHECK_QUEUE, { connection: eventsClient, prefix });
      await queueEvents.waitUntilReady();

      const job = await queue.add('ping', { probe: 'failing' }, { attempts: 1 });
      worker = createSystemCheckWorker({
        connection: workerClient,
        prefix,
        concurrency: 1,
        database: {
          ping: async () => {
            throw new Error('secret-database-credentials');
          },
        },
      });

      await expect(job.waitUntilFinished(queueEvents, 5000)).rejects.toThrow();

      // Wait a tick for the worker failed listener to emit its log.
      await new Promise(resolve => setTimeout(resolve, 50));

      const failureLogs = errorLog.mock.calls
        .map(call => JSON.parse(call[0]))
        .filter(entry => entry.event === 'worker.job_failed');
      expect(failureLogs).toHaveLength(1);
      expect(failureLogs[0]).toMatchObject({
        level: 'error',
        event: 'worker.job_failed',
        queue: SYSTEM_CHECK_QUEUE,
        role: 'worker',
        job_id: job.id,
        attempt: 1,
        code: 'DATABASE_UNAVAILABLE',
      });
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain('secret-database-credentials');
    } finally {
      await Promise.allSettled([worker?.close(), queueEvents?.close(), queue?.close()]);
      await Promise.allSettled([
        closeRedisClient(workerClient),
        closeRedisClient(eventsClient),
        closeRedisClient(queueClient),
      ]);
    }
  });
});
