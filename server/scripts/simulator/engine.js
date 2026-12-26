import { createHmac, randomUUID } from 'node:crypto';

export const SIMULATOR_PROFILES = Object.freeze({
  default: Object.freeze({
    orders: 200,
    riders: 100,
    restaurants: 10,
    customers: 50,
    riderCapacity: 2,
    arrivalWindowSeconds: 0,
  }),
  burst: Object.freeze({
    orders: 300,
    riders: 100,
    restaurants: 10,
    customers: 50,
    riderCapacity: 2,
    arrivalWindowSeconds: 120,
  }),
});

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(1));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function signWebhook(rawBody, secret) {
  const timestamp = Math.floor(Date.now() / 1000);
  const hex = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return `t=${timestamp},v1=${hex}`;
}

async function measureSseFirstEventMs(baseUrl, orderId, customerToken) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  const startedAt = performance.now();
  try {
    const res = await fetch(`${baseUrl}/api/orders/${orderId}/track`, {
      headers: { Authorization: `Bearer ${customerToken}` },
      signal: controller.signal,
      redirect: 'error',
    });
    if (!res.ok || !res.body) return null;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      if (buf.includes('event: order_status')) {
        return Number((performance.now() - startedAt).toFixed(1));
      }
    }
    return null;
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

export async function runSimulation({
  baseUrl,
  webhookSecret,
  orders = 200,
  riders = 100,
  restaurants = 10,
  customers = 50,
  riderCapacity = 2,
  arrivalWindowSeconds = 0,
  near = { lat: 28.61, lng: 77.21 },
  pingIntervalMs = 5000,
  pollIntervalMs = 250,
  pickupDelayMs = 150,
  deliverDelayMs = 250,
  maxDrainMs = 60_000,
}) {
  if (![orders, riders, restaurants, customers, riderCapacity, pollIntervalMs, pingIntervalMs]
    .every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('INVALID_SIMULATION_SIZE');
  const cleanBase = baseUrl.replace(/\/$/, '');
  const startedAtMs = Date.now();

  const metrics = {
    orders,
    riders,
    riderCapacity,
    completed: 0,
    failed: 0,
    retries: 0,
    offerPolls: 0,
    riderPings: 0,
    peakObservedActive: 0,
    currentActive: 0,
    arrivalMs: 0,
    drainMs: 0,
    sseFirstEventMs: null,
    timeToFirstOfferMs: [],
    completionMs: [],
    checks: {
      idempotency_replay: false,
      idempotency_conflict_409: false,
      duplicate_webhook_409: false,
      support_where_ok: false,
      support_why_ok: false,
    },
  };

  const timings = new Map();
  const statuses = {};
  let serverErrors = 0;
  let networkErrors = 0;
  async function fetchJson(url, options) {
    const name = url.split('/').at(-1);
    const start = performance.now();
    let status = 0;
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(45000), redirect: 'error' });
      status = res.status;
      if (status >= 500) serverErrors++;
      const body = await res.json().catch(() => null);
      return { status, ok: res.ok, headers: res.headers, body };
    } catch {
      networkErrors++;
      return { status: 0, ok: false, body: null };
    } finally {
      statuses[status] = (statuses[status] ?? 0) + 1;
      if (!timings.has(name)) timings.set(name, []);
      timings.get(name).push(performance.now() - start);
    }
  }

  const assigned = new Set();
  const riderLoads = new Map();
  let duplicateAssignments = 0;
  let overloads = 0;
  let peakRiderLoad = 0;

  // M1: Provision independent actors.
  const actorsRes = await fetchJson(`${cleanBase}/api/eval/actors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      riders,
      restaurants,
      customers,
      near,
      rider_capacity: riderCapacity,
    }),
  });
  if (actorsRes.status !== 201) {
    throw new Error(`POST /api/eval/actors failed with status ${actorsRes.status}`);
  }
  const actorPool = actorsRes.body;

  // Discover real menu IDs per restaurant.
  const menus = await Promise.all(
    actorPool.restaurants.map(async s => {
      const menuRes = await fetchJson(`${cleanBase}/api/restaurants/${s.id}/menu`);
      if (!menuRes.ok || !menuRes.body?.items?.length) {
        throw new Error(`Menu discovery failed for restaurant ${s.id}`);
      }
      return { restaurant: s, item: menuRes.body.items[0] };
    }),
  );

  const orderState = new Map();
  let stopped = false;

  async function pingRider(rider, idx, step) {
    const lat = near.lat + (idx % 10) * 0.0003 + Math.sin(step / 5) * 0.0002;
    const lng = near.lng + Math.floor(idx / 10) * 0.0003 + Math.cos(step / 5) * 0.0002;
    const res = await fetchJson(`${cleanBase}/api/riders/${rider.id}/location`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${rider.token}`,
      },
      body: JSON.stringify({ lat, lng }),
    });
    if (res.ok) metrics.riderPings += 1;
  }

  async function fulfillOrder(rider, orderId) {
    const state = orderState.get(orderId);
    if (!state) return;

    await sleep(pickupDelayMs);
    const pickupRes = await fetchJson(`${cleanBase}/api/orders/${orderId}/status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${rider.token}`,
      },
      body: JSON.stringify({ status: 'PICKED_UP' }),
    });
    if (!pickupRes.ok) {
      metrics.failed += 1;
      return;
    }

    await sleep(deliverDelayMs);
    const deliverRes = await fetchJson(`${cleanBase}/api/orders/${orderId}/status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${rider.token}`,
      },
      body: JSON.stringify({ status: 'DELIVERED' }),
    });
    if (deliverRes.ok) {
      state.deliveredAtMs = Date.now();
      riderLoads.set(rider.id, riderLoads.get(rider.id) - 1);
      metrics.completed += 1;
      metrics.currentActive = Math.max(0, metrics.currentActive - 1);
      metrics.completionMs.push(state.deliveredAtMs - state.readyAtMs);
    } else {
      metrics.failed += 1;
    }
  }

  // Initial ping for all riders so dispatch finds online supply immediately.
  await Promise.all(actorPool.riders.map((rider, idx) => pingRider(rider, idx, 0)));

  const riderLoops = actorPool.riders.map(async (rider, idx) => {
    let step = 1;
    // Do not let a slow inbox or an acceptance delay the next GPS update.
    let pendingPing = null;
    const pingTimer = setInterval(() => {
      if (pendingPing || stopped) return;
      pendingPing = pingRider(rider, idx, step++).finally(() => { pendingPing = null; });
    }, pingIntervalMs);
    pingTimer.unref();
    const activeFulfillments = new Set();

    while (!stopped) {
      const inboxRes = await fetchJson(`${cleanBase}/api/riders/${rider.id}/offers`, {
        headers: { Authorization: `Bearer ${rider.token}` },
      }).catch(() => null);

      if (inboxRes?.ok) {
        metrics.offerPolls += 1;
        for (const offer of inboxRes.body.offers || []) {
          const state = orderState.get(offer.order_id);
          // A fast worker can publish before the READY response reaches us.
          // Leave unknown offers for the next poll or their actual owner.
          if (!state) continue;
          if (!state.firstOfferAtMs) {
            state.firstOfferAtMs = Date.now();
            metrics.timeToFirstOfferMs.push(state.firstOfferAtMs - state.readyAtMs);
          }

          const acceptRes = await fetchJson(
            `${cleanBase}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${rider.token}` },
            },
          ).catch(() => null);

          if (acceptRes?.ok) {
            if (assigned.has(offer.order_id)) {
              duplicateAssignments++;
              continue;
            }
            assigned.add(offer.order_id);
            const active = (riderLoads.get(rider.id) ?? 0) + 1;
            riderLoads.set(rider.id, active);
            peakRiderLoad = Math.max(peakRiderLoad, active);
            if (active > rider.capacity) overloads++;
            metrics.currentActive += 1;
            metrics.peakObservedActive = Math.max(metrics.peakObservedActive, metrics.currentActive);
            const task = fulfillOrder(rider, offer.order_id).finally(() => activeFulfillments.delete(task));
            activeFulfillments.add(task);
          } else if (acceptRes?.status === 409) {
            metrics.retries += 1;
          }
        }
      }

      await sleep(pollIntervalMs);
    }

    clearInterval(pingTimer);
    await Promise.allSettled([...activeFulfillments, pendingPing]);
  });

  // Launch orders across the arrival window.
  const spacingMs = arrivalWindowSeconds > 0 && orders > 1
    ? (arrivalWindowSeconds * 1000) / (orders - 1)
    : 0;

  const arrivalTasks = Array.from({ length: orders }, (_, idx) => (async () => {
    if (spacingMs > 0 && idx > 0) {
      await sleep(Math.round(spacingMs * idx));
    }

    const customer = actorPool.customers[idx % actorPool.customers.length];
    const { restaurant, item } = menus[idx % menus.length];
    const idemKey = `sim-order-${idx}-${randomUUID()}`;
    const orderPayload = {
      restaurant_id: restaurant.id,
      items: [{ menu_item_id: item.id, quantity: 1 }],
      dropoff: {
        lat: near.lat + 0.01 + (idx % 5) * 0.001,
        lng: near.lng + 0.01 + (idx % 5) * 0.001,
      },
    };

    const createRes = await fetchJson(`${cleanBase}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${customer.token}`,
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify(orderPayload),
    });
    if (createRes.status !== 201) {
      metrics.failed += 1;
      return;
    }

    const order = createRes.body;

    // Exercise M2 replay + conflict, M5 SSE, and M7 support on the first order.
    if (idx === 0) {
      const replayRes = await fetchJson(`${cleanBase}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customer.token}`,
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify(orderPayload),
      });
      metrics.checks.idempotency_replay = replayRes.status === 201
        && replayRes.body?.id === order.id
        && replayRes.headers.get('idempotency-replayed') === 'true';

      const conflictRes = await fetchJson(`${cleanBase}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customer.token}`,
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify({
          ...orderPayload,
          items: [{ menu_item_id: item.id, quantity: 2 }],
        }),
      });
      metrics.checks.idempotency_conflict_409 = conflictRes.status === 409;

      metrics.sseFirstEventMs = await measureSseFirstEventMs(cleanBase, order.id, customer.token).catch(() => null);

      const whereRes = await fetchJson(`${cleanBase}/api/support/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customer.token}` },
        body: JSON.stringify({ order_id: order.id, question: 'Where is my order?' }),
      });
      metrics.checks.support_where_ok = whereRes.status === 200 && whereRes.body?.facts?.order_id === order.id;

      const whyRes = await fetchJson(`${cleanBase}/api/support/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customer.token}` },
        body: JSON.stringify({ order_id: order.id, question: 'Why is it late?' }),
      });
      metrics.checks.support_why_ok = whyRes.status === 200 && Boolean(whyRes.body?.delay_evidence?.category);
    }

    // M6: Signed payment webhook (and duplicate rejection check on order 0).
    const rawPay = JSON.stringify({
      id: `sim-evt-${order.id}`,
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const paySig = signWebhook(rawPay, webhookSecret);
    const payRes = await fetchJson(`${cleanBase}/api/payments/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': paySig },
      body: rawPay,
    });
    if (!payRes.ok) {
      metrics.failed += 1;
      return;
    }

    if (idx === 0) {
      const dupPay = await fetchJson(`${cleanBase}/api/payments/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature': paySig },
        body: rawPay,
      });
      metrics.checks.duplicate_webhook_409 = dupPay.status === 409;
    }

    // M2: Kitchen transitions PLACED -> ACCEPTED -> READY.
    for (const status of ['ACCEPTED', 'READY']) {
      const stepRes = await fetchJson(`${cleanBase}/api/orders/${order.id}/status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${restaurant.token}`,
        },
        body: JSON.stringify({ status }),
      });
      if (!stepRes.ok) {
        metrics.failed += 1;
        return;
      }
    }

    orderState.set(order.id, { readyAtMs: Date.now(), firstOfferAtMs: null, deliveredAtMs: null });
  })());

  await Promise.all(arrivalTasks);
  const arrivalsDoneMs = Date.now();
  metrics.arrivalMs = arrivalsDoneMs - startedAtMs;

  // Drain phase (separate from arrival window).
  const drainDeadline = Date.now() + maxDrainMs;
  while (metrics.completed + metrics.failed < orders && Date.now() < drainDeadline) {
    await sleep(100);
  }
  metrics.drainMs = Date.now() - arrivalsDoneMs;
  stopped = true;
  await Promise.allSettled(riderLoops);

  return {
    orders: metrics.orders,
    riders: metrics.riders,
    rider_capacity: metrics.riderCapacity,
    completed: metrics.completed,
    failed: metrics.failed,
    remaining: Math.max(0, metrics.orders - metrics.completed - metrics.failed),
    retries: metrics.retries,
    offer_polls: metrics.offerPolls,
    rider_pings: metrics.riderPings,
    peak_observed_active: metrics.peakObservedActive,
    distinct_assigned_orders: assigned.size,
    duplicate_assignments: duplicateAssignments,
    peak_observed_rider_load: peakRiderLoad,
    observed_capacity_breaches: overloads,
    http_statuses: statuses,
    server_errors: serverErrors,
    network_errors: networkErrors,
    request_ms: Object.fromEntries([...timings].map(([path, ms]) => [
      path, { count: ms.length, p50: percentile(ms, 50), p95: percentile(ms, 95) },
    ])),
    arrival_ms: metrics.arrivalMs,
    drain_ms: metrics.drainMs,
    sse_first_event_ms: metrics.sseFirstEventMs,
    time_to_first_offer_ms: {
      p50: percentile(metrics.timeToFirstOfferMs, 50),
      p95: percentile(metrics.timeToFirstOfferMs, 95),
      max: percentile(metrics.timeToFirstOfferMs, 100),
    },
    completion_ms: {
      p50: percentile(metrics.completionMs, 50),
      p95: percentile(metrics.completionMs, 95),
      max: percentile(metrics.completionMs, 100),
    },
    checks: metrics.checks,
  };
}
