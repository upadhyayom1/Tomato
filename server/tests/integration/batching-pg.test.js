import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';
import { acceptOffer, reserveRiderAndCreateOffer } from '../../src/modules/dispatch/offers.js';

function hasPostgresTools() {
  return ['initdb', 'pg_ctl'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const pgAvailable = hasPostgresTools();
const JWT_SECRET = 'pg-batch-jwt-secret-with-at-least-32-chars';

describe.skipIf(!pgAvailable)('two-order route batching on PostgreSQL', () => {
  let dir;
  let database;
  let app;
  let tokenService;
  let adminToken;

  async function seedRider(capacity = 2) {
    const id = randomUUID();
    await database.prisma.user.create({ data: { id, role: ROLES.RIDER } });
    await database.prisma.rider.create({ data: { id, capacity, reserved: 0, active: 0 } });
    const token = await tokenService.issueToken({ userId: id, role: ROLES.RIDER });
    return { id, token };
  }

  async function seedOrder({ pickupLat, pickupLng, dropLat, dropLng }) {
    const customer = await database.prisma.user.create({ data: { role: ROLES.CUSTOMER } });
    await database.prisma.customer.create({ data: { id: customer.id } });
    const restaurant = await database.prisma.user.create({ data: { role: ROLES.RESTAURANT } });
    await database.prisma.restaurant.create({ data: { id: restaurant.id, lat: pickupLat, lng: pickupLng } });
    return database.prisma.order.create({
      data: {
        customerId: customer.id,
        restaurantId: restaurant.id,
        dropLat,
        dropLng,
        total: 25000,
        status: 'READY',
      },
    });
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-m21-'));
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
    tokenService = createTokenService({ secret: JWT_SECRET });
    const admin = await database.prisma.user.create({ data: { role: ROLES.ADMIN } });
    adminToken = await tokenService.issueToken({ userId: admin.id, role: ROLES.ADMIN });
    app = createApp({ prisma: database.prisma, tokenService });
  }, 20000);

  afterAll(async () => {
    await database?.close();
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('batches two compatible orders, blocks detour & third order, and removes cancelled stop safely', async () => {
    const rider = await seedRider(2);
    const orderA = await seedOrder({ pickupLat: 28.6100, pickupLng: 77.2100, dropLat: 28.6160, dropLng: 77.2100 });
    const orderB = await seedOrder({ pickupLat: 28.6104, pickupLng: 77.2100, dropLat: 28.6180, dropLng: 77.2100 });
    const orderDetour = await seedOrder({ pickupLat: 28.6105, pickupLng: 77.2100, dropLat: 28.5600, dropLng: 77.2100 });
    const orderThird = await seedOrder({ pickupLat: 28.6106, pickupLng: 77.2100, dropLat: 28.6190, dropLng: 77.2100 });

    const rA = await reserveRiderAndCreateOffer({ prisma: database.prisma, orderId: orderA.id, riderId: rider.id });
    const accA = await acceptOffer({ prisma: database.prisma, riderId: rider.id, offerId: rA.offer.id });
    expect(accA.batched).toBe(false);

    // Excessive detour rejected before even creating an offer.
    const detourRes = await reserveRiderAndCreateOffer({
      prisma: database.prisma,
      orderId: orderDetour.id,
      riderId: rider.id,
    });
    expect(detourRes).toMatchObject({ created: false, batchRejected: true, reason: 'EXCESSIVE_DETOUR' });

    // Compatible order B batches cleanly onto rider's ordered Route.
    const rB = await reserveRiderAndCreateOffer({ prisma: database.prisma, orderId: orderB.id, riderId: rider.id });
    expect(rB).toMatchObject({ created: true, batched: true });
    const accB = await acceptOffer({ prisma: database.prisma, riderId: rider.id, offerId: rB.offer.id });
    expect(accB.batched).toBe(true);
    expect(accB.route_version).toBe(2);

    const route = await database.prisma.route.findUnique({
      where: { riderId: rider.id },
      include: { stops: { orderBy: { sequence: 'asc' } } },
    });
    expect(route.stops).toHaveLength(4);

    // Racing a third order cannot exceed capacity 2.
    const rC = await reserveRiderAndCreateOffer({ prisma: database.prisma, orderId: orderThird.id, riderId: rider.id });
    expect(rC).toMatchObject({ created: false, reason: 'RIDER_FULL' });

    // Cancel order B -> only order A's stops remain, route version bumps cleanly.
    await request(app)
      .post(`/api/orders/${orderB.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CANCELLED' })
      .expect(200);

    const updatedRoute = await database.prisma.route.findUnique({
      where: { riderId: rider.id },
      include: { stops: { where: { completedAt: null }, orderBy: { sequence: 'asc' } } },
    });
    expect(updatedRoute.stops.every(s => s.orderId === orderA.id)).toBe(true);
    expect(updatedRoute.stops).toHaveLength(2);
    expect(updatedRoute.version).toBeGreaterThan(2);
  }, 20000);

  test('capacity-one riders never batch a second order', async () => {
    const rider = await seedRider(1);
    const orderA = await seedOrder({ pickupLat: 28.6100, pickupLng: 77.2100, dropLat: 28.6160, dropLng: 77.2100 });
    const orderB = await seedOrder({ pickupLat: 28.6102, pickupLng: 77.2100, dropLat: 28.6170, dropLng: 77.2100 });

    const rA = await reserveRiderAndCreateOffer({ prisma: database.prisma, orderId: orderA.id, riderId: rider.id });
    await acceptOffer({ prisma: database.prisma, riderId: rider.id, offerId: rA.offer.id });

    const rB = await reserveRiderAndCreateOffer({ prisma: database.prisma, orderId: orderB.id, riderId: rider.id });
    expect(rB).toMatchObject({ created: false, reason: 'RIDER_FULL' });
  }, 20000);
});
