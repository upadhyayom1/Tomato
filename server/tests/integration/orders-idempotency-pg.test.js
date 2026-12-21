import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { userInfo } from 'node:os';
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
const SECRET = 'pg-idempotency-test-secret-with-32-plus-chars';

describe.skipIf(!pgAvailable)('concurrent order creation retries on PostgreSQL', () => {
  let dir;
  let database;
  let app;
  let directUrl;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-idem-'));
    execFileSync('initdb', ['-D', join(dir, 'data'), '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'], {
      stdio: 'ignore',
    });
    execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-l', join(dir, 'log'), '-o', `-k ${dir} -c listen_addresses=''`, '-w', 'start'], {
      stdio: 'ignore',
    });

    const user = userInfo().username;
    directUrl = `postgresql://${user}@localhost/postgres?host=${dir}`;
    execFileSync('npm', ['run', 'db:migrate'], {
      env: { ...process.env, DIRECT_URL: directUrl },
      stdio: 'ignore',
    });

    database = createDatabase({ connectionString: directUrl, poolMax: 10 });
    const tokenService = createTokenService({ secret: SECRET });
    app = createApp({
      prisma: database.prisma,
      tokenService,
      enableEvalActors: true,
    });
  }, 20000);

  afterAll(async () => {
    await database?.close();
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('50 simultaneous identical requests produce one order, one history row, and one returned ID', async () => {
    const actorsRes = await request(app)
      .post('/api/eval/actors')
      .send({
        riders: 0,
        restaurants: 1,
        customers: 2,
        near: { lat: 28.61, lng: 77.21 },
      })
      .expect(201);

    const [customerA, customerB] = actorsRes.body.customers;
    const [restaurant] = actorsRes.body.restaurants;
    const menuRes = await request(app).get(`/api/restaurants/${restaurant.id}/menu`).expect(200);
    const [item1, item2] = menuRes.body.items;

    const payload = {
      restaurant_id: restaurant.id,
      items: [
        { menu_item_id: item1.id, quantity: 1 },
        { menu_item_id: item2.id, quantity: 2 },
      ],
      dropoff: { lat: 28.62, lng: 77.22 },
    };

    const responses = await Promise.all(
      Array.from({ length: 50 }, () =>
        request(app)
          .post('/api/orders')
          .set('Authorization', `Bearer ${customerA.token}`)
          .set('Idempotency-Key', 'race-key-50')
          .send(payload),
      ),
    );

    const statuses = new Set(responses.map(res => res.status));
    expect(statuses).toEqual(new Set([201]));

    const returnedIds = new Set(responses.map(res => res.body.id));
    expect(returnedIds.size).toBe(1);
    const winningOrder = responses[0].body;

    for (const res of responses) {
      expect(res.body).toEqual(winningOrder);
    }

    const orderCount = await database.prisma.order.count();
    const historyCount = await database.prisma.statusChange.count({ where: { orderId: winningOrder.id } });
    const paymentCount = await database.prisma.payment.count({ where: { orderId: winningOrder.id } });
    const itemCount = await database.prisma.orderItem.count({ where: { orderId: winningOrder.id } });
    const idemCount = await database.prisma.idempotencyRecord.count();
    expect({ orderCount, historyCount, paymentCount, itemCount, idemCount }).toEqual({
      orderCount: 1,
      historyCount: 1,
      paymentCount: 1,
      itemCount: 2,
      idemCount: 1,
    });

    // Advance order status and mutate menu price; retry still replays original creation response.
    await database.prisma.order.update({
      where: { id: winningOrder.id },
      data: { status: 'READY' },
    });
    await database.prisma.menuItem.update({
      where: { id: item1.id },
      data: { price: 88888 },
    });

    const retryAfterMove = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerA.token}`)
      .set('Idempotency-Key', 'race-key-50')
      .send(payload)
      .expect(201);
    expect(retryAfterMove.headers['idempotency-replayed']).toBe('true');
    expect(retryAfterMove.body).toEqual(winningOrder);
    expect(retryAfterMove.body.status).toBe('PLACED');

    // Different payload under the same key returns 409.
    const changedRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerA.token}`)
      .set('Idempotency-Key', 'race-key-50')
      .send({
        ...payload,
        items: [{ menu_item_id: item1.id, quantity: 3 }],
      })
      .expect(409);
    expect(changedRes.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // Customer B can reuse the exact same key independently.
    const otherCustomerRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerB.token}`)
      .set('Idempotency-Key', 'race-key-50')
      .send(payload)
      .expect(201);
    expect(otherCustomerRes.body.id).not.toBe(winningOrder.id);
    expect(await database.prisma.order.count()).toBe(2);
  }, 20000);
});
