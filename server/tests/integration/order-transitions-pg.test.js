import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';

function hasPostgresTools() {
  return ['initdb', 'pg_ctl'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const pgAvailable = hasPostgresTools();
const JWT_SECRET = 'pg-transitions-jwt-secret-with-32-plus-chars';
const WEBHOOK_SECRET = 'whsec_pg_transitions';

function signWebhook(rawBody) {
  const timestamp = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', WEBHOOK_SECRET).update(`${timestamp}.`).update(rawBody).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

async function seedOrder(app) {
  const actors = (await request(app)
    .post('/api/eval/actors')
    .send({ riders: 2, restaurants: 2, customers: 2, near: { lat: 28.61, lng: 77.21 }, rider_capacity: 2 })
    .expect(201)).body;

  const [customer, otherCustomer] = actors.customers;
  const [restaurant, otherRestaurant] = actors.restaurants;
  const [rider, otherRider] = actors.riders;

  const menu = (await request(app).get(`/api/restaurants/${restaurant.id}/menu`).expect(200)).body;
  const item = menu.items[0];
  const order = (await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customer.token}`)
    .set('Idempotency-Key', `idem-${randomUUID()}`)
    .send({
      restaurant_id: restaurant.id,
      items: [{ menu_item_id: item.id, quantity: 1 }],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(201)).body;

  return { order, customer, otherCustomer, restaurant, otherRestaurant, rider, otherRider };
}

async function payOrder(app, order) {
  const raw = JSON.stringify({
    id: `evt-${randomUUID()}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  await request(app)
    .post('/api/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('X-Signature', signWebhook(raw))
    .send(raw)
    .expect(200);
}

describe.skipIf(!pgAvailable)('order status transitions and cancellation on PostgreSQL', () => {
  let dir;
  let database;
  let app;
  let adminToken;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-m09-'));
    execFileSync('initdb', ['-D', join(dir, 'data'), '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'], {
      stdio: 'ignore',
    });
    execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-l', join(dir, 'log'), '-o', `-k ${dir} -c listen_addresses=''`, '-w', 'start'], {
      stdio: 'ignore',
    });

    const user = userInfo().username;
    const directUrl = `postgresql://${user}@localhost/postgres?host=${dir}`;
    execFileSync('npm', ['run', 'db:migrate'], {
      env: { ...process.env, DIRECT_URL: directUrl },
      stdio: 'ignore',
    });

    database = createDatabase({ connectionString: directUrl, poolMax: 8 });
    const tokenService = createTokenService({ secret: JWT_SECRET });
    const admin = await database.prisma.user.create({ data: { role: ROLES.ADMIN } });
    adminToken = await tokenService.issueToken({ userId: admin.id, role: ROLES.ADMIN });

    // No Redis passed: proves transitions never perform synchronous dispatch.
    app = createApp({
      prisma: database.prisma,
      tokenService,
      enableEvalActors: true,
      paymentWebhookSecret: WEBHOOK_SECRET,
    });
  }, 20000);

  afterAll(async () => {
    await database?.close();
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('walks full lifecycle, blocks unpaid acceptance/skips/terminal edits, and emits one ORDER_READY outbox event', async () => {
    const { order, customer, restaurant, otherRestaurant, rider, otherRider } = await seedOrder(app);

    // Unpaid acceptance rejected.
    const unpaid = await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${restaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(409);
    expect(unpaid.body.error.code).toBe('PAYMENT_REQUIRED');

    // Skipped state rejected.
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${restaurant.token}`)
      .send({ status: 'READY' })
      .expect(409);

    // Pay and reject other restaurant.
    await payOrder(app, order);
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${otherRestaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(403);

    // PLACED -> ACCEPTED -> READY.
    const accepted = await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${restaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(200);
    expect(accepted.body).toMatchObject({ id: order.id, status: 'ACCEPTED', previous_status: 'PLACED', total: order.total });

    // Customer cannot cancel once ACCEPTED; restaurant cannot cancel once READY.
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ status: 'CANCELLED' })
      .expect(403);

    const ready = await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${restaurant.token}`)
      .send({ status: 'READY' })
      .expect(200);
    expect(ready.body.status).toBe('READY');

    // Restaurant cannot cancel after READY.
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${restaurant.token}`)
      .send({ status: 'CANCELLED' })
      .expect(403);

    // Assign rider directly in DB keeping Rider.active counter synchronized.
    const offer = await database.prisma.offer.create({
      data: { orderId: order.id, riderId: rider.id, status: 'ACCEPTED' },
    });
    await database.prisma.rider.update({
      where: { id: rider.id },
      data: { active: 1 },
    });
    await database.prisma.assignment.create({
      data: { offerId: offer.id, orderId: order.id, riderId: rider.id },
    });

    // Unassigned rider blocked.
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${otherRider.token}`)
      .send({ status: 'PICKED_UP' })
      .expect(403);

    // READY -> PICKED_UP -> DELIVERED.
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ status: 'PICKED_UP' })
      .expect(200);

    // Admin cannot cancel after PICKED_UP.
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CANCELLED' })
      .expect(409);

    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${rider.token}`)
      .send({ status: 'DELIVERED' })
      .expect(200);

    // Terminal DELIVERED rejects further transitions.
    await request(app)
      .post(`/api/orders/${order.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CANCELLED' })
      .expect(409);

    const readyEvents = await database.prisma.outboxEvent.count({
      where: { orderId: order.id, type: 'ORDER_READY' },
    });
    const historyCount = await database.prisma.statusChange.count({ where: { orderId: order.id } });
    expect(readyEvents).toBe(1);
    expect(historyCount).toBe(5);
  }, 20000);

  test('enforces cancellation policy and rejects transitions after CANCELLED', async () => {
    const s1 = await seedOrder(app);
    await request(app)
      .post(`/api/orders/${s1.order.id}/status`)
      .set('Authorization', `Bearer ${s1.customer.token}`)
      .send({ status: 'CANCELLED' })
      .expect(200);
    await request(app)
      .post(`/api/orders/${s1.order.id}/status`)
      .set('Authorization', `Bearer ${s1.restaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(409);

    const s2 = await seedOrder(app);
    await payOrder(app, s2.order);
    await request(app)
      .post(`/api/orders/${s2.order.id}/status`)
      .set('Authorization', `Bearer ${s2.restaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(200);
    await request(app)
      .post(`/api/orders/${s2.order.id}/status`)
      .set('Authorization', `Bearer ${s2.restaurant.token}`)
      .send({ status: 'CANCELLED' })
      .expect(200);

    const s3 = await seedOrder(app);
    await payOrder(app, s3.order);
    await request(app)
      .post(`/api/orders/${s3.order.id}/status`)
      .set('Authorization', `Bearer ${s3.restaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(200);
    await request(app)
      .post(`/api/orders/${s3.order.id}/status`)
      .set('Authorization', `Bearer ${s3.restaurant.token}`)
      .send({ status: 'READY' })
      .expect(200);
    await request(app)
      .post(`/api/orders/${s3.order.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CANCELLED' })
      .expect(200);
  }, 20000);

  test('serializes duplicate READY and competing READY vs cancellation races safely', async () => {
    // Duplicate READY race.
    const dup = await seedOrder(app);
    await payOrder(app, dup.order);
    await request(app)
      .post(`/api/orders/${dup.order.id}/status`)
      .set('Authorization', `Bearer ${dup.restaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(200);

    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/orders/${dup.order.id}/status`)
        .set('Authorization', `Bearer ${dup.restaurant.token}`)
        .send({ status: 'READY' }),
      request(app)
        .post(`/api/orders/${dup.order.id}/status`)
        .set('Authorization', `Bearer ${dup.restaurant.token}`)
        .send({ status: 'READY' }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(await database.prisma.outboxEvent.count({
      where: { orderId: dup.order.id, type: 'ORDER_READY' },
    })).toBe(1);

    // Competing READY vs restaurant CANCELLED race.
    const race = await seedOrder(app);
    await payOrder(app, race.order);
    await request(app)
      .post(`/api/orders/${race.order.id}/status`)
      .set('Authorization', `Bearer ${race.restaurant.token}`)
      .send({ status: 'ACCEPTED' })
      .expect(200);

    const [readyRes, cancelRes] = await Promise.all([
      request(app)
        .post(`/api/orders/${race.order.id}/status`)
        .set('Authorization', `Bearer ${race.restaurant.token}`)
        .send({ status: 'READY' }),
      request(app)
        .post(`/api/orders/${race.order.id}/status`)
        .set('Authorization', `Bearer ${race.restaurant.token}`)
        .send({ status: 'CANCELLED' }),
    ]);

    const finalOrder = await database.prisma.order.findUnique({ where: { id: race.order.id } });
    const readyCount = await database.prisma.outboxEvent.count({
      where: { orderId: race.order.id, type: 'ORDER_READY' },
    });

    if (finalOrder.status === 'READY') {
      expect(readyRes.status).toBe(200);
      expect(cancelRes.status).toBe(403);
      expect(readyCount).toBe(1);
    } else {
      expect(finalOrder.status).toBe('CANCELLED');
      expect(cancelRes.status).toBe(200);
      expect(readyRes.status).toBe(409);
      expect(readyCount).toBe(0);
    }
  }, 20000);
});
