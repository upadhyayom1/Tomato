import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { QueueEvents } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import {
  DISPATCH_EVENT_TYPES,
  DISPATCH_QUEUE,
  createDispatchQueue,
} from '../../src/infrastructure/queues/dispatchQueue.js';
import {
  closeRedisClient,
  createApiRedisClient,
  createQueueClient,
  createWorkerRedisClient,
  ensureRedisConnected,
  pingRedis,
} from '../../src/infrastructure/redis/client.js';
import {
  findEligibleRidersForOrder,
  selectEligibleRiders,
} from '../../src/modules/dispatch/candidates.js';
import { relayDueOutboxEvents } from '../../src/modules/dispatch/outbox.js';
import { riderGeoKey, riderSeenKey } from '../../src/modules/riders/keys.js';
import { updateRiderLocation } from '../../src/modules/riders/locationIndex.js';
import { createDispatchWorker } from '../../src/workers/dispatch.js';

function hasPostgresTools() {
  return ['initdb', 'pg_ctl'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379';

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

const available = hasPostgresTools() && (await canReachRedis());
const prefix = `tomato-sel-${randomUUID()}`;

async function deletePrefixedKeys(client, keyPrefix) {
  let cursor = '0';
  do {
    const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `${keyPrefix}:*`, 'COUNT', 100);
    cursor = nextCursor;
    if (keys.length > 0) await client.del(...keys);
  } while (cursor !== '0');
}

describe.skipIf(!available)('nearest eligible rider selection on PostgreSQL + Redis', () => {
  let dir;
  let database;
  let redis;
  let queueClient;
  let eventsClient;
  let workerClient;
  let queue;
  let queueEvents;
  const citiesToClean = [];

  function newCity() {
    const city = `sel-${randomUUID()}`;
    citiesToClean.push(city);
    return city;
  }

  async function seedRider({ id = randomUUID(), capacity = 1, reserved = 0, active = 0 } = {}) {
    await database.prisma.user.create({ data: { id, role: 'RIDER' } });
    await database.prisma.rider.create({ data: { id, capacity, reserved, active } });
    return id;
  }

  async function seedOrder({ lat = 28.61, lng = 77.21 } = {}) {
    const customer = await database.prisma.user.create({ data: { role: 'CUSTOMER' } });
    await database.prisma.customer.create({ data: { id: customer.id } });
    const restaurant = await database.prisma.user.create({ data: { role: 'RESTAURANT' } });
    await database.prisma.restaurant.create({ data: { id: restaurant.id, lat, lng } });
    const order = await database.prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        dropLat: lat + 0.01,
        dropLng: lng + 0.01,
        total: 25000,
        status: 'READY',
      },
    });
    return { order, restaurant };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-m12-'));
    execFileSync('initdb', ['-D', join(dir, 'data'), '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'], {
      stdio: 'ignore',
    });
    execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-l', join(dir, 'log'), '-o', `-k ${dir} -c listen_addresses=''`, '-w', 'start'], {
      stdio: 'ignore',
    });

    const directUrl = `postgresql://${userInfo().username}@localhost/postgres?host=${dir}`;
    execFileSync('npm', ['run', 'db:migrate'], {
      env: { ...process.env, DIRECT_URL: directUrl },
      stdio: 'ignore',
    });

    database = createDatabase({ connectionString: directUrl, poolMax: 6 });
    redis = createApiRedisClient(REDIS_URL);
    queueClient = createQueueClient(REDIS_URL);
    eventsClient = createWorkerRedisClient(REDIS_URL);
    workerClient = createWorkerRedisClient(REDIS_URL);
    await Promise.all([
      ensureRedisConnected(redis),
      ensureRedisConnected(queueClient),
      ensureRedisConnected(eventsClient),
      ensureRedisConnected(workerClient),
    ]);
    queue = createDispatchQueue(queueClient, { prefix });
    queueEvents = new QueueEvents(DISPATCH_QUEUE, { connection: eventsClient, prefix });
    await queueEvents.waitUntilReady();
  }, 20000);

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    await Promise.allSettled([queueEvents?.close(), queue?.close()]);
    await Promise.allSettled([
      closeRedisClient(workerClient),
      closeRedisClient(eventsClient),
      closeRedisClient(queueClient),
    ]);
    if (redis) {
      for (const city of citiesToClean) {
        await redis.del(riderGeoKey(city), riderSeenKey(city));
      }
      await deletePrefixedKeys(redis, prefix);
      await closeRedisClient(redis);
    }
    await database?.close();
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('skips closer offline, full, and excluded riders, expands pages, and excludes out-of-radius riders', async () => {
    const city = newCity();
    const nowMs = 1_700_000_000_000;

    // Nearest 4 riders are all ineligible (offline, full, excluded, full) so page 3 holds both tied riders.
    const offlineId = await seedRider({ capacity: 2 });
    const fullId = await seedRider({ capacity: 2, reserved: 1, active: 1 });
    const attemptedId = await seedRider({ capacity: 1 });
    const fullId2 = await seedRider({ capacity: 1, reserved: 1 });
    // Page 3 riders at identical distance -> deterministic UUID tie-break selects tieLow before tieHigh.
    const tieHigh = await seedRider({ id: '00000000-0000-4000-8000-0000000000bb', capacity: 2, active: 1 });
    const tieLow = await seedRider({ id: '00000000-0000-4000-8000-0000000000aa', capacity: 2, reserved: 1 });
    // Beyond 5km radius -> must be excluded.
    const farId = await seedRider({ capacity: 2 });

    await updateRiderLocation(redis, { city, riderId: offlineId, lat: 28.6101, lng: 77.21, observedAtMs: nowMs - 60_000 });
    await updateRiderLocation(redis, { city, riderId: fullId, lat: 28.6102, lng: 77.21, observedAtMs: nowMs - 1000 });
    await updateRiderLocation(redis, { city, riderId: attemptedId, lat: 28.6103, lng: 77.21, observedAtMs: nowMs - 1000 });
    await updateRiderLocation(redis, { city, riderId: fullId2, lat: 28.6104, lng: 77.21, observedAtMs: nowMs - 1000 });
    await updateRiderLocation(redis, { city, riderId: tieHigh, lat: 28.6120, lng: 77.21, observedAtMs: nowMs - 1000 });
    await updateRiderLocation(redis, { city, riderId: tieLow, lat: 28.6120, lng: 77.21, observedAtMs: nowMs - 1000 });
    await updateRiderLocation(redis, { city, riderId: farId, lat: 28.7000, lng: 77.21, observedAtMs: nowMs - 1000 });

    const { candidates, stats } = await selectEligibleRiders({
      prisma: database.prisma,
      redis,
      city,
      pickupLat: 28.61,
      pickupLng: 77.21,
      radiusMeters: 5000,
      pageSize: 2,
      maxScanCandidates: 20,
      excludedRiderIds: [attemptedId],
      nowMs,
    });

    expect(candidates.map(c => c.riderId)).toEqual([tieLow, tieHigh]);
    expect(candidates[0].availableSlots).toBe(1);
    expect(stats).toMatchObject({
      rawCount: 6,
      staleCount: 1,
      fullCount: 2,
      excludedCount: 1,
      pagesScanned: 3,
      eligibleCount: 2,
    });
  }, 20000);

  test('schedules bounded retries when empty, stops at maxRetries, and unblocks when a rider pings later', async () => {
    const warnLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const city = newCity();
    const { order, restaurant } = await seedOrder();

    // No riders online yet -> retry scheduled with backoff.
    const first = await findEligibleRidersForOrder({
      prisma: database.prisma,
      redis,
      city,
      orderId: order.id,
      restaurantId: restaurant.id,
      retryBackoffSeconds: [1, 2],
      maxRetries: 2,
    });
    expect(first.outcome).toBe('retry_scheduled');
    expect(first.retry).toMatchObject({ scheduled: true, backoffSeconds: 1, nextRetryAttempt: 1 });

    // Rider pings later -> next retry immediately finds and selects the rider through the worker!
    const riderId = await seedRider({ capacity: 1 });
    await updateRiderLocation(redis, { city, riderId, lat: 28.6105, lng: 77.21 });

    // Make the scheduled retry event due immediately and relay through real BullMQ worker.
    const [retryEvent] = await database.prisma.outboxEvent.findMany({
      where: { orderId: order.id, type: DISPATCH_EVENT_TYPES.ORDER_READY },
    });
    await database.prisma.outboxEvent.update({
      where: { id: retryEvent.id },
      data: { availableAt: new Date(Date.now() - 1000) },
    });

    const worker = createDispatchWorker({
      connection: workerClient,
      prisma: database.prisma,
      redis,
      city,
      prefix,
      concurrency: 1,
    });
    try {
      await relayDueOutboxEvents({ prisma: database.prisma, queue });
      const job = await queue.getJob(retryEvent.id);
      const result = await job.waitUntilFinished(queueEvents, 5000);
      expect(result.outcome).toBe('offer_created');
      expect(result.offer.riderId).toBe(riderId);
    } finally {
      await worker.close();
    }

    // Exhaustion stops auto-scheduling further outbox rows and logs safely.
    const exhausted = await findEligibleRidersForOrder({
      prisma: database.prisma,
      redis,
      city: newCity(),
      orderId: order.id,
      restaurantId: restaurant.id,
      retryAttempt: 2,
      maxRetries: 2,
      jobId: 'job-exhausted-1',
    });
    expect(exhausted.outcome).toBe('exhausted');
    expect(warnLog).toHaveBeenCalled();
  }, 20000);
});
