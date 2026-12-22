import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { findEligibleRidersForOrder } from '../../src/modules/dispatch/candidates.js';
import { updateRiderLocation } from '../../src/modules/riders/locationIndex.js';

function hasTools() {
  return ['initdb', 'pg_ctl', 'redis-server'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const toolsAvailable = hasTools();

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

describe.skipIf(!toolsAvailable)('surge-aware assignment on PostgreSQL and Redis', () => {
  let pgDir;
  let redisDir;
  let redisProc;
  let database;
  let redis;

  async function seedRider(capacity = 1) {
    const id = randomUUID();
    await database.prisma.user.create({ data: { id, role: ROLES.RIDER } });
    await database.prisma.rider.create({ data: { id, capacity, reserved: 0, active: 0 } });
    return id;
  }

  async function seedOrder(restaurantId, dropLat = 28.62, dropLng = 77.21) {
    const customer = await database.prisma.user.create({ data: { role: ROLES.CUSTOMER } });
    await database.prisma.customer.create({ data: { id: customer.id } });
    return database.prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId,
        dropLat,
        dropLng,
        total: 15000,
        status: 'READY',
      },
    });
  }

  beforeAll(async () => {
    pgDir = mkdtempSync(join(tmpdir(), 'tomato-m22-pg-'));
    redisDir = mkdtempSync(join(tmpdir(), 'tomato-m22-redis-'));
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

  test('expands radius under high demand and zero supply, respects hard cap, and recovers', async () => {
    const city = `surge-${randomUUID().slice(0, 8)}`;
    const nowMs = Date.now();
    const restLat = 28.6100;
    const restLng = 77.2100;

    const restUser = await database.prisma.user.create({ data: { role: ROLES.RESTAURANT } });
    await database.prisma.restaurant.create({ data: { id: restUser.id, lat: restLat, lng: restLng } });

    const order1 = await seedOrder(restUser.id);
    const riderNear = await seedRider(1); // ~1.1 km away (inside 5 km base radius)
    const riderMid = await seedRider(1); // ~6.7 km away (reachable only at stage 1 = 7.5 km)
    const riderFar = await seedRider(1); // ~12.2 km away (outside 10 km hard cap)

    await updateRiderLocation(redis, { city, riderId: riderNear, lat: 28.6200, lng: 77.2100, observedAtMs: nowMs });
    await updateRiderLocation(redis, { city, riderId: riderMid, lat: 28.6700, lng: 77.2100, observedAtMs: nowMs });
    await updateRiderLocation(redis, { city, riderId: riderFar, lat: 28.7200, lng: 77.2100, observedAtMs: nowMs });

    // Normal demand (1 waiting order, 1 slot inside 5 km -> ratio 1.0): riderMid stays out of radius.
    const normalRes = await findEligibleRidersForOrder({
      prisma: database.prisma,
      redis,
      city,
      orderId: order1.id,
      restaurantId: restUser.id,
      excludedRiderIds: [riderNear],
      surge: { enabled: true },
      nowMs,
    });
    expect(normalRes.surge).toMatchObject({ enabled: true, active: false, radiusMeters: 5000, waitingOrders: 1, availableSlots: 1 });
    expect(normalRes.candidates).toBeUndefined();
    expect(normalRes.outcome).toBe('retry_scheduled');

    // Add a second waiting order in the same cell (ratio = 2.0): surge expands to 7.5 km and reaches riderMid.
    await seedOrder(restUser.id);
    const surgeRes = await findEligibleRidersForOrder({
      prisma: database.prisma,
      redis,
      city,
      orderId: order1.id,
      restaurantId: restUser.id,
      excludedRiderIds: [riderNear],
      surge: { enabled: true },
      nowMs,
    });
    expect(surgeRes.surge).toMatchObject({ active: true, stage: 1, radiusMeters: 7500, ratio: 2, reason: 'HIGH_DEMAND_SURGE' });
    expect(surgeRes.outcome).toBe('selected');
    expect(surgeRes.candidate.riderId).toBe(riderMid);

    // Feature switch disabled keeps base radius 5 km even under high demand.
    const disabledRes = await findEligibleRidersForOrder({
      prisma: database.prisma,
      redis,
      city,
      orderId: order1.id,
      restaurantId: restUser.id,
      excludedRiderIds: [riderNear],
      surge: { enabled: false },
      nowMs,
    });
    expect(disabledRes.surge).toMatchObject({ enabled: false, radiusMeters: 5000, reason: 'SURGE_DISABLED' });
    expect(disabledRes.outcome).toBe('retry_scheduled');

    // Nearest-first ordering is preserved even when surge radius expands.
    const nearestRes = await findEligibleRidersForOrder({
      prisma: database.prisma,
      redis,
      city,
      orderId: order1.id,
      restaurantId: restUser.id,
      surge: { enabled: true },
      nowMs,
    });
    expect(nearestRes.candidates.map(c => c.riderId)).toEqual([riderNear, riderMid]);
    // Escalated to stage 2 (hard cap 10 km): riderFar (~12.2 km) stays unreachable.
    expect(nearestRes.surge).toMatchObject({ active: true, stage: 2, radiusMeters: 10000 });

    // Recovery: add enough nearby slots to drop ratio < 1.3 (2 waiting / 2 slots = 1.0).
    const riderNear2 = await seedRider(1);
    await updateRiderLocation(redis, { city, riderId: riderNear2, lat: 28.6150, lng: 77.2100, observedAtMs: nowMs });
    const recoveredRes = await findEligibleRidersForOrder({
      prisma: database.prisma,
      redis,
      city,
      orderId: order1.id,
      restaurantId: restUser.id,
      surge: { enabled: true },
      nowMs,
    });
    expect(recoveredRes.surge).toMatchObject({ active: false, stage: 0, radiusMeters: 5000, reason: 'SURGE_RECOVERED' });

    // Zero supply inside 5 km explicitly triggers surge and reaches riderMid.
    const zeroCity = `zero-${randomUUID().slice(0, 8)}`;
    await updateRiderLocation(redis, { city: zeroCity, riderId: riderMid, lat: 28.6700, lng: 77.2100, observedAtMs: nowMs });
    await updateRiderLocation(redis, { city: zeroCity, riderId: riderFar, lat: 28.7200, lng: 77.2100, observedAtMs: nowMs });
    const zeroRes = await findEligibleRidersForOrder({
      prisma: database.prisma,
      redis,
      city: zeroCity,
      orderId: order1.id,
      restaurantId: restUser.id,
      surge: { enabled: true },
      nowMs,
    });
    expect(zeroRes.surge).toMatchObject({ active: true, zeroSupply: true, ratio: null, radiusMeters: 7500, reason: 'ZERO_SUPPLY_SURGE' });
    expect(zeroRes.outcome).toBe('selected');
    expect(zeroRes.candidate.riderId).toBe(riderMid);
  });
});
