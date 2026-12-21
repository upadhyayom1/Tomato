import request from 'supertest';
import { expect, test } from 'vitest';
import { app } from '../../src/app.js';

test('health returns a new request ID for each call', async () => {
  const first = await request(app).get('/health').expect(200, { status: 'ok' });
  const second = await request(app).get('/health').expect(200);
  expect(first.headers['x-request-id']).toBeTruthy();
  expect(first.headers['x-request-id']).not.toBe(second.headers['x-request-id']);
});

test('Swagger UI loads the tracked API contract', async () => {
  await request(app).get('/docs').redirects(1).expect(200, /swagger-ui/);
  await request(app).get('/docs/swagger-ui-init.js').expect(200, /Tomato Live/);
  const { body } = await request(app).get('/openapi.json').expect(200);
  expect(body.paths['/health'].get.responses['200']).toBeDefined();
});

test('unknown routes return a correlated API error', async () => {
  const res = await request(app).get('/unknown').expect(404);
  expect(res.body).toEqual({
    error: { code: 'NOT_FOUND', message: 'Route not found', request_id: res.headers['x-request-id'] },
  });
});

test('invalid JSON never echoes submitted secrets or a stack trace', async () => {
  const res = await request(app).post('/unknown').type('json').send('{"secret":"private"').expect(400);
  expect(res.body).toEqual({
    error: { code: 'INVALID_JSON', message: 'Malformed JSON body', request_id: res.headers['x-request-id'] },
  });
});

test('webhook bypasses JSON parsing and has no handler until module 08', async () => {
  await request(app).post('/api/payments/webhook').type('json').send('{').expect(404);
});

test('oversized requests have a safe JSON response', async () => {
  const res = await request(app).post('/unknown').type('json').send('x'.repeat(110000)).expect(413);
  expect(res.body.error.code).toBe('BODY_TOO_LARGE');
});
