import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { QueueEvents } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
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
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';
import { scheduleDispatchRetryOutbox } from '../../src/modules/dispatch/candidates.js';
import { reserveRiderAndCreateOffer } from '../../src/modules/dispatch/offers.js';
import { relayDueOutboxEvents } from '../../src/modules/dispatch/outbox.js';
import { expireSingleOffer } from '../../src/modules/dispatch/reconciler.js';
import { riderGeoKey, riderSeenKey } from '../../src/modules/riders/keys.js';
import { updateRiderLocation } from '../../src/modules/riders/locationIndex.js';
import { createDispatchWorker } from '../../src/workers/dispatch.js';

function hasPostgresTools() {
  return ['initdb', 'pg_ctl'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379';
const JWT_SECRET = 'pg-expiry-jwt-secret-with-at-least-32-chars';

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
const prefix = `tomato-exp-${randomUUID()}`;

async function deletePrefixedKeys(client, keyPrefix) {
  let cursor = '0';
  do {
    const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `${keyPrefix}:*`, 'COUNT', 100);
    cursor = nextCursor;
    if (keys.length > 0) await client.del(...keys);
  } while (cursor !== '0');
}

async function auditRiderCounters(prisma) {
  return prisma.$queryRaw`
    SELECT r.id, r.reserved, r.active
    FROM "Rider" r
    WHERE r.reserved <> (
      SELECT count(*) FROM "Offer" o
      WHERE o."riderId" = r.id AND o.status = 'PENDING'
    ) OR r.active <> (
      SELECT count(*) FROM "Assignment" a
      WHERE a."riderId" = r.id AND a."releasedAt" IS NULL
    )
  `;
}

describe.skipIf(!available)('offer expiry, reassignment, and round recovery', () => {
  let dir;
  let database;
  let redis;
  let queueClient;
  let eventsClient;
  let workerClient;
  let queue;
  let queueEvents;
  let app;
  let tokenService;
  const citiesToClean = [];

  function newCity() {
    const city = `exp-${randomUUID()}`;
    citiesToClean.push(city);
    return city;
  }

  async function seedRider() {
    const id = randomUUID();
    await database.prisma.user.create({ data: { id, role: ROLES.RIDER } });
    await database.prisma.rider.create({ data: { id, capacity: 1, reserved: 0, active: 0 } });
    const token = await tokenService.issueToken({ userId: id, role: ROLES.RIDER });
    return { id, token };
  }

  async function seedOrder() {
    const customer = await database.prisma.user.create({ data: { role: ROLES.CUSTOMER } });
    await database.prisma.customer.create({ data: { id: customer.id } });
    const restaurant = await database.prisma.user.create({ data: { role: ROLES.RESTAURANT } });
    await database.prisma.restaurant.create({ data: { id: restaurant.id, lat: 28.61, lng: 77.21 } });
    return database.prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        dropLat: 28.62,
        dropLng: 77.22,
        total: 25000,
        status: 'READY',
      },
    });
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-m15-'));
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

    database = createDatabase({ connectionString: directUrl, poolMax: 8 });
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

    tokenService = createTokenService({ secret: JWT_SECRET });
    app = createApp({ prisma: database.prisma, redis, tokenService });
  }, 20000);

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

  test('rejects late accept while worker is paused, expires once, reassigns excluding timed-out rider, and handles stale expiry', async () => {
    const city = newCity();
    const rider1 = await seedRider();
    const rider2 = await seedRider();
    const order = await seedOrder();

    await updateRiderLocation(redis, { city, riderId: rider1.id, lat: 28.6101, lng: 77.21 });
    await updateRiderLocation(redis, { city, riderId: rider2.id, lat: 28.6110, lng: 77.21 });

    // Create offer for rider1.
    const { offer } = await reserveRiderAndCreateOffer({
      prisma: database.prisma,
      orderId: order.id,
      riderId: rider1.id,
      offerTtlSeconds: 30,
      round: 1,
    });

    // Move deadline to past while NO worker is running: API must still reject with 409 OFFER_EXPIRED.
    await database.prisma.$queryRaw`
      UPDATE "Offer" SET "createdAt" = clock_timestamp() - interval '31 seconds', "expiresAt" = clock_timestamp()
      WHERE id = ${offer.id}::uuid
    `;
    const lateRes = await request(app)
      .post(`/api/riders/${rider1.id}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${rider1.token}`)
      .expect(409);
    expect(lateRes.body.error.code).toBe('OFFER_EXPIRED');

    // Duplicate expiry execution releases rider1's slot exactly once and excludes rider1.
    const [exp1, exp2] = await Promise.all([
      expireSingleOffer(database.prisma, offer.id, { redispatch: true }),
      expireSingleOffer(database.prisma, offer.id, { redispatch: true }),
    ]);
    expect([exp1.expired, exp2.expired].sort()).toEqual([false, true]);
    const won = exp1.expired ? exp1 : exp2;
    expect(won.excludedRiderIds).toEqual([rider1.id]);

    const r1After = await database.prisma.rider.findUnique({ where: { id: rider1.id } });
    expect({ reserved: r1After.reserved, active: r1After.active }).toEqual({ reserved: 0, active: 0 });

    // Start worker after simulated restart: redispatch ORDER_READY goes straight to rider2!
    const [redispatchEvent] = await database.prisma.outboxEvent.findMany({
      where: { orderId: order.id, type: DISPATCH_EVENT_TYPES.ORDER_READY, publishedAt: null },
    });
    expect(redispatchEvent).toBeTruthy();

    const worker = createDispatchWorker({
      connection: workerClient,
      prisma: database.prisma,
      redis,
      city,
      prefix,
      concurrency: 2,
    });

    try {
      await relayDueOutboxEvents({ prisma: database.prisma, queue });
      const job = await queue.getJob(redispatchEvent.id);
      const result = await job.waitUntilFinished(queueEvents, 5000);
      expect(result.outcome).toBe('offer_created');
      expect(result.offer.riderId).toBe(rider2.id);

      // Rider2 accepts just before deadline.
      await request(app)
        .post(`/api/riders/${rider2.id}/offers/${result.offer.id}/accept`)
        .set('Authorization', `Bearer ${rider2.token}`)
        .expect(200);

      // Stale expiry job after acceptance exits harmlessly and leaks zero slots.
      const staleExp = await expireSingleOffer(database.prisma, result.offer.id, { redispatch: true });
      expect(staleExp).toMatchObject({ expired: false, reason: 'OFFER_NOT_PENDING', status: 'ACCEPTED' });
    } finally {
      await worker.close();
    }

    expect(await auditRiderCounters(database.prisma)).toEqual([]);
  }, 20000);

  test('resets candidate round cleanly after exhaustion and backoff', async () => {
    const order = await seedOrder();
    const rider1 = await seedRider();

    const reset = await scheduleDispatchRetryOutbox(database.prisma, {
      orderId: order.id,
      round: 1,
      retryAttempt: 5,
      maxRetries: 5,
      maxRounds: 3,
      roundResetBackoffSeconds: 60,
      excludedRiderIds: [rider1.id],
    });
    expect(reset).toMatchObject({
      scheduled: true,
      exhausted: false,
      roundReset: true,
      round: 2,
      nextRetryAttempt: 0,
      backoffSeconds: 60,
    });

    const row = await database.prisma.outboxEvent.findFirst({
      where: { orderId: order.id, type: DISPATCH_EVENT_TYPES.ORDER_READY },
    });
    expect(row.payload).toMatchObject({
      order_id: order.id,
      reason: 'ROUND_RESET',
      round: 2,
      retry_attempt: 0,
      excluded_rider_ids: [],
    });
  }, 20000);
});
