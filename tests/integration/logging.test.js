import { spawnSync } from 'node:child_process';
import request from 'supertest';
import { afterEach, expect, test, vi } from 'vitest';
import { app } from '../../src/app.js';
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

test('invalid startup configuration produces a safe log and nonzero exit', () => {
  const result = spawnSync(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: 'private' }, encoding: 'utf8',
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stderr)).toMatchObject({ level: 'error', code: 'INVALID_PORT' });
  expect(result.stderr).not.toContain('private');
});
