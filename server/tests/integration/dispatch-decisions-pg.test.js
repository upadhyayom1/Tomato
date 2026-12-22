import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';
import { dispatchOrderWithOffers } from '../../src/modules/dispatch/offers.js';
import { expireSingleOffer } from '../../src/modules/dispatch/reconciler.js';
import { updateRiderLocation } from '../../src/modules/riders/locationIndex.js';

function hasTools() {
  return ['initdb', 'pg_ctl', 'redis-server'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const toolsAvailable = hasTools();
const JWT_SECRET = 'pg-decisions-jwt-secret-with-at-least-32-chars';

async function waitForRedis(redis) {
  for (let i = 0; i < 40; i += 1) {
    try {
      if ((await redis.ping()) === 'PONG') return;
    } catch {
      // Wait for startup.
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('redis-server failed to start');
}

describe.skipIf(!toolsAvailable)('explainable dispatch decisions on PostgreSQL and Redis', () => {
  let pgDir;
  let redisDir;
  let redisProc;
  let database;
  let redis;
  let tokenService;
  let app;
  let adminToken;

  async function seedRider(capacity = 1) {
    const id = randomUUID();
    await database.prisma.user.create({ data: { id, role: ROLES.RIDER } });
    await database.prisma.rider.create({ data: { id, capacity, reserved: 0, active: 0 } });
    return id;
  }

  async function seedCustomer() {
    const id = randomUUID();
    await database.prisma.user.create({ data: { id, role: ROLES.CUSTOMER } });
    await database.prisma.customer.create({ data: { id } });
    const token = await tokenService.issueToken({ userId: id, role: ROLES.CUSTOMER });
    return { id, token };
  }

  async function seedOrder({ customerId, restaurantId }) {
    return database.prisma.order.create({
      data: {
        customerId,
        restaurantId,
        dropLat: 28.625,
        dropLng: 77.21,
        total: 22000,
        status: 'READY',
      },
    });
  }

  beforeAll(async () => {
    pgDir = mkdtempSync(join(tmpdir(), 'tomato-m24-pg-'));
    redisDir = mkdtempSync(join(tmpdir(), 'tomato-m24-redis-'));
    const sock = join(redisDir, 'redis.sock');

    execFileSync('initdb', ['-D', join(pgDir, 'data'), '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'], {
      stdio: 'ignore',
    });
    execFileSync('pg_ctl', ['-D', join(pgDir, 'data'), '-l', join(pgDir, 'log'), '-o', `-k ${pgDir} -c listen_addresses=''`, '-w', 'start'], {
      stdio: 'ignore',
    });
    const directUrl = `postgresql://${userInfo().username}@localhost/postgres?host=${pgDir}`;
    execFileSync('npm', ['run', 'db:migrate'], {
      env: { ...process.env, DIRECT_URL: directUrl },
      stdio: 'ignore',
    });

    redisProc = spawn('redis-server', ['--port', '0', '--unixsocket', sock, '--unixsocketperm', '700', '--save', '', '--appendonly', 'no'], {
      stdio: 'ignore',
    });

    database = createDatabase({ connectionString: directUrl, poolMax: 6 });
    redis = new Redis({ path: sock, maxRetriesPerRequest: 2 });
    await waitForRedis(redis);

    tokenService = createTokenService({ secret: JWT_SECRET });
    const admin = await database.prisma.user.create({ data: { role: ROLES.ADMIN } });
    adminToken = await tokenService.issueToken({ userId: admin.id, role: ROLES.ADMIN });
    app = createApp({ prisma: database.prisma, redis, tokenService });
  }, 20000);

  afterAll(async () => {
    await redis?.quit().catch(() => {});
    redisProc?.kill('SIGTERM');
    await database?.close();
    if (pgDir) {
      spawnSync('pg_ctl', ['-D', join(pgDir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(pgDir, { recursive: true, force: true });
    }
    if (redisDir) {
      rmSync(redisDir, { recursive: true, force: true });
    }
  });

  test('reconstructs expired offer followed by surge-assisted assignment without leaking rider IDs to customers', async () => {
    const city = `exp-${randomUUID().slice(0, 8)}`;
    const nowMs = Date.now();
    const restUser = await database.prisma.user.create({ data: { role: ROLES.RESTAURANT } });
    await database.prisma.restaurant.create({ data: { id: restUser.id, lat: 28.6100, lng: 77.2100 } });

    const customer = await seedCustomer();
    const order = await seedOrder({ customerId: customer.id, restaurantId: restUser.id });
    const riderA = await seedRider(1); // ~1.1 km away
    const riderB = await seedRider(1); // ~6.7 km away (requires surge expansion)

    await updateRiderLocation(redis, { city, riderId: riderA, lat: 28.6200, lng: 77.2100, observedAtMs: nowMs });
    await updateRiderLocation(redis, { city, riderId: riderB, lat: 28.6700, lng: 77.2100, observedAtMs: nowMs });

    // Attempt 1: normal demand, picks Rider A inside 5 km.
    const d1 = await dispatchOrderWithOffers({
      prisma: database.prisma,
      redis,
      city,
      orderId: order.id,
      restaurantId: restUser.id,
      surge: { enabled: true },
      offerTtlSeconds: 1,
      jobId: randomUUID(),
      nowMs,
    });
    expect(d1.outcome).toBe('offer_created');
    expect(d1.offer.riderId).toBe(riderA);

    // Expire Rider A's offer so Rider A is excluded on retry (shift both timestamps to satisfy valid_deadline).
    await database.prisma.$executeRaw`
      UPDATE "Offer"
      SET "createdAt" = clock_timestamp() - interval '10 seconds',
          "expiresAt" = clock_timestamp() - interval '1 second'
      WHERE id = ${d1.offer.id}::uuid
    `;
    const exp = await expireSingleOffer(database.prisma, d1.offer.id, { redispatch: true });
    expect(exp.expired).toBe(true);

    // Add a second waiting order in the same pickup area (2 waiting / 1 slot = ratio 2.0 -> surge).
    await seedOrder({ customerId: customer.id, restaurantId: restUser.id });

    // Attempt 2: Rider A excluded, surge expands radius to 7.5 km and reaches Rider B.
    const d2 = await dispatchOrderWithOffers({
      prisma: database.prisma,
      redis,
      city,
      orderId: order.id,
      restaurantId: restUser.id,
      excludedRiderIds: [riderA],
      round: 1,
      retryAttempt: 0,
      surge: { enabled: true },
      jobId: randomUUID(),
      nowMs,
    });
    expect(d2.outcome).toBe('offer_created');
    expect(d2.offer.riderId).toBe(riderB);

    // Admin sees full compact decision timeline without location coordinates.
    const adminRes = await request(app)
      .get(`/api/admin/orders/${order.id}/dispatch-decisions`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.decisions).toHaveLength(2);
    expect(adminRes.body.decisions[0]).toMatchObject({
      radius_meters: 5000,
      selected_rider_id: riderA,
      excluded_count: 0,
      surge_active: false,
      outcome: 'offer_created',
    });
    expect(adminRes.body.decisions[1]).toMatchObject({
      radius_meters: 7500,
      selected_rider_id: riderB,
      excluded_count: 1,
      surge_active: true,
      surge_ratio: 2,
      outcome: 'offer_created',
    });
    expect(adminRes.body.decisions[1].selected_distance_meters).toBeGreaterThan(6000);
    const adminText = JSON.stringify(adminRes.body);
    expect(adminText).not.toContain('28.62');
    expect(adminText).not.toContain('28.67');

    // Customer cannot access admin decision endpoint.
    const forbidRes = await request(app)
      .get(`/api/admin/orders/${order.id}/dispatch-decisions`)
      .set('Authorization', `Bearer ${customer.token}`);
    expect(forbidRes.status).toBe(403);

    // Support returns only safe aggregate evidence with zero rider IDs.
    const supportRes = await request(app)
      .post('/api/support/ask')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ order_id: order.id, question: 'Why is my order delayed?' });
    expect(supportRes.status).toBe(200);
    expect(supportRes.body.facts.decision_summary).toMatchObject({
      attempts: 2,
      offer_created_count: 2,
      surge_active_count: 1,
      max_radius_meters: 7500,
    });
    const supportText = JSON.stringify(supportRes.body);
    expect(supportText).not.toContain(riderA);
    expect(supportText).not.toContain(riderB);

    // Separate pure shortage order classifies as RIDER_SHORTAGE via recorded decision row.
    const emptyCity = `empty-${randomUUID().slice(0, 8)}`;
    const shortageOrder = await seedOrder({ customerId: customer.id, restaurantId: restUser.id });
    const miss = await dispatchOrderWithOffers({
      prisma: database.prisma,
      redis,
      city: emptyCity,
      orderId: shortageOrder.id,
      restaurantId: restUser.id,
      jobId: randomUUID(),
      nowMs,
    });
    expect(miss.reason).toBe('NO_ELIGIBLE_RIDERS');

    const delayRes = await request(app)
      .get(`/api/admin/orders/${shortageOrder.id}/delay-evidence`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delayRes.status).toBe(200);
    expect(delayRes.body.delay_evidence.category).toBe('RIDER_SHORTAGE');
    expect(delayRes.body.decision_summary).toMatchObject({
      attempts: 1,
      no_eligible_count: 1,
    });
  });
});
