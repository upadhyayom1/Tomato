import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';

function hasPostgresTools() {
  return ['initdb', 'pg_ctl'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const pgAvailable = hasPostgresTools();
const JWT_SECRET = 'pg-payments-jwt-secret-with-at-least-32-chars';
const WEBHOOK_SECRET = 'whsec_pg_integration_secret';

function signWebhook(rawBody, timestamp = Math.floor(Date.now() / 1000), secret = WEBHOOK_SECRET) {
  const sig = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

async function createSampleOrder(app) {
  const actors = (await request(app)
    .post('/api/eval/actors')
    .send({ riders: 0, restaurants: 1, customers: 1, near: { lat: 28.61, lng: 77.21 } })
    .expect(201)).body;

  const customer = actors.customers[0];
  const restaurant = actors.restaurants[0];
  const menu = (await request(app).get(`/api/restaurants/${restaurant.id}/menu`).expect(200)).body;
  const paneer = menu.items.find(item => item.name === 'Paneer Roll');

  const order = (await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customer.token}`)
    .set('Idempotency-Key', `idem-${randomUUID()}`)
    .send({
      restaurant_id: restaurant.id,
      items: [{ menu_item_id: paneer.id, quantity: 2 }],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(201)).body;

  return { order, customer, restaurant };
}

describe.skipIf(!pgAvailable)('signed payment webhook on PostgreSQL', () => {
  let dir;
  let database;
  let app;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-pay-'));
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
    app = createApp({
      prisma: database.prisma,
      tokenService: createTokenService({ secret: JWT_SECRET }),
      enableEvalActors: true,
      paymentWebhookSecret: WEBHOOK_SECRET,
      paymentWebhookToleranceSeconds: 300,
    });
  }, 20000);

  afterAll(async () => {
    await database?.close();
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('verifies raw bytes, rejects forged/stale/wrong-amount/duplicate events, and leaves order PLACED', async () => {
    const { order, customer } = await createSampleOrder(app);
    const now = Math.floor(Date.now() / 1000);

    // Deliberately include unusual whitespace to prove raw bytes are verified.
    const validRaw = `{   "id" : "evt-ok-${randomUUID()}", "type": "payment.succeeded", "data": { "order_id": "${order.id}", "amount": ${order.total} } }`;
    const validSig = signWebhook(validRaw, now);

    // Forged signature.
    const forged = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signWebhook(validRaw, now, 'wrong-secret'))
      .send(validRaw)
      .expect(401);
    expect(forged.body.error.code).toBe('INVALID_SIGNATURE');

    // Tampered whitespace with original signature.
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', validSig)
      .send(validRaw.replace('   ', ' '))
      .expect(401);

    // Stale timestamp.
    const stale = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signWebhook(validRaw, now - 301))
      .send(validRaw)
      .expect(401);
    expect(stale.body.error.code).toBe('SIGNATURE_EXPIRED');

    // Wrong amount.
    const wrongAmountRaw = JSON.stringify({
      id: `evt-amt-${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total - 1 },
    });
    const wrongAmount = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signWebhook(wrongAmountRaw, now))
      .send(wrongAmountRaw)
      .expect(400);
    expect(wrongAmount.body.error.code).toBe('PAYMENT_AMOUNT_MISMATCH');

    // Unknown order.
    const missingOrderRaw = JSON.stringify({
      id: `evt-miss-${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: randomUUID(), amount: order.total },
    });
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signWebhook(missingOrderRaw, now))
      .send(missingOrderRaw)
      .expect(404);

    // Valid signed event succeeds and leaves order PLACED.
    const ok = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', validSig)
      .send(validRaw)
      .expect(200);
    expect(ok.body).toMatchObject({
      received: true,
      order_id: order.id,
      payment_status: 'SUCCEEDED',
      order_status: 'PLACED',
    });

    // Duplicate provider event ID rejected with 409.
    const dup = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', validSig)
      .send(validRaw)
      .expect(409);
    expect(dup.body.error.code).toBe('DUPLICATE_PAYMENT_EVENT');

    // Order itself remains PLACED with payment SUCCEEDED and only 1 history entry.
    const detail = await request(app)
      .get(`/api/orders/${order.id}`)
      .set('Authorization', `Bearer ${customer.token}`)
      .expect(200);
    expect(detail.body.status).toBe('PLACED');
    expect(detail.body.payment_status).toBe('SUCCEEDED');
    expect(detail.body.history).toHaveLength(1);
    expect(await database.prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
  }, 20000);

  test('racing two distinct event IDs for the same payment commits exactly one success effect', async () => {
    const { order } = await createSampleOrder(app);
    const now = Math.floor(Date.now() / 1000);

    const rawA = JSON.stringify({
      id: `evt-race-a-${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const rawB = JSON.stringify({
      id: `evt-race-b-${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });

    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', signWebhook(rawA, now))
        .send(rawA),
      request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', signWebhook(rawB, now))
        .send(rawB),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);

    const loser = resA.status === 409 ? resA : resB;
    expect(loser.body.error.code).toBe('PAYMENT_ALREADY_SUCCEEDED');

    expect(await database.prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    const payment = await database.prisma.payment.findUnique({ where: { orderId: order.id } });
    expect(payment.status).toBe('SUCCEEDED');
    const dbOrder = await database.prisma.order.findUnique({ where: { id: order.id } });
    expect(dbOrder.status).toBe('PLACED');
  }, 20000);

  test('rejects payment for a cancelled order', async () => {
    const { order } = await createSampleOrder(app);
    await database.prisma.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });

    const raw = JSON.stringify({
      id: `evt-cancel-${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });

    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', signWebhook(raw))
      .send(raw)
      .expect(409);
    expect(res.body.error.code).toBe('ORDER_NOT_PAYABLE');
    expect(await database.prisma.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
  }, 20000);
});
