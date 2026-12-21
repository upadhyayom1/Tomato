import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import {
  closeRedisClient,
  createApiRedisClient,
  ensureRedisConnected,
  pingRedis,
} from '../../src/infrastructure/redis/client.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';
import {
  dispatchOrderWithOffers,
  reserveRiderAndCreateOffer,
} from '../../src/modules/dispatch/offers.js';
import { riderGeoKey, riderSeenKey } from '../../src/modules/riders/keys.js';
import { updateRiderLocation } from '../../src/modules/riders/locationIndex.js';

function hasPostgresTools() {
  return ['initdb', 'pg_ctl'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379';
const JWT_SECRET = 'pg-offers-jwt-secret-with-32-plus-characters';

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

describe.skipIf(!available)('offer creation, capacity reservations, and rider inbox', () => {
  let dir;
  let database;
  let redis;
  let app;
  let tokenService;
  const citiesToClean = [];

  function newCity() {
    const city = `off-${randomUUID()}`;
    citiesToClean.push(city);
    return city;
  }

  async function seedRider({ capacity = 2 } = {}) {
    const id = randomUUID();
    await database.prisma.user.create({ data: { id, role: ROLES.RIDER } });
    await database.prisma.rider.create({ data: { id, capacity, reserved: 0, active: 0 } });
    const token = await tokenService.issueToken({ userId: id, role: ROLES.RIDER });
    return { id, token };
  }

  async function seedOrder({ lat = 28.61, lng = 77.21 } = {}) {
    const customer = await database.prisma.user.create({ data: { role: ROLES.CUSTOMER } });
    await database.prisma.customer.create({ data: { id: customer.id } });
    const restaurant = await database.prisma.user.create({ data: { role: ROLES.RESTAURANT } });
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
    dir = mkdtempSync(join(tmpdir(), 'tomato-m13-'));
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

    database = createDatabase({ connectionString: directUrl, poolMax: 10 });
    redis = createApiRedisClient(REDIS_URL);
    await ensureRedisConnected(redis);
    tokenService = createTokenService({ secret: JWT_SECRET });
    app = createApp({ prisma: database.prisma, redis, tokenService });
  }, 20000);

  afterAll(async () => {
    if (redis) {
      for (const city of citiesToClean) {
        await redis.del(riderGeoKey(city), riderSeenKey(city));
      }
      await closeRedisClient(redis);
    }
    await database?.close();
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('racing two workers for one order creates exactly one pending offer and one expiry event', async () => {
    const { order } = await seedOrder();
    const rider1 = await seedRider({ capacity: 1 });
    const rider2 = await seedRider({ capacity: 1 });

    const [res1, res2] = await Promise.all([
      reserveRiderAndCreateOffer({ prisma: database.prisma, orderId: order.id, riderId: rider1.id }),
      reserveRiderAndCreateOffer({ prisma: database.prisma, orderId: order.id, riderId: rider2.id }),
    ]);

    expect([res1.created, res2.created].sort()).toEqual([false, true]);
    const loser = res1.created ? res2 : res1;
    expect(loser).toMatchObject({ terminal: true, reason: 'OFFER_PENDING' });

    expect(await database.prisma.offer.count({ where: { orderId: order.id, status: 'PENDING' } })).toBe(1);
    const expireEvents = await database.prisma.outboxEvent.findMany({
      where: { orderId: order.id, type: 'OFFER_EXPIRE' },
    });
    expect(expireEvents).toHaveLength(1);
    const pendingOffer = await database.prisma.offer.findFirst({ where: { orderId: order.id } });
    expect(expireEvents[0].availableAt.getTime()).toBe(pendingOffer.expiresAt.getTime());
    expect(await auditRiderCounters(database.prisma)).toEqual([]);
  }, 20000);

  test('racing ten orders for one capacity-two rider occupies at most two slots and falls back cleanly', async () => {
    const city = newCity();
    const capacityTwoRider = await seedRider({ capacity: 2 });
    await updateRiderLocation(redis, { city, riderId: capacityTwoRider.id, lat: 28.6101, lng: 77.21 });

    const seededOrders = await Promise.all(Array.from({ length: 10 }, () => seedOrder()));
    const results = await Promise.all(
      seededOrders.map(({ order, restaurant }) =>
        dispatchOrderWithOffers({
          prisma: database.prisma,
          redis,
          city,
          orderId: order.id,
          restaurantId: restaurant.id,
          retryBackoffSeconds: [5],
        }),
      ),
    );

    const createdOffers = results.filter(r => r.outcome === 'offer_created');
    expect(createdOffers).toHaveLength(2);

    const riderRow = await database.prisma.rider.findUnique({ where: { id: capacityTwoRider.id } });
    expect({ reserved: riderRow.reserved, active: riderRow.active }).toEqual({ reserved: 2, active: 0 });
    expect(await auditRiderCounters(database.prisma)).toEqual([]);

    // Adding a backup rider lets a fresh dispatch fall back past the full primary rider.
    const backupRider = await seedRider({ capacity: 1 });
    await updateRiderLocation(redis, { city, riderId: backupRider.id, lat: 28.6110, lng: 77.21 });
    const extra = await seedOrder();
    const fallback = await dispatchOrderWithOffers({
      prisma: database.prisma,
      redis,
      city,
      orderId: extra.order.id,
      restaurantId: extra.restaurant.id,
    });
    expect(fallback.outcome).toBe('offer_created');
    expect(fallback.offer.riderId).toBe(backupRider.id);
    expect(await auditRiderCounters(database.prisma)).toEqual([]);
  }, 20000);

  test('GET /api/riders/:id/offers enforces self-auth and returns only unexpired pending offers with exact keys', async () => {
    const rider = await seedRider({ capacity: 3 });
    const otherRider = await seedRider({ capacity: 1 });
    const customerToken = await tokenService.issueToken({ userId: randomUUID(), role: ROLES.CUSTOMER });

    const oLive = await seedOrder();
    const oOverdue = await seedOrder();

    const liveRes = await reserveRiderAndCreateOffer({
      prisma: database.prisma,
      orderId: oLive.order.id,
      riderId: rider.id,
      offerTtlSeconds: 30,
    });
    expect(liveRes.created).toBe(true);

    // Insert a PENDING offer whose expiresAt already passed—inbox must hide it immediately.
    await database.prisma.offer.create({
      data: {
        orderId: oOverdue.order.id,
        riderId: rider.id,
        status: 'PENDING',
        createdAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() - 1_000),
      },
    });

    await request(app).get(`/api/riders/${rider.id}/offers`).expect(401);
    await request(app).get(`/api/riders/${rider.id}/offers`).set('Authorization', `Bearer ${otherRider.token}`).expect(403);
    await request(app).get(`/api/riders/${rider.id}/offers`).set('Authorization', `Bearer ${customerToken}`).expect(403);

    const inbox = await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .set('Authorization', `Bearer ${rider.token}`)
      .expect(200);

    expect(inbox.body).toEqual({
      offers: [
        {
          offer_id: liveRes.offer.id,
          order_id: oLive.order.id,
        },
      ],
    });
  }, 20000);
});
