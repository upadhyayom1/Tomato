import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Redis from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseTrustProxy } from '../../src/middleware/rateLimit.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';

const hasRedis = spawnSync('which', ['redis-server'], { stdio: 'ignore' }).status === 0;
const JWT_SECRET = 'rate-limit-test-secret-with-at-least-32-chars';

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

describe('trust proxy parser', () => {
  test('accepts false, bounded hop counts, and named subnets while rejecting unsafe values', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('loopback')).toBe('loopback');
    expect(() => parseTrustProxy('true')).toThrow();
    expect(() => parseTrustProxy('99')).toThrow();
    expect(() => parseTrustProxy('0.0.0.0/0')).toThrow();
  });
});

describe.skipIf(!hasRedis)('distributed Redis rate limiting across two API instances', () => {
  let redisDir;
  let redisProc;
  let redis;
  let tokenService;

  beforeAll(async () => {
    redisDir = mkdtempSync(join(tmpdir(), 'tomato-m23-redis-'));
    const sock = join(redisDir, 'redis.sock');
    redisProc = spawn('redis-server', ['--port', '0', '--unixsocket', sock, '--unixsocketperm', '700', '--save', '', '--appendonly', 'no'], {
      stdio: 'ignore',
    });
    redis = new Redis({ path: sock, maxRetriesPerRequest: 2 });
    await waitForRedis(redis);
    tokenService = createTokenService({ secret: JWT_SECRET });
  });

  afterAll(async () => {
    await redis?.quit().catch(() => {});
    redisProc?.kill('SIGTERM');
    if (redisDir) rmSync(redisDir, { recursive: true, force: true });
  });

  test('shares actor quota across two app instances, returns 429 with Retry-After, and recovers', async () => {
    const riderId = randomUUID();
    const otherRiderId = randomUUID();
    const riderToken = await tokenService.issueToken({ userId: riderId, role: ROLES.RIDER });
    const otherToken = await tokenService.issueToken({ userId: otherRiderId, role: ROLES.RIDER });

    const policies = {
      'riders.location': { limit: 3, windowMs: 350, scope: 'actor', failMode: 'open' },
    };
    const keyPrefix = `rl-test-${randomUUID().slice(0, 8)}`;

    const appA = createApp({ redis, tokenService, rateLimitPolicies: policies, rateLimitKeyPrefix: keyPrefix });
    const appB = createApp({ redis, tokenService, rateLimitPolicies: policies, rateLimitKeyPrefix: keyPrefix });

    const r1 = await request(appA)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 28.61, lng: 77.21 });
    const r2 = await request(appB)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 28.61, lng: 77.21 });
    const r3 = await request(appA)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 28.61, lng: 77.21 });
    const r4 = await request(appB)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 28.61, lng: 77.21 });

    expect([r1.status, r2.status, r3.status, r4.status]).toEqual([200, 200, 200, 429]);
    expect(r4.headers['retry-after']).toBeDefined();
    expect(Number(r4.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(r4.body).toMatchObject({
      error: {
        code: 'RATE_LIMITED',
        request_id: r4.headers['x-request-id'],
      },
    });

    // Different authenticated actor has an independent quota.
    const otherRes = await request(appB)
      .post(`/api/riders/${otherRiderId}/location`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ lat: 28.61, lng: 77.21 });
    expect(otherRes.status).toBe(200);

    // Wait for fixed window expiration and confirm recovery.
    await new Promise(resolve => setTimeout(resolve, 420));
    const recovered = await request(appA)
      .post(`/api/riders/${riderId}/location`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ lat: 28.61, lng: 77.21 });
    expect(recovered.status).toBe(200);
  });

  test('fails closed on eval actors and fails open on order reads when Redis rate limiter errors', async () => {
    const brokenRedis = {
      eval: async () => {
        throw new Error('Connection is closed');
      },
    };
    const fakePrisma = {
      restaurant: {
        findUnique: async () => ({
          id: randomUUID(),
          menu: [{ id: randomUUID(), name: 'Paneer Bowl', price: 25000 }],
        }),
      },
    };

    const app = createApp({
      prisma: fakePrisma,
      redis: brokenRedis,
      tokenService,
      enableEvalActors: true,
    });

    const evalRes = await request(app)
      .post('/api/eval/actors')
      .send({ riders: 1, restaurants: 1, customers: 1, near: { lat: 28.61, lng: 77.21 } });
    expect(evalRes.status).toBe(503);
    expect(evalRes.body.error.code).toBe('REDIS_UNAVAILABLE');

    const menuRes = await request(app).get(`/api/restaurants/${randomUUID()}/menu`);
    expect(menuRes.status).toBe(200);
  });
});
