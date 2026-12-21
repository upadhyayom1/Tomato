import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialState,
  changeOrder,
  live,
  available,
  mine,
  eta,
  progress,
  total,
  customerName,
} from '../src/orders.js';
import { esc, money } from '../src/ui.js';

test('the kitchen and rider must perform their own steps in order', () => {
  const state = initialState();
  const order = state.orders.find((o) => o.status === 'New');
  assert.equal(changeOrder(state, 'Rider', order, 'Assigned'), false);
  assert.equal(changeOrder(state, 'Restaurant', order, 'Ready'), false);
  for (const [actor, status] of [
    ['Restaurant', 'Preparing'],
    ['Restaurant', 'Ready'],
    ['Rider', 'Assigned'],
    ['Rider', 'On the way'],
    ['Rider', 'Delivered'],
  ]) {
    assert.ok(changeOrder(state, actor, order, status));
    assert.equal(order.status, status);
    assert.equal(changeOrder(state, actor, order, status), false);
  }
  assert.equal(live(order), false);
  assert.equal(changeOrder(state, 'Admin', order, 'cancel'), false);
});

test('a rider has two slots and recovers one at delivery', () => {
  const state = initialState();
  const [first, second] = state.orders.filter(available);
  const active = state.orders.find(mine);
  assert.ok(changeOrder(state, 'Rider', first, 'Assigned'));
  assert.equal(state.orders.filter(mine).length, 2);
  assert.equal(changeOrder(state, 'Rider', second, 'Assigned'), false);
  assert.ok(changeOrder(state, 'Rider', active, 'Delivered'));
  assert.ok(changeOrder(state, 'Rider', second, 'Assigned'));
});

test('offline riders and other riders cannot take a delivery', () => {
  const state = initialState();
  const other = state.orders.find((o) => o.status === 'On the way' && !mine(o));
  assert.equal(changeOrder(state, 'Rider', other, 'Delivered'), false);
  state.online = false;
  assert.equal(changeOrder(state, 'Rider', state.orders.find(available), 'Assigned'), false);
});

test('only a new order owned by this customer can be cancelled by them', () => {
  const state = initialState();
  const order = state.orders.find((o) => o.status === 'New');
  assert.equal(changeOrder(state, 'Customer', order, 'cancel'), false);
  order.customer = customerName;
  assert.ok(changeOrder(state, 'Customer', order, 'cancel'));
  assert.equal(changeOrder(state, 'Restaurant', order, 'Preparing'), false);
  assert.equal(changeOrder(state, 'Admin', state.orders.find(mine), 'cancel'), false);
});

test('the same simulated time drives bike motion and ETA', () => {
  const state = initialState();
  const order = state.orders.find(mine);
  assert.ok(progress(order, 60000) > progress(order, 0));
  assert.ok(parseInt(eta(order, 60000)) < parseInt(eta(order, 0)));
  assert.equal(progress(state.orders.find(available), 0), 0);
});

test('menu items use integer minor units and escaped text', () => {
  assert.equal(
    money(
      total({
        items: [
          { price: 12500, qty: 2 },
          { price: 25000, qty: 1 },
        ],
      }),
    ),
    '₹500',
  );
  assert.equal(esc('<b>"A&B"</b>'), '&lt;b&gt;&quot;A&amp;B&quot;&lt;/b&gt;');
});
