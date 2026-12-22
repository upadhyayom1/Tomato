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
import { reserveRiderAndCreateOffer } from '../../src/modules/dispatch/offers.js';

function hasPostgresTools() {
  return ['initdb', 'pg_ctl'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const pgAvailable = hasPostgresTools();
const JWT_SECRET = 'pg-accept-jwt-secret-with-at-least-32-chars';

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

describe.skipIf(!pgAvailable)('offer acceptance, delivery release, and cancellation release', () => {
  let dir;
  let database;
  let app;
  let tokenService;
  let adminToken;

  async function seedRider({ capacity = 1 } = {}) {
    const id = randomUUID();
    await database.prisma.user.create({ data: { id, role: ROLES.RIDER } });
    await database.prisma.rider.create({ data: { id, capacity, reserved: 0, active: 0 } });
    const token = await tokenService.issueToken({ userId: id, role: ROLES.RIDER });
    return { id, token };
  }

  async function seedReadyOrder() {
    const customer = await database.prisma.user.create({ data: { role: ROLES.CUSTOMER } });
    await database.prisma.customer.create({ data: { id: customer.id } });
    const restaurant = await database.prisma.user.create({ data: { role: ROLES.RESTAURANT } });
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
    return { order };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-m14-'));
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

  test('races repeated accepts, rejects wrong rider, keeps order READY, and releases slot once on delivery', async () => {
    const rider = await seedRider({ capacity: 1 });
    const wrongRider = await seedRider({ capacity: 1 });
    const { order } = await seedReadyOrder();
    const { offer } = await reserveRiderAndCreateOffer({
      prisma: database.prisma,
      orderId: order.id,
      riderId: rider.id,
    });

    // Wrong rider rejected with 403.
    await request(app)
      .post(`/api/riders/${wrongRider.id}/offers/${offer.id}/accept`)
      .set('Authorization', `Bearer ${wrongRider.token}`)
      .expect(403);

    // Concurrent repeated accepts: exactly one 200, one 409.
    const [a1, a2] = await Promise.all([
      request(app)
        .post(`/api/riders/${rider.id}/offers/${offer.id}/accept`)
        .set('Authorization', `Bearer ${rider.token}`),
      request(app)
        .post(`/api/riders/${rider.id}/offers/${offer.id}/accept`)
        .set('Authorization', `Bearer ${rider.token}`),
    ]);
    expect([a1.status, a2.status].sort()).toEqual([200, 409]);

    const winner = a1.status === 200 ? a1 : a2;
    expect(winner.body).toMatchObject({
      offer_id: offer.id,
      order_id: order.id,
      rider_id: rider.id,
      status: 'ACCEPTED',
      order_status: 'READY',
    });

    const riderAfterAccept = await database.prisma.rider.findUnique({ where: { id: rider.id } });
    expect({ reserved: riderAfterAccept.reserved, active: riderAfterAccept.active }).toEqual({
      reserved: 0,
      active: 1,
    });
    expect(await database.prisma.outboxEvent.count({ where: { orderId: order.id, type: 'ORDER_ASSIGNED' } })).toBe(1);

    // Pick up, then race duplicate deliveries: only one succeeds and releases active once.
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ status: 'PICKED_UP' })
      .expect(200);

    const [d1, d2] = await Promise.all([
      request(app)
        .post(`/api/orders/${order.id}/status`)
        .set('Authorization', `Bearer ${rider.token}`)
        .send({ status: 'DELIVERED' }),
      request(app)
        .post(`/api/orders/${order.id}/status`)
        .set('Authorization', `Bearer ${rider.token}`)
        .send({ status: 'DELIVERED' }),
    ]);
    expect([d1.status, d2.status].sort()).toEqual([200, 409]);

    const riderAfterDeliver = await database.prisma.rider.findUnique({ where: { id: rider.id } });
    expect({ reserved: riderAfterDeliver.reserved, active: riderAfterDeliver.active }).toEqual({
      reserved: 0,
      active: 0,
    });
    expect(await auditRiderCounters(database.prisma)).toEqual([]);

    // Rider can immediately take another job after release.
    const nextOrder = await seedReadyOrder();
    const nextOffer = await reserveRiderAndCreateOffer({
      prisma: database.prisma,
      orderId: nextOrder.order.id,
      riderId: rider.id,
    });
    expect(nextOffer.created).toBe(true);
    expect(await auditRiderCounters(database.prisma)).toEqual([]);
  }, 20000);

  test('cancelling an order releases either a pending reservation or an active assignment without redispatch', async () => {
    const rider = await seedRider({ capacity: 2 });
    const oPending = await seedReadyOrder();
    const oAccepted = await seedReadyOrder();

    const p = await reserveRiderAndCreateOffer({
      prisma: database.prisma,
      orderId: oPending.order.id,
      riderId: rider.id,
    });
    const a = await reserveRiderAndCreateOffer({
      prisma: database.prisma,
      orderId: oAccepted.order.id,
      riderId: rider.id,
    });
    await request(app)
      .post(`/api/riders/${rider.id}/offers/${a.offer.id}/accept`)
      .set('Authorization', `Bearer ${rider.token}`)
      .expect(200);

    // Cancel pending-offer order and accepted order as admin.
    await request(app)
      .post(`/api/orders/${oPending.order.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CANCELLED' })
      .expect(200);
    await request(app)
      .post(`/api/orders/${oAccepted.order.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CANCELLED' })
      .expect(200);

    const riderAfter = await database.prisma.rider.findUnique({ where: { id: rider.id } });
    expect({ reserved: riderAfter.reserved, active: riderAfter.active }).toEqual({ reserved: 0, active: 0 });
    expect((await database.prisma.offer.findUnique({ where: { id: p.offer.id } })).status).toBe('CANCELLED');
    expect((await database.prisma.assignment.findUnique({ where: { offerId: a.offer.id } })).releasedAt).not.toBeNull();
    expect(await database.prisma.outboxEvent.count({ where: { orderId: oPending.order.id, type: 'ORDER_READY' } })).toBe(0);
    expect(await database.prisma.outboxEvent.count({ where: { orderId: oAccepted.order.id, type: 'ORDER_READY' } })).toBe(0);
    expect(await auditRiderCounters(database.prisma)).toEqual([]);
  }, 20000);
});
