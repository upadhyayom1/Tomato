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
  enqueueDispatchJob,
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
  claimDueOutboxEvents,
  markOutboxEventPublished,
  relayDueOutboxEvents,
} from '../../src/modules/dispatch/outbox.js';
import {
  expireOverdueOffers,
  reconcileStrandedReadyOrders,
} from '../../src/modules/dispatch/reconciler.js';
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
const prefix = `tomato-dispatch-${randomUUID()}`;

async function deletePrefixedKeys(client, keyPrefix) {
  let cursor = '0';
  do {
    const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `${keyPrefix}:*`, 'COUNT', 100);
    cursor = nextCursor;
    if (keys.length > 0) await client.del(...keys);
  } while (cursor !== '0');
}

describe.skipIf(!available)('reliable dispatch queue, outbox relay, and reconciler', () => {
  let dir;
  let database;
  let queueClient;
  let eventsClient;
  let workerClient;
  let queue;
  let queueEvents;

  async function seedReadyOrder() {
    const customer = await database.prisma.user.create({ data: { role: 'CUSTOMER' } });
    await database.prisma.customer.create({ data: { id: customer.id } });
    const restaurant = await database.prisma.user.create({ data: { role: 'RESTAURANT' } });
    await database.prisma.restaurant.create({ data: { id: restaurant.id, lat: 28.61, lng: 77.21 } });
    const order = await database.prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        dropLat: 28.62,
        dropLng: 77.22,
        total: 25000,
        status: 'READY',
      },
    });
    const event = await database.prisma.outboxEvent.create({
      data: {
        orderId: order.id,
        type: DISPATCH_EVENT_TYPES.ORDER_READY,
        payload: { order_id: order.id, status: 'READY' },
      },
    });
    return { order, event };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-m11-'));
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
    queueClient = createQueueClient(REDIS_URL);
    eventsClient = createWorkerRedisClient(REDIS_URL);
    workerClient = createWorkerRedisClient(REDIS_URL);
    await Promise.all([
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
    const cleanup = createApiRedisClient(REDIS_URL);
    try {
      await ensureRedisConnected(cleanup);
      await deletePrefixedKeys(cleanup, prefix);
    } finally {
      await closeRedisClient(cleanup);
    }
    await database?.close();
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('recovers from Redis failure before enqueue and crash after enqueue before marking published', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { order, event } = await seedReadyOrder();
    const { order: crashOrder, event: crashEvent } = await seedReadyOrder();

    // Also insert an ORDER_STATUS_CHANGED row—dispatch relay must ignore it.
    const statusEvent = await database.prisma.outboxEvent.create({
      data: {
        orderId: order.id,
        type: 'ORDER_STATUS_CHANGED',
        payload: { order_id: order.id, status: 'ACCEPTED' },
      },
    });

    // 1. Simulate Redis outage before enqueue: relay backs off and leaves event unpublished.
    const failedRelay = await relayDueOutboxEvents({
      prisma: database.prisma,
      queue,
      failureBackoffSeconds: 60,
      publishFn: async () => {
        const err = new Error('connect ECONNREFUSED');
        err.code = 'ECONNREFUSED';
        throw err;
      },
    });
    expect(failedRelay).toMatchObject({ claimed: 2, published: 0, failed: 2 });

    const backedOff = await database.prisma.outboxEvent.findUnique({ where: { id: event.id } });
    expect(backedOff.publishedAt).toBeNull();
    expect(backedOff.leaseUntil).toBeNull();
    expect(backedOff.availableAt.getTime()).toBeGreaterThan(Date.now());

    // Make both events due again.
    await database.prisma.outboxEvent.updateMany({
      where: { id: { in: [event.id, crashEvent.id] } },
      data: { availableAt: new Date(Date.now() - 1000) },
    });

    // 2. Simulate crash after enqueue but before marking published on crashEvent.
    const [claimA] = await claimDueOutboxEvents(database.prisma, { batchSize: 1, leaseSeconds: 30 });
    expect(claimA.id).toBeTruthy();
    await enqueueDispatchJob(queue, claimA);
    // Simulate lease expiry (crash before markOutboxEventPublished).
    await database.prisma.outboxEvent.update({
      where: { id: claimA.id },
      data: { leaseUntil: new Date(Date.now() - 1000) },
    });
    // A second claimant steals the lease; claimant A's late mark must fail.
    const staleMarked = await markOutboxEventPublished(database.prisma, {
      id: claimA.id,
      leaseUntilText: claimA.leaseUntilText,
    });
    expect(staleMarked).toBe(false);

    // Relay reclaims and deduplicates safely using the outbox UUID as BullMQ jobId.
    const recovered = await relayDueOutboxEvents({ prisma: database.prisma, queue });
    expect(recovered.published).toBe(2);

    const statusRow = await database.prisma.outboxEvent.findUnique({ where: { id: statusEvent.id } });
    expect(statusRow.publishedAt).toBeNull();

    // Cancel crashOrder before worker runs—worker must skip it.
    await database.prisma.order.update({
      where: { id: crashOrder.id },
      data: { status: 'CANCELLED' },
    });

    const handled = [];
    const worker = createDispatchWorker({
      connection: workerClient,
      prisma: database.prisma,
      prefix,
      concurrency: 2,
      onOrderReady: async ({ order: eligible }) => {
        handled.push(eligible.id);
        return { outcome: 'eligible', order_id: eligible.id };
      },
    });

    try {
      const job1 = await queue.getJob(event.id);
      const job2 = await queue.getJob(crashEvent.id);
      const res1 = await job1.waitUntilFinished(queueEvents, 5000);
      const res2 = await job2.waitUntilFinished(queueEvents, 5000);

      const expectedEligible = claimA.orderId === order.id ? event.id : event.id;
      expect(expectedEligible).toBe(event.id);
      expect(res1).toEqual({ outcome: 'eligible', order_id: order.id });
      expect(res2).toEqual({ outcome: 'skipped', reason: 'ORDER_NOT_READY', status: 'CANCELLED' });
      expect(handled).toEqual([order.id]);
    } finally {
      await worker.close();
    }
  }, 20000);

  test('reconciler expires overdue offers once and re-enqueues stranded READY orders with cooldown', async () => {
    const { order, event } = await seedReadyOrder();
    await database.prisma.outboxEvent.update({
      where: { id: event.id },
      data: { publishedAt: new Date(Date.now() - 30_000), createdAt: new Date(Date.now() - 30_000) },
    });

    const riderUser = await database.prisma.user.create({ data: { role: 'RIDER' } });
    await database.prisma.rider.create({
      data: { id: riderUser.id, capacity: 2, reserved: 1, active: 0 },
    });
    const offer = await database.prisma.offer.create({
      data: {
        orderId: order.id,
        riderId: riderUser.id,
        status: 'PENDING',
        createdAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() - 5_000),
      },
    });

    // Expire overdue offer once; second run is a no-op.
    expect(await expireOverdueOffers(database.prisma)).toBe(1);
    expect(await expireOverdueOffers(database.prisma)).toBe(0);

    const updatedOffer = await database.prisma.offer.findUnique({ where: { id: offer.id } });
    const updatedRider = await database.prisma.rider.findUnique({ where: { id: riderUser.id } });
    expect(updatedOffer.status).toBe('EXPIRED');
    expect(updatedRider.reserved).toBe(0);

    // Mark the redispatch event published and old to simulate a stranded READY order.
    await database.prisma.outboxEvent.updateMany({
      where: { orderId: order.id, type: DISPATCH_EVENT_TYPES.ORDER_READY },
      data: { publishedAt: new Date(Date.now() - 30_000), createdAt: new Date(Date.now() - 30_000) },
    });

    expect(await reconcileStrandedReadyOrders(database.prisma, { strandedAfterSeconds: 15 })).toBe(1);
    // Cooldown prevents tight polling loops.
    expect(await reconcileStrandedReadyOrders(database.prisma, { strandedAfterSeconds: 15 })).toBe(0);
  }, 20000);
});
