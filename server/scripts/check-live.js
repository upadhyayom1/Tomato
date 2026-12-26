// A bounded end-to-end check. Creates one marked test order on an evaluation deployment.
import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
const base = new URL(process.argv[2] || 'http://127.0.0.1:3000');
if (!['localhost', '127.0.0.1'].includes(base.hostname) && base.protocol !== 'https:')
  throw Error('HTTPS required');
const secret = process.env.PAYMENT_WEBHOOK_SECRET;
assert.ok(secret, 'Set PAYMENT_WEBHOOK_SECRET in server/.env');
async function request(path, actor, body, status = 200, headers = {}) {
  const start = performance.now();
  const res = await fetch(base.origin + path, {
    method: body ? 'POST' : 'GET',
    signal: AbortSignal.timeout(45000),
    redirect: 'error',
    headers: {
      ...(actor ? { Authorization: 'Bearer ' + actor.token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  console.log(
    path.replace(/[0-9a-f-]{36}/g, ':id'),
    res.status,
    Math.round(performance.now() - start) + 'ms',
    data.error?.code || '',
  );
  assert.equal(res.status, status);
  return data;
}
await request('/ready');
const near = { lat: 28.61 + Math.random() * 0.01, lng: 77.21 };
const {
  customers: [c, other],
  restaurants: [k],
  riders: [r],
} = await request(
  '/api/eval/actors',
  null,
  { customers: 2, restaurants: 1, riders: 1, rider_capacity: 2, near },
  201,
);
const { items } = await request('/api/restaurants/' + k.id + '/menu');
const payload = {
  restaurant_id: k.id,
  items: [{ menu_item_id: items[0].id, quantity: 1 }],
  dropoff: { lat: near.lat + 0.01, lng: near.lng },
};
const headers = { 'Idempotency-Key': 'smoke-' + randomUUID() };
const order = await request('/api/orders', c, payload, 201, headers);
assert.equal((await request('/api/orders', c, payload, 201, headers)).id, order.id);
const path = '/api/orders/' + order.id;
await request(path, other, null, 403);
const transition = (user, status, expected) =>
  request(path + '/status', user, { status }, expected);
await transition(k, 'ACCEPTED', 409);
const event = {
  id: 'probe-' + randomUUID(),
  type: 'payment.succeeded',
  data: { order_id: order.id, amount: order.total },
};
const t = Math.floor(Date.now() / 1000);
const sig = createHmac('sha256', secret)
  .update(t + '.' + JSON.stringify(event))
  .digest('hex');
const pay = (expected) =>
  request('/api/payments/webhook', null, event, expected, {
    'X-Signature': 't=' + t + ',v1=' + sig,
  });
await request('/api/payments/webhook', null, event, 401, {
  'X-Signature': 't=' + t + ',v1=' + '0'.repeat(64),
});
await pay(200);
await pay(409);
await transition(k, 'ACCEPTED');
const rider = '/api/riders/' + r.id;
await request(rider + '/location', r, near);
await transition(k, 'READY');
const start = performance.now();
let offer;
while (performance.now() - start < 25000 && !offer) {
  await new Promise((done) => setTimeout(done, 750));
  offer = (await request(rider + '/offers', r)).offers.find((x) => x.order_id === order.id);
}
assert.ok(offer, 'No offer within 25 seconds');
console.log('Ready to observed offer', Math.round(performance.now() - start), 'ms');
const acceptPath = rider + '/offers/' + offer.offer_id + '/accept';
const winners = await Promise.all(Array.from({ length: 4 }, async () => {
  const res = await fetch(base.origin + acceptPath, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + r.token },
  });
  const data = await res.json();
  if (res.status === 200) assert.equal(data.order_id, order.id);
  else assert.equal(data.error?.code, 'OFFER_ALREADY_ACCEPTED');
  return res.status;
}));
assert.deepEqual(winners.sort(), [200, 409, 409, 409]);
console.log('Concurrent accepts', winners);
await transition(r, 'PICKED_UP');
const ac = new AbortController();
const timeout = setTimeout(() => ac.abort(), 90000);
try {
  const res = await fetch(base.origin + path + '/track', {
    headers: { Authorization: 'Bearer ' + c.token },
    signal: ac.signal,
  });
  assert.equal(res.status, 200);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function nextEvent(name) {
    while (true) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (!frame.startsWith('event: ' + name + '\n')) continue;
        return JSON.parse(frame.split('\ndata: ')[1]);
      }
      const { value, done } = await reader.read();
      assert.ok(!done, 'Stream closed too early');
      buffer += value;
    }
  }
  assert.equal((await nextEvent('order_status')).status, 'PICKED_UP');
  async function readEta() {
    const data = await nextEvent('rider_location');
    assert.ok(Number.isFinite(data.eta_seconds));
    return data.eta_seconds;
  }
  const before = await readEta();
  await request(rider + '/location', r, { ...near, lat: near.lat + 0.005 });
  const after = await readEta();
  assert.ok(after < before, 'Moving toward drop-off should reduce ETA');
  console.log('SSE arrival estimate in seconds', before, after);
  const support = await request('/api/support/ask', c, {
    order_id: order.id,
    question: 'Where is my order?',
  });
  assert.equal(support.facts.order_id, order.id);
  assert.equal(support.facts.status, 'PICKED_UP');
  assert.equal(support.facts.eta_seconds, after);
  console.log('support source', support.source);
  await transition(r, 'DELIVERED');
  assert.equal((await nextEvent('order_status')).status, 'DELIVERED');
} finally {
  clearTimeout(timeout);
  ac.abort();
}
const detail = await request(path, c);
assert.equal(detail.status, 'DELIVERED');
assert.equal(detail.payment_status, 'SUCCEEDED');
console.log('PASS', order.id, detail.status, detail.payment_status);
