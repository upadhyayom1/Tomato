import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/infrastructure/database/prisma.js';
import {
  closeRedisClient,
  createApiRedisClient,
  createSubscriberRedisClient,
  ensureRedisConnected,
  pingRedis,
} from '../../src/infrastructure/redis/client.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';
import { reserveRiderAndCreateOffer } from '../../src/modules/dispatch/offers.js';
import { riderGeoKey, riderSeenKey, riderUpdatesChannel } from '../../src/modules/riders/keys.js';
import { createTrackingHub } from '../../src/modules/tracking/hub.js';

function hasPostgresTools() {
  return ['initdb', 'pg_ctl'].every(cmd =>
    spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0,
  );
}

const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379';
const JWT_SECRET = 'pg-sse-jwt-secret-with-at-least-32-characters';
const WEBHOOK_SECRET = 'whsec_sse_test';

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

function openSseReader(url, token) {
  const controller = new AbortController();
  const events = [];
  let buffer = '';
  let resolveWaiters = [];

  function notify() {
    const list = resolveWaiters;
    resolveWaiters = [];
    for (const fn of list) fn();
  }

  const ready = (async () => {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    if (!res.ok) return res;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let sep;
          while ((sep = buffer.indexOf('\n\n')) >= 0) {
            const rawBlock = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            if (rawBlock.startsWith(':')) continue;
            let event = 'message';
            let data = '';
            for (const line of rawBlock.split('\n')) {
              if (line.startsWith('event: ')) event = line.slice(7);
              else if (line.startsWith('data: ')) data = line.slice(6);
            }
            if (data) {
              events.push({ event, data: JSON.parse(data) });
              notify();
            }
          }
        }
      } catch {
        // Expected on AbortController cancel.
      } finally {
        notify();
      }
    })();

    return res;
  })();

  return {
    ready,
    events,
    close: () => controller.abort(),
    async waitFor(predicate, timeoutMs = 4000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate(events)) return;
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 100);
          resolveWaiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      throw new Error(`Timed out waiting for SSE event; saw: ${JSON.stringify(events)}`);
    },
  };
}

function signWebhook(raw) {
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', WEBHOOK_SECRET).update(`${t}.`).update(raw).digest('hex');
  return `t=${t},v1=${v1}`;
}

describe.skipIf(!available)('customer SSE tracking on PostgreSQL + Redis', () => {
  const city = `sse-${randomUUID()}`;
  let dir;
  let database;
  let redis;
  let subscriber;
  let trackingHub;
  let server;
  let baseUrl;

  async function createOrderFlow() {
    const actors = await (await fetch(`${baseUrl}/api/eval/actors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ riders: 1, restaurants: 1, customers: 1, near: { lat: 28.61, lng: 77.21 }, rider_capacity: 1 }),
    })).json();
    const customer = actors.customers[0];
    const restaurant = actors.restaurants[0];
    const rider = actors.riders[0];
    const menu = await (await fetch(`${baseUrl}/api/restaurants/${restaurant.id}/menu`)).json();

    const order = await (await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customer.token}`,
        'Idempotency-Key': `sse-${randomUUID()}`,
      },
      body: JSON.stringify({
        restaurant_id: restaurant.id,
        items: [{ menu_item_id: menu.items[0].id, quantity: 1 }],
        dropoff: { lat: 28.62, lng: 77.22 },
      }),
    })).json();

    const rawPay = JSON.stringify({
      id: `evt-${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': signWebhook(rawPay) },
      body: rawPay,
    });

    return { order, customer, restaurant, rider };
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tomato-m18-'));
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
    subscriber = createSubscriberRedisClient(REDIS_URL);
    await Promise.all([ensureRedisConnected(redis), ensureRedisConnected(subscriber)]);
    trackingHub = createTrackingHub({ subscriber, city });

    const app = createApp({
      prisma: database.prisma,
      redis,
      trackingHub,
      city,
      heartbeatMs: 5000,
      tokenService: createTokenService({ secret: JWT_SECRET }),
      enableEvalActors: true,
      paymentWebhookSecret: WEBHOOK_SECRET,
    });

    server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }, 20000);

  afterAll(async () => {
    await new Promise(resolve => server?.close(() => resolve()));
    await trackingHub?.close();
    await closeRedisClient(subscriber);
    if (redis) {
      await redis.del(riderGeoKey(city), riderSeenKey(city));
      await closeRedisClient(redis);
    }
    await database?.close();
    if (dir) {
      spawnSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('isolates two customers, discards stale locations, recovers on reconnect, stops after delivery, and cleans listeners', async () => {
    const a = await createOrderFlow();
    const b = await createOrderFlow();

    // Auth checks happen before SSE headers.
    expect((await fetch(`${baseUrl}/api/orders/${a.order.id}/track`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/orders/${a.order.id}/track`, {
      headers: { Authorization: `Bearer ${b.customer.token}` },
    })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/orders/${a.order.id}/track`, {
      headers: { Authorization: `Bearer ${a.rider.token}` },
    })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/orders/${randomUUID()}/track`, {
      headers: { Authorization: `Bearer ${a.customer.token}` },
    })).status).toBe(404);

    // Connect both customers simultaneously.
    const streamA = openSseReader(`${baseUrl}/api/orders/${a.order.id}/track`, a.customer.token);
    const streamB = openSseReader(`${baseUrl}/api/orders/${b.order.id}/track`, b.customer.token);
    await Promise.all([streamA.ready, streamB.ready]);
    await streamA.waitFor(ev => ev.some(e => e.event === 'order_status' && e.data.status === 'PLACED'));
    await streamB.waitFor(ev => ev.some(e => e.event === 'order_status' && e.data.status === 'PLACED'));

    // Advance Order A to ACCEPTED -> READY and assign rider A.
    for (const status of ['ACCEPTED', 'READY']) {
      await fetch(`${baseUrl}/api/orders/${a.order.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.restaurant.token}` },
        body: JSON.stringify({ status }),
      });
    }
    const { offer } = await reserveRiderAndCreateOffer({
      prisma: database.prisma,
      orderId: a.order.id,
      riderId: a.rider.id,
    });
    await fetch(`${baseUrl}/api/riders/${a.rider.id}/offers/${offer.id}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${a.rider.token}` },
    });

    await streamA.waitFor(ev => ev.some(e => e.event === 'order_status' && e.data.status === 'READY'));

    // Rider A pings -> Stream A receives rider_location with ETA; Stream B sees nothing from A!
    await fetch(`${baseUrl}/api/riders/${a.rider.id}/location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.rider.token}` },
      body: JSON.stringify({ lat: 28.6105, lng: 77.2105 }),
    });
    await streamA.waitFor(ev => ev.some(e => e.event === 'rider_location' && e.data.eta_seconds > 0));
    expect(streamB.events.every(e => e.data.order_id === b.order.id)).toBe(true);

    // Older out-of-order observation must be ignored.
    const beforeStaleCount = streamA.events.filter(e => e.event === 'rider_location').length;
    await redis.publish(riderUpdatesChannel(city), JSON.stringify({
      rider_id: a.rider.id,
      lat: 28.70,
      lng: 77.70,
      observed_at_ms: Date.now() - 30_000,
    }));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(streamA.events.filter(e => e.event === 'rider_location')).toHaveLength(beforeStaleCount);

    // Disconnect A, transition to PICKED_UP (missed event), reconnect A -> receives authoritative PICKED_UP snapshot!
    streamA.close();
    await new Promise(resolve => setTimeout(resolve, 100));
    await fetch(`${baseUrl}/api/orders/${a.order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.rider.token}` },
      body: JSON.stringify({ status: 'PICKED_UP' }),
    });

    const reconnectA = openSseReader(`${baseUrl}/api/orders/${a.order.id}/track`, a.customer.token);
    await reconnectA.ready;
    await reconnectA.waitFor(ev =>
      ev.some(e => e.event === 'order_status' && e.data.status === 'PICKED_UP')
      && ev.some(e => e.event === 'rider_location'),
    );

    // Complete order A -> emits DELIVERED, stops sharing coordinates, and cleans up listeners!
    await fetch(`${baseUrl}/api/orders/${a.order.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.rider.token}` },
      body: JSON.stringify({ status: 'DELIVERED' }),
    });
    await reconnectA.waitFor(ev => ev.some(e => e.event === 'order_status' && e.data.status === 'DELIVERED'));

    streamB.close();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(trackingHub.listenerCounts()).toEqual({ orders: 0, riders: 0 });
  }, 20000);
});
