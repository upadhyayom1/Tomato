import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request, streamOrder } from '../src/api.js';

test('order tracking joins split SSE frames and skips heartbeats', async (t) => {
  const chunks = [
    ': heartbeat\n\ndata: {"sta',
    'tus":"READY"}\r\n\r',
    '\ndata: {"eta_seconds":50}\n\n',
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/orders/order/track');
    assert.equal(options.headers.Authorization, 'Bearer example');
    return new Response(
      new ReadableStream({
        start(c) {
          for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
          c.close();
        },
      }),
    );
  });
  const events = [];
  await streamOrder('order', 'example', new AbortController().signal, (e) => events.push(e));
  assert.deepEqual(events, [{ status: 'READY' }, { eta_seconds: 50 }]);
});
test('checkout preserves idempotency key and surfaces API errors', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/orders');
    assert.equal(options.headers['Idempotency-Key'], 'attempt');
    assert.equal(options.method, 'POST');
    return Response.json({ error: { message: 'Invalid quantity' } }, { status: 400 });
  });
  await assert.rejects(
    request('/orders', 'example', { items: [] }, { 'Idempotency-Key': 'attempt' }),
    /Invalid quantity/,
  );
});
