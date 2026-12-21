import request from 'supertest';
import { afterEach, expect, test, vi } from 'vitest';
import { app as defaultApp, createApp } from '../../src/app.js';
import { createReadinessCheck } from '../../src/infrastructure/readiness.js';

afterEach(() => vi.restoreAllMocks());

test('default app reports readiness unconfigured with correlated error', async () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const res = await request(defaultApp).get('/ready').expect(503);
  expect(res.body).toEqual({
    status: 'not_ready',
    dependencies: { database: 'unconfigured', redis: 'unconfigured' },
    error: {
      code: 'READINESS_NOT_CONFIGURED',
      message: 'Readiness checks are not configured',
      request_id: res.headers['x-request-id'],
    },
  });
  expect(output).toHaveBeenCalledTimes(1);
  expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({
    level: 'error',
    event: 'http.request_failed',
    status: 503,
    code: 'READINESS_NOT_CONFIGURED',
    request_id: res.headers['x-request-id'],
  });
});

test('readiness returns 200 when PostgreSQL and Redis are reachable', async () => {
  const app = createApp({
    readinessCheck: createReadinessCheck({
      database: { ping: async () => true },
      redis: {},
      redisPing: async () => true,
    }),
  });

  await request(app).get('/health').expect(200, { status: 'ok' });
  await request(app).get('/ready').expect(200, {
    status: 'ready',
    dependencies: { database: 'ok', redis: 'ok' },
  });
});

test.each([
  {
    name: 'database down',
    dbPing: async () => { throw new Error('db-secret'); },
    redisPing: async () => true,
    code: 'DATABASE_UNAVAILABLE',
    dependencies: { database: 'down', redis: 'ok' },
  },
  {
    name: 'redis down',
    dbPing: async () => true,
    redisPing: async () => { throw new Error('redis-secret'); },
    code: 'REDIS_UNAVAILABLE',
    dependencies: { database: 'ok', redis: 'down' },
  },
  {
    name: 'both down',
    dbPing: async () => { throw new Error('db-secret'); },
    redisPing: async () => { throw new Error('redis-secret'); },
    code: 'DEPENDENCY_UNAVAILABLE',
    dependencies: { database: 'down', redis: 'down' },
  },
])('readiness reports $name safely and keeps health alive', async ({ dbPing, redisPing, code, dependencies }) => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = createApp({
    readinessCheck: createReadinessCheck({
      database: { ping: dbPing },
      redis: {},
      redisPing,
    }),
  });

  await request(app).get('/health').expect(200, { status: 'ok' });
  const res = await request(app).get('/ready').expect(503);

  expect(res.body).toEqual({
    status: 'not_ready',
    dependencies,
    error: {
      code,
      message: 'One or more required dependencies are unavailable',
      request_id: res.headers['x-request-id'],
    },
  });
  expect(JSON.stringify(res.body)).not.toContain('secret');
  expect(output).toHaveBeenCalledTimes(1);
  expect(output.mock.calls[0][0]).not.toContain('secret');
  expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({
    level: 'error',
    event: 'http.request_failed',
    status: 503,
    code,
    request_id: res.headers['x-request-id'],
  });
});

test('OpenAPI documents GET /ready', async () => {
  const { body } = await request(defaultApp).get('/openapi.json').expect(200);
  expect(body.paths['/ready'].get.responses['200']).toBeDefined();
  expect(body.paths['/ready'].get.responses['503']).toBeDefined();
});
