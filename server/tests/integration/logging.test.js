import { spawnSync } from 'node:child_process';
import request from 'supertest';
import { afterEach, expect, test, vi } from 'vitest';
import { app } from '../../src/app.js';
import { classifyErrorCode, log } from '../../src/logger.js';
import { handleError } from '../../src/middleware/errors.js';

afterEach(() => vi.restoreAllMocks());

test('one safe warning correlates a rejected request with its response', async () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const res = await request(app).post('/unknown?key=private')
    .set('Authorization', 'Bearer private').type('json').send('{"private":').expect(400);
  expect(output).toHaveBeenCalledTimes(1);
  expect(JSON.parse(output.mock.calls[0][0])).toEqual({
    time: expect.any(String), level: 'warn', event: 'http.request_failed',
    method: 'POST', code: 'INVALID_JSON', status: 400, request_id: res.body.error.request_id,
  });
});

test('unexpected exceptions do not disclose their messages', () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const res = { req: { method: 'GET' }, locals: { requestId: 'abc' },
    status: vi.fn().mockReturnThis(), json: vi.fn() };
  handleError(new Error('private'), res.req, res);
  expect(JSON.parse(output.mock.calls[0][0])).toMatchObject({ level: 'error', status: 500 });
  expect(output.mock.calls[0][0]).not.toContain('private');
  expect(JSON.stringify(res.json.mock.calls)).not.toContain('private');
});

test('classifyErrorCode maps known codes and hides arbitrary exception text', () => {
  expect(classifyErrorCode({ code: 'ECONNREFUSED', message: 'secret' }, 'FALLBACK')).toBe('CONNECTION_REFUSED');
  expect(classifyErrorCode({ code: '08006', message: 'secret' }, 'FALLBACK')).toBe('DATABASE_CONNECTION_ERROR');
  expect(classifyErrorCode({ code: 'ARBITRARY_SECRET', message: 'password=123' }, 'FALLBACK')).toBe('FALLBACK');
  expect(classifyErrorCode(new Error('WRONGPASS invalid username-password pair'), 'FALLBACK')).toBe('REDIS_AUTH_FAILED');
});

test('workerError emits only allowlisted job correlation fields', () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  log.workerError('worker.job_failed', {
    queue: 'system-check',
    jobId: 'job-1',
    attempt: 2,
    durationMs: 42,
    code: 'DATABASE_UNAVAILABLE',
    token: 'private',
    body: 'private',
  });
  expect(output).toHaveBeenCalledTimes(1);
  expect(JSON.parse(output.mock.calls[0][0])).toEqual({
    time: expect.any(String),
    level: 'error',
    event: 'worker.job_failed',
    queue: 'system-check',
    role: 'worker',
    job_id: 'job-1',
    attempt: 2,
    duration_ms: 42,
    code: 'DATABASE_UNAVAILABLE',
  });
  expect(output.mock.calls[0][0]).not.toContain('private');
});

test('invalid startup configuration produces a safe log and nonzero exit', () => {
  const result = spawnSync(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: 'private' }, encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr)).toMatchObject({ level: 'error', code: 'INVALID_PORT' });
  expect(result.stderr).not.toContain('private');
});

test('missing DATABASE_URL fails API startup with a safe log', () => {
  const result = spawnSync(process.execPath, ['src/server.js'], {
    env: {
      PATH: process.env.PATH,
      PORT: '3000',
      REDIS_URL: 'redis://default:private@127.0.0.1:6379',
      JWT_SECRET: 'a-very-long-test-jwt-secret-of-32-plus-chars',
      PAYMENT_WEBHOOK_SECRET: 'webhook-private-secret',
    },
    encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr)).toMatchObject({ level: 'error', code: 'INVALID_DATABASE_URL' });
  expect(result.stderr).not.toContain('private');
});

test('short JWT_SECRET fails API startup with a safe log', () => {
  const result = spawnSync(process.execPath, ['src/server.js'], {
    env: {
      PATH: process.env.PATH,
      PORT: '3000',
      DATABASE_URL: 'postgresql://user:dbsecret@localhost:5432/tomato',
      REDIS_URL: 'redis://default:redissecret@127.0.0.1:6379',
      JWT_SECRET: 'short-jwt-secret',
      PAYMENT_WEBHOOK_SECRET: 'webhook-private-secret',
    },
    encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr)).toMatchObject({ level: 'error', code: 'INVALID_JWT_SECRET' });
  expect(result.stderr).not.toContain('short-jwt-secret');
  expect(result.stderr).not.toContain('dbsecret');
  expect(result.stderr).not.toContain('redissecret');
});

test('missing PAYMENT_WEBHOOK_SECRET fails API startup with a safe log', () => {
  const result = spawnSync(process.execPath, ['src/server.js'], {
    env: {
      PATH: process.env.PATH,
      PORT: '3000',
      DATABASE_URL: 'postgresql://user:dbsecret@localhost:5432/tomato',
      REDIS_URL: 'redis://default:redissecret@127.0.0.1:6379',
      JWT_SECRET: 'a-very-long-test-jwt-secret-of-32-plus-chars',
    },
    encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr)).toMatchObject({ level: 'error', code: 'INVALID_PAYMENT_WEBHOOK_SECRET' });
  expect(result.stderr).not.toContain('dbsecret');
  expect(result.stderr).not.toContain('redissecret');
});

test('invalid worker REDIS_URL fails safely without disclosing credentials', () => {
  const result = spawnSync(process.execPath, ['src/worker.js'], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:dbsecret@localhost:5432/tomato',
      REDIS_URL: 'redis://default:redissecret@redis.example.com:6379',
    },
    encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr)).toMatchObject({ level: 'error', role: 'worker', code: 'INVALID_REDIS_URL' });
  expect(result.stderr).not.toContain('dbsecret');
  expect(result.stderr).not.toContain('redissecret');
});
