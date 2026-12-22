import { execFileSync, spawn, spawnSync } from 'node:child_process';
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
  enqueueDispatchJob,
} from '../../src/infrastructure/queues/dispatchQueue.js';
import {
  closeRedisClient,
  ensureRedisConnected,
} from '../../src/infrastructure/redis/client.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';
import { reserveRiderAndCreateOffer } from '../../src/modules/dispatch/offers.js';
import { expireSingleOffer } from '../../src/modules/dispatch/reconciler.js';
import { updateRiderLocation } from '../../src/modules/riders/locationIndex.js';
import { createDispatchWorker } from '../../src/workers/dispatch.js';

function hasBinary(cmd) {
  return spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0;
}

const available = hasBinary('initdb') && hasBinary('pg_ctl') && hasBinary('redis-server');
const JWT_SECRET = 'pg-race-suite-jwt-secret-32-plus-characters';

async function waitForFile(filePath, timeoutMs = 4000) {
  const { existsSync } = await import('node:fs');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

async function assertDispatchInvariants(prisma, context) {
  const [counterMismatches, overCapacity, dupPending, dupActive, bothPendingAndActive] = await Promise.all([
    prisma.$queryRaw`
      SELECT r.id, r.reserved, r.active
      FROM "Rider" r
      WHERE r.reserved <> (
        SELECT count(*) FROM "Offer" o WHERE o."riderId" = r.id AND o.status = 'PENDING'
      ) OR r.active <> (
        SELECT count(*) FROM "Assignment" a WHERE a."riderId" = r.id AND a."releasedAt" IS NULL
      )
    `,
    prisma.$queryRaw`
      SELECT id, capacity, reserved, active
      FROM "Rider"
      WHERE capacity <= 0 OR reserved < 0 OR active < 0 OR reserved + active > capacity
    `,
    prisma.$queryRaw`
      SELECT "orderId", count(*)::int AS cnt
      FROM "Offer"
      WHERE status = 'PENDING'
      GROUP BY "orderId"
      HAVING count(*) > 1
    `,
    prisma.$queryRaw`
      SELECT "orderId", count(*)::int AS cnt
      FROM "Assignment"
      WHERE "releasedAt" IS NULL
      GROUP BY "orderId"
      HAVING count(*) > 1
    `,
    prisma.$queryRaw`
      SELECT o.id
      FROM "Order" o
      WHERE EXISTS (SELECT 1 FROM "Offer" f WHERE f."orderId" = o.id AND f.status = 'PENDING')
        AND EXISTS (SELECT 1 FROM "Assignment" a WHERE a."orderId" = o.id AND a."releasedAt" IS NULL)
    `,
  ]);

  const diag = JSON.stringify(context);
  expect(counterMismatches, `counterMismatches ${diag}`).toEqual([]);
  expect(overCapacity, `overCapacity ${diag}`).toEqual([]);
  expect(dupPending, `dupPending ${diag}`).toEqual([]);
  expect(dupActive, `dupActive ${diag}`).toEqual([]);
  expect(bothPendingAndActive, `bothPendingAndActive ${diag}`).toEqual([]);
}

describe.skipIf(!available)('G1 isolated dispatch race suite', () => {
  const suiteSeed = process.env.RACE_SEED || randomUUID();
  let dir;
  let redisProc;
  let dbs = [];
  let redisClients = [];
  let workers = [];
  let queue;
  let queueEvents;
  let apiRedis;
  let app;
  let tokenService;
  let adminToken;
  const prefix = `race-${suiteSeed.slice(0, 8)}`;
  const city = `race-${suiteSeed.slice(0, 8)}`;

  async function seedRider(db, capacity = 1) {
    const id = randomUUID();
    await db.prisma.user.create({ data: { id, role: ROLES.RIDER } });
    await db.prisma.rider.create({ data: { id, capacity, reserved: 0, active: 0 } });
    const token = await tokenService.issueToken({ userId: id, role: ROLES.RIDER });
    return { id, token };
  }

  async function seedReadyOrder(db) {
    const customer = await db.prisma.user.create({ data: { role: ROLES.CUSTOMER } });
    await db.prisma.customer.create({ data: { id: customer.id } });
    const restaurant = await db.prisma.user.create({ data: { role: ROLES.RESTAURANT } });
    await db.prisma.restaurant.create({ data: { id: restaurant.id, lat: 28.61, lng: 77.21 } });
    const order = await db.prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        dropLat: 28.62,
        dropLng: 77.22,
        total: 25000,
        status: 'READY',
      },
    });
    return { order, restaurant };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-g1-'));
    execFileSync('initdb', ['-D', join(dir, 'pg'), '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'], {
      stdio: 'ignore',
    });
    execFileSync('pg_ctl', ['-D', join(dir, 'pg'), '-l', join(dir, 'pg.log'), '-o', `-k ${dir} -c listen_addresses=''`, '-w', 'start'], {
      stdio: 'ignore',
    });

    const redisSocket = join(dir, 'redis.sock');
    redisProc = spawn('redis-server', [
      '--port', '0',
      '--unixsocket', redisSocket,
      '--unixsocketperm', '700',
      '--save', '',
      '--appendonly', 'no',
      '--dir', dir,
      '--maxmemory-policy', 'noeviction',
    ], { stdio: 'ignore' });
    await waitForFile(redisSocket);

    const directUrl = `postgresql://${userInfo().username}@localhost/postgres?host=${dir}`;
    execFileSync('npm', ['run', 'db:migrate'], {
      env: { ...process.env, DIRECT_URL: directUrl },
      stdio: 'ignore',
    });

    // Three independent database pools simulating separate API/worker connections.
    dbs = [
      createDatabase({ connectionString: directUrl, poolMax: 4 }),
      createDatabase({ connectionString: directUrl, poolMax: 4 }),
      createDatabase({ connectionString: directUrl, poolMax: 4 }),
    ];

    const Redis = (await import('ioredis')).default;
    const makeSocketClient = opts => new Redis({ path: redisSocket, lazyConnect: true, ...opts });
    apiRedis = makeSocketClient({ maxRetriesPerRequest: 2, enableOfflineQueue: false });
    const queueClient = makeSocketClient({ maxRetriesPerRequest: 2, enableOfflineQueue: false });
    const eventsClient = makeSocketClient({ maxRetriesPerRequest: null, enableOfflineQueue: true });
    const workerClients = [
      makeSocketClient({ maxRetriesPerRequest: null, enableOfflineQueue: true }),
      makeSocketClient({ maxRetriesPerRequest: null, enableOfflineQueue: true }),
      makeSocketClient({ maxRetriesPerRequest: null, enableOfflineQueue: true }),
    ];
    redisClients = [apiRedis, queueClient, eventsClient, ...workerClients];
    await Promise.all(redisClients.map(c => ensureRedisConnected(c)));

    queue = createDispatchQueue(queueClient, { prefix });
    queueEvents = new QueueEvents(DISPATCH_QUEUE, { connection: eventsClient, prefix });
    await queueEvents.waitUntilReady();

    workers = workerClients.map((conn, idx) =>
      createDispatchWorker({
        connection: conn,
        prisma: dbs[idx].prisma,
        redis: apiRedis,
        city,
        prefix,
        concurrency: 2,
      }),
    );

    tokenService = createTokenService({ secret: JWT_SECRET });
    const admin = await dbs[0].prisma.user.create({ data: { role: ROLES.ADMIN } });
    adminToken = await tokenService.issueToken({ userId: admin.id, role: ROLES.ADMIN });
    app = createApp({ prisma: dbs[0].prisma, redis: apiRedis, tokenService });
  }, 25000);

  afterAll(async () => {
    await Promise.allSettled(workers.map(w => w.close()));
    await Promise.allSettled([queueEvents?.close(), queue?.close()]);
    await Promise.allSettled(redisClients.map(c => closeRedisClient(c)));
    await Promise.allSettled(dbs.map(d => d.close()));
    if (redisProc) {
      redisProc.kill('SIGTERM');
      await new Promise(resolve => redisProc.once('exit', resolve));
    }
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'pg'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('repeated same-order races across three real workers create exactly one pending offer', async () => {
    const riders = await Promise.all([
      seedRider(dbs[0], 2),
      seedRider(dbs[0], 2),
      seedRider(dbs[0], 2),
    ]);
    await Promise.all(
      riders.map((r, i) =>
        updateRiderLocation(apiRedis, { city, riderId: r.id, lat: 28.61 + i * 0.0005, lng: 77.21 }),
      ),
    );

    for (let round = 0; round < 5; round += 1) {
      const { order, restaurant } = await seedReadyOrder(dbs[0]);
      // Push 3 distinct BullMQ job IDs for the same order so all 3 real workers race simultaneously.
      const jobs = await Promise.all(
        [0, 1, 2].map(() =>
          enqueueDispatchJob(queue, {
            id: randomUUID(),
            orderId: order.id,
            type: DISPATCH_EVENT_TYPES.ORDER_READY,
            payload: { order_id: order.id, restaurant_id: restaurant.id },
          }),
        ),
      );

      await Promise.all(
        jobs.map(async j => {
          const job = await queue.getJob(j.jobId);
          return job.waitUntilFinished(queueEvents, 5000);
        }),
      );

      const pendingCount = await dbs[0].prisma.offer.count({
        where: { orderId: order.id, status: 'PENDING' },
      });
      expect(pendingCount, `seed=${suiteSeed} round=${round} order=${order.id}`).toBe(1);
      await assertDispatchInvariants(dbs[0].prisma, { scenario: 'same_order', seed: suiteSeed, round, orderId: order.id });
    }
  }, 25000);

  test('repeated last-slot races across independent pools never overbook capacity', async () => {
    const capOne = await seedRider(dbs[0], 1);
    const capTwo = await seedRider(dbs[0], 2);

    for (let round = 0; round < 5; round += 1) {
      const targetRider = round % 2 === 0 ? capOne : capTwo;
      const expectedMax = round % 2 === 0 ? 1 : 2;
      const seeded = await Promise.all(Array.from({ length: 8 }, () => seedReadyOrder(dbs[0])));

      const results = await Promise.all(
        seeded.map(({ order }, idx) =>
          reserveRiderAndCreateOffer({
            prisma: dbs[idx % dbs.length].prisma,
            orderId: order.id,
            riderId: targetRider.id,
          }),
        ),
      );

      const created = results.filter(r => r.created);
      expect(created, `seed=${suiteSeed} round=${round}`).toHaveLength(expectedMax);
      await assertDispatchInvariants(dbs[0].prisma, { scenario: 'last_slot', seed: suiteSeed, round });

      // Release slots by cancelling created offers for the next round.
      await Promise.all(
        created.map(r =>
          request(app)
            .post(`/api/orders/${r.offer.orderId}/status`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ status: 'CANCELLED' })
            .expect(200),
        ),
      );
      await assertDispatchInvariants(dbs[0].prisma, { scenario: 'last_slot_cleanup', seed: suiteSeed, round });
    }
  }, 25000);

  test('repeated accept vs expiry races at the deadline commit at most one outcome', async () => {
    for (let round = 0; round < 10; round += 1) {
      const rider = await seedRider(dbs[0], 1);
      const { order } = await seedReadyOrder(dbs[0]);
      const { offer } = await reserveRiderAndCreateOffer({
        prisma: dbs[0].prisma,
        orderId: order.id,
        riderId: rider.id,
        offerTtlSeconds: 1,
      });

      // Set deadline right at/past current clock to maximize accept-vs-expiry collision.
      await dbs[0].prisma.$queryRaw`
        UPDATE "Offer"
        SET "createdAt" = clock_timestamp() - interval '30 seconds',
            "expiresAt" = clock_timestamp() + interval '5 milliseconds'
        WHERE id = ${offer.id}::uuid
      `;

      const [acceptRes, expireRes] = await Promise.all([
        request(app)
          .post(`/api/riders/${rider.id}/offers/${offer.id}/accept`)
          .set('Authorization', `Bearer ${rider.token}`),
        expireSingleOffer(dbs[1].prisma, offer.id, { redispatch: false }),
      ]);

      const context = {
        scenario: 'accept_vs_expiry',
        seed: suiteSeed,
        round,
        offerId: offer.id,
        acceptRequestId: acceptRes.headers['x-request-id'],
        acceptStatus: acceptRes.status,
        expireRes,
      };

      expect(acceptRes.status === 200 && expireRes.expired, JSON.stringify(context)).toBe(false);
      await assertDispatchInvariants(dbs[2].prisma, context);
    }
  }, 25000);

  test('repeated accept vs cancellation races leave zero orphan reservations or assignments', async () => {
    for (let round = 0; round < 10; round += 1) {
      const rider = await seedRider(dbs[0], 1);
      const { order } = await seedReadyOrder(dbs[0]);
      const { offer } = await reserveRiderAndCreateOffer({
        prisma: dbs[0].prisma,
        orderId: order.id,
        riderId: rider.id,
      });

      const [acceptRes, cancelRes] = await Promise.all([
        request(app)
          .post(`/api/riders/${rider.id}/offers/${offer.id}/accept`)
          .set('Authorization', `Bearer ${rider.token}`),
        request(app)
          .post(`/api/orders/${order.id}/status`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ status: 'CANCELLED' }),
      ]);

      const context = {
        scenario: 'accept_vs_cancel',
        seed: suiteSeed,
        round,
        orderId: order.id,
        offerId: offer.id,
        acceptRequestId: acceptRes.headers['x-request-id'],
        cancelRequestId: cancelRes.headers['x-request-id'],
        acceptStatus: acceptRes.status,
        cancelStatus: cancelRes.status,
      };

      // Cancellation always succeeds once; accept either wins before cancel (200) or loses (409).
      expect(cancelRes.status, JSON.stringify(context)).toBe(200);
      expect([200, 409], JSON.stringify(context)).toContain(acceptRes.status);

      const finalRider = await dbs[2].prisma.rider.findUnique({ where: { id: rider.id } });
      expect({ reserved: finalRider.reserved, active: finalRider.active }, JSON.stringify(context)).toEqual({
        reserved: 0,
        active: 0,
      });
      await assertDispatchInvariants(dbs[2].prisma, context);
    }
  }, 25000);
});
