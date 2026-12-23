import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiRequest, tomatoApi } from '../src/services/api.ts';
import { subscribeAuthenticatedSSE } from '../src/services/sse.ts';

test('checkout preserves the retry key and nested error message', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, '/api/orders');
    assert.equal(opts.headers['Idempotency-Key'], 'test-key');
    return Response.json({ error: { message: 'Invalid quantity' } }, { status: 400 });
  });
  await assert.rejects(
    apiRequest('/orders', { method: 'POST', body: {}, idempotencyKey: 'test-key' }),
    /Invalid quantity/,
  );
});
test('support sends snake case order ID and customer auth', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, '/api/support/ask');
    assert.equal(opts.headers.Authorization, 'Bearer test');
    assert.equal(JSON.parse(opts.body).order_id, 'abc');
    return Response.json({ answer: 'Delivered' });
  });
  assert.equal(
    (await tomatoApi.askSupport('abc', 'Where is my order?', 'test')).answer,
    'Delivered',
  );
});
test('authenticated SSE decodes split frames and skips heartbeats', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer test');
    return new Response(
      new ReadableStream({
        start(c) {
          for (const chunk of [
            ': ping\n\nevent: rider_location\nda',
            'ta: {"eta_seconds":6}\r\n\r',
            '\n',
          ])
            c.enqueue(new TextEncoder().encode(chunk));
          c.close();
        },
      }),
    );
  });
  const value = await new Promise((resolve) => {
    const stop = subscribeAuthenticatedSSE({
      path: '/orders/abc/track',
      token: 'test',
      onEvent: (event, data) => {
        stop();
        resolve([event, data]);
      },
    });
  });
  assert.deepEqual(value, ['rider_location', { eta_seconds: 6 }]);
});
