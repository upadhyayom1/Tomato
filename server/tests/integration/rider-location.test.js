import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import {
  closeRedisClient,
  createApiRedisClient,
  createSubscriberRedisClient,
  ensureRedisConnected,
  pingRedis,
} from '../../src/infrastructure/redis/client.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';
import {
  REDIS_GEO_MAX_LAT,
  riderGeoKey,
  riderSeenKey,
  riderUpdatesChannel,
} from '../../src/modules/riders/keys.js';
import {
  cleanupStaleRiders,
  findNearbyOnlineRiders,
  getRiderLocation,
  updateRiderLocation,
} from '../../src/modules/riders/locationIndex.js';

const REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379';
const JWT_SECRET = 'riders-location-test-jwt-secret-32-plus-chars';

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

const redisAvailable = await canReachRedis();

describe.skipIf(!redisAvailable)('live rider location index on Redis', () => {
  const citiesToClean = [];

  function newCity() {
    const city = `test-${randomUUID()}`;
    citiesToClean.push(city);
    return city;
  }

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    const redis = createApiRedisClient(REDIS_URL);
    try {
      await ensureRedisConnected(redis);
      for (const city of citiesToClean) {
        await redis.del(riderGeoKey(city), riderSeenKey(city));
      }
    } finally {
      await closeRedisClient(redis);
    }
  });

  test('enforces rider self-auth, handles boundary coordinates, publishes updates, and maps Redis outage to 503', async () => {
    const city = newCity();
    const redis = createApiRedisClient(REDIS_URL);
    const subscriber = createSubscriberRedisClient(REDIS_URL);
    const tokenService = createTokenService({ secret: JWT_SECRET });
    const app = createApp({ redis, tokenService, city });

    const riderA = randomUUID();
    const riderB = randomUUID();
    const customerId = randomUUID();

    const riderAToken = await tokenService.issueToken({ userId: riderA, role: ROLES.RIDER });
    const riderBToken = await tokenService.issueToken({ userId: riderB, role: ROLES.RIDER });
    const customerToken = await tokenService.issueToken({ userId: customerId, role: ROLES.CUSTOMER });

    try {
      await Promise.all([ensureRedisConnected(redis), ensureRedisConnected(subscriber)]);

      await request(app).post(`/api/riders/${riderA}/location`).send({ lat: 28.61, lng: 77.21 }).expect(401);
      await request(app)
        .post(`/api/riders/${riderA}/location`)
        .set('Authorization', `Bearer ${riderBToken}`)
        .send({ lat: 28.61, lng: 77.21 })
        .expect(403);
      await request(app)
        .post(`/api/riders/${riderA}/location`)
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ lat: 28.61, lng: 77.21 })
        .expect(403);
      await request(app)
        .post(`/api/riders/${riderA}/location`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ lat: 90, lng: 77.21 })
        .expect(400);

      // Subscribe before pinging to verify atomic Pub/Sub broadcast.
      const received = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('pubsub timeout')), 2000);
        subscriber.once('message', (channel, payload) => {
          clearTimeout(timer);
          resolve({ channel, payload: JSON.parse(payload) });
        });
      });
      await subscriber.subscribe(riderUpdatesChannel(city));

      const pingRes = await request(app)
        .post(`/api/riders/${riderA}/location`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ lat: 28.61, lng: 77.21 })
        .expect(200);

      expect(pingRes.body).toMatchObject({
        rider_id: riderA,
        status: 'online',
        observed_at: expect.any(String),
        online_window_seconds: 60,
      });

      await expect(received).resolves.toMatchObject({
        channel: riderUpdatesChannel(city),
        payload: {
          rider_id: riderA,
          lat: 28.61,
          lng: 77.21,
          observed_at_ms: expect.any(Number),
        },
      });

      // Exact Redis GEO boundary coordinates must succeed.
      await request(app)
        .post(`/api/riders/${riderA}/location`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ lat: REDIS_GEO_MAX_LAT, lng: 180 })
        .expect(200);
      await request(app)
        .post(`/api/riders/${riderA}/location`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ lat: -REDIS_GEO_MAX_LAT, lng: -180 })
        .expect(200);

      // Disconnected Redis returns 503 safely.
      await closeRedisClient(redis);
      const downRes = await request(app)
        .post(`/api/riders/${riderA}/location`)
        .set('Authorization', `Bearer ${riderAToken}`)
        .send({ lat: 28.61, lng: 77.21 })
        .expect(503);
      expect(downRes.body.error.code).toBe('REDIS_UNAVAILABLE');
    } finally {
      await Promise.allSettled([closeRedisClient(subscriber), closeRedisClient(redis)]);
    }
  });

  test('orders nearest riders deterministically, enforces 59s vs 60s silence, reconnects, and survives concurrent cleanup', async () => {
    const city = newCity();
    const redis = createApiRedisClient(REDIS_URL);

    try {
      await ensureRedisConnected(redis);
      const nowMs = 1_700_000_000_000;

      const nearId = '00000000-0000-4000-8000-000000000010';
      const tieB = '00000000-0000-4000-8000-000000000030';
      const tieA = '00000000-0000-4000-8000-000000000020';
      const edgeOnline = '00000000-0000-4000-8000-000000000040';
      const edgeStale = '00000000-0000-4000-8000-000000000050';

      // Restaurant pickup at (28.6100, 77.2100).
      await updateRiderLocation(redis, { city, riderId: nearId, lat: 28.6105, lng: 77.2100, observedAtMs: nowMs - 1000 });
      await updateRiderLocation(redis, { city, riderId: tieB, lat: 28.6150, lng: 77.2100, observedAtMs: nowMs - 2000 });
      await updateRiderLocation(redis, { city, riderId: tieA, lat: 28.6150, lng: 77.2100, observedAtMs: nowMs - 2000 });
      await updateRiderLocation(redis, { city, riderId: edgeOnline, lat: 28.6120, lng: 77.2100, observedAtMs: nowMs - 59_000 });
      await updateRiderLocation(redis, { city, riderId: edgeStale, lat: 28.6101, lng: 77.2100, observedAtMs: nowMs - 60_000 });

      const found = await findNearbyOnlineRiders(redis, {
        city,
        lat: 28.6100,
        lng: 77.2100,
        radiusMeters: 2000,
        nowMs,
      });

      // edgeStale is closer than nearId but 60s old -> excluded even before cleanup.
      expect(found.map(r => r.riderId)).toEqual([nearId, edgeOnline, tieA, tieB]);

      const staleInfo = await getRiderLocation(redis, { city, riderId: edgeStale, nowMs });
      const onlineInfo = await getRiderLocation(redis, { city, riderId: edgeOnline, nowMs });
      expect(staleInfo.fresh).toBe(false);
      expect(onlineInfo.fresh).toBe(true);

      // Cleanup removes ONLY edgeStale from both sets.
      const removed = await cleanupStaleRiders(redis, { city, nowMs });
      expect(removed).toBe(1);
      expect(await redis.zscore(riderSeenKey(city), edgeStale)).toBeNull();
      expect(await redis.zscore(riderGeoKey(city), edgeStale)).toBeNull();
      expect(await redis.zscore(riderSeenKey(city), edgeOnline)).not.toBeNull();

      // Reconnecting stale rider reappears immediately with fresh age.
      await updateRiderLocation(redis, { city, riderId: edgeStale, lat: 28.6101, lng: 77.2100, observedAtMs: nowMs });
      const afterReconnect = await findNearbyOnlineRiders(redis, {
        city,
        lat: 28.6100,
        lng: 77.2100,
        radiusMeters: 2000,
        nowMs,
      });
      expect(afterReconnect[0].riderId).toBe(edgeStale);

      // Concurrent fresh pings alongside cleanup never drop fresh riders.
      const freshRiders = Array.from({ length: 20 }, (_, i) => `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`);
      await Promise.all([
        ...freshRiders.map(id =>
          updateRiderLocation(redis, { city, riderId: id, lat: 28.61, lng: 77.21, observedAtMs: nowMs }),
        ),
        cleanupStaleRiders(redis, { city, nowMs }),
        cleanupStaleRiders(redis, { city, nowMs }),
      ]);
      const seenCount = await redis.zcard(riderSeenKey(city));
      expect(seenCount).toBe(5 + freshRiders.length);
    } finally {
      await closeRedisClient(redis);
    }
  });

  test('measures 100 concurrent rider pings (5-second cadence cohort) cleanly', async () => {
    const city = newCity();
    const redis = createApiRedisClient(REDIS_URL);
    const tokenService = createTokenService({ secret: JWT_SECRET });
    const app = createApp({ redis, tokenService, city });

    try {
      await ensureRedisConnected(redis);
      const riders = await Promise.all(
        Array.from({ length: 100 }, async () => {
          const id = randomUUID();
          const token = await tokenService.issueToken({ userId: id, role: ROLES.RIDER });
          return { id, token };
        }),
      );

      const started = performance.now();
      const latencies = await Promise.all(
        riders.map(async (rider, i) => {
          const t0 = performance.now();
          await request(app)
            .post(`/api/riders/${rider.id}/location`)
            .set('Authorization', `Bearer ${rider.token}`)
            .send({ lat: 28.61 + (i % 10) * 0.0002, lng: 77.21 + Math.floor(i / 10) * 0.0002 })
            .expect(200);
          return performance.now() - t0;
        }),
      );
      const totalMs = Math.round(performance.now() - started);
      latencies.sort((a, b) => a - b);
      const p50 = Number(latencies[49].toFixed(1));
      const p95 = Number(latencies[94].toFixed(1));

      console.log(JSON.stringify({ metric: 'm10_100_rider_pings', total_ms: totalMs, p50_ms: p50, p95_ms: p95 }));

      const online = await findNearbyOnlineRiders(redis, {
        city,
        lat: 28.61,
        lng: 77.21,
        radiusMeters: 2000,
        count: 120,
      });
      expect(online).toHaveLength(100);
    } finally {
      await closeRedisClient(redis);
    }
  });
});
