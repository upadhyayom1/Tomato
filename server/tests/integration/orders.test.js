import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, expect, test, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';

const SECRET = 'orders-integration-test-secret-with-32-plus-chars';

function createFakeOrdersPrisma() {
  const restaurants = new Map();
  const menuItems = new Map();
  const orders = new Map();
  const orderItems = [];
  const statusChanges = [];
  const payments = new Map();
  const idempotencyRecords = new Map();
  const activeAssignments = new Map(); // orderId -> riderId

  const idemKey = (customerId, key) => `${customerId}\0${key}`;

  function createTxClient(draft) {
    return {
      restaurant: {
        findUnique: async ({ where }) => restaurants.get(where.id) ?? null,
      },
      menuItem: {
        findMany: async ({ where }) =>
          where.id.in.map(id => menuItems.get(id)).filter(Boolean),
      },
      order: {
        create: async ({ data }) => {
          const order = {
            id: randomUUID(),
            ...data,
            createdAt: new Date('2026-12-21T12:00:00.000Z'),
          };
          draft.orders.push(order);
          return order;
        },
      },
      orderItem: {
        createMany: async ({ data }) => {
          draft.orderItems.push(...data);
          return { count: data.length };
        },
      },
      statusChange: {
        create: async ({ data }) => {
          const entry = { id: randomUUID(), ...data, createdAt: new Date('2026-12-21T12:00:00.000Z') };
          draft.statusChanges.push(entry);
          return entry;
        },
      },
      payment: {
        create: async ({ data }) => {
          draft.payments.push({ ...data });
          return data;
        },
      },
      idempotencyRecord: {
        create: async ({ data }) => {
          const composite = idemKey(data.customerId, data.key);
          if (idempotencyRecords.has(composite)) {
            const err = new Error('Unique constraint failed');
            err.code = 'P2002';
            err.meta = { target: ['customerId', 'key'] };
            throw err;
          }
          draft.idempotency = data;
          return data;
        },
      },
    };
  }

  function matchesOrderWhere(order, where) {
    if (where.id && order.id !== where.id) return false;
    if (where.customerId && order.customerId !== where.customerId) return false;
    if (where.restaurantId && order.restaurantId !== where.restaurantId) return false;
    if (where.offers?.some) {
      const assignedRider = activeAssignments.get(order.id);
      if (assignedRider !== where.offers.some.riderId) return false;
    }
    return true;
  }

  return {
    state: {
      restaurants,
      menuItems,
      orders,
      orderItems,
      statusChanges,
      payments,
      idempotencyRecords,
      activeAssignments,
    },
    $transaction: async fn => {
      const draft = { orders: [], orderItems: [], statusChanges: [], payments: [], idempotency: null };
      const result = await fn(createTxClient(draft));
      // Commit atomically only if fn resolved without throwing.
      for (const order of draft.orders) orders.set(order.id, order);
      orderItems.push(...draft.orderItems);
      statusChanges.push(...draft.statusChanges);
      for (const payment of draft.payments) payments.set(payment.orderId, payment);
      if (draft.idempotency) {
        idempotencyRecords.set(idemKey(draft.idempotency.customerId, draft.idempotency.key), draft.idempotency);
      }
      return result;
    },
    idempotencyRecord: {
      findUnique: async ({ where }) => {
        const { customerId, key } = where.customerId_key;
        return idempotencyRecords.get(idemKey(customerId, key)) ?? null;
      },
    },
    order: {
      findFirst: async ({ where }) => {
        const order = [...orders.values()].find(row => matchesOrderWhere(row, where));
        if (!order) return null;
        const assignedRider = activeAssignments.get(order.id) ?? null;
        return {
          ...order,
          restaurant: restaurants.get(order.restaurantId),
          payment: payments.get(order.id) ?? null,
          items: orderItems
            .filter(item => item.orderId === order.id)
            .sort((a, b) => a.menuItemId.localeCompare(b.menuItemId))
            .map(item => ({
              menuItemId: item.menuItemId,
              unitPrice: item.unitPrice,
              quantity: item.quantity,
              menuItem: { name: menuItems.get(item.menuItemId).name },
            })),
          history: statusChanges
            .filter(entry => entry.orderId === order.id)
            .map(({ status, createdAt }) => ({ status, createdAt })),
          offers: assignedRider ? [{ riderId: assignedRider }] : [],
        };
      },
      findUnique: async ({ where }) => {
        const order = orders.get(where.id);
        return order ? { id: order.id } : null;
      },
    },
  };
}

afterEach(() => vi.restoreAllMocks());

test('creates an order atomically with snapshotted prices and enforces role-scoped reads', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const prisma = createFakeOrdersPrisma();
  const tokenService = createTokenService({ secret: SECRET });
  const app = createApp({ prisma, tokenService });

  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  const restaurantId = randomUUID();
  const otherRestaurantId = randomUUID();
  const assignedRiderId = randomUUID();
  const unassignedRiderId = randomUUID();
  const adminId = randomUUID();
  const itemA = randomUUID();
  const itemB = randomUUID();

  prisma.state.restaurants.set(restaurantId, { id: restaurantId, lat: 28.61, lng: 77.21 });
  prisma.state.menuItems.set(itemA, { id: itemA, restaurantId, name: 'Paneer Roll', price: 12500 });
  prisma.state.menuItems.set(itemB, { id: itemB, restaurantId, name: 'Veg Biryani', price: 25000 });

  const customerToken = await tokenService.issueToken({ userId: customerId, role: ROLES.CUSTOMER });
  const otherCustomerToken = await tokenService.issueToken({ userId: otherCustomerId, role: ROLES.CUSTOMER });
  const restaurantToken = await tokenService.issueToken({ userId: restaurantId, role: ROLES.RESTAURANT });
  const otherRestaurantToken = await tokenService.issueToken({ userId: otherRestaurantId, role: ROLES.RESTAURANT });
  const assignedRiderToken = await tokenService.issueToken({ userId: assignedRiderId, role: ROLES.RIDER });
  const unassignedRiderToken = await tokenService.issueToken({ userId: unassignedRiderId, role: ROLES.RIDER });
  const adminToken = await tokenService.issueToken({ userId: adminId, role: ROLES.ADMIN });

  const created = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customerToken}`)
    .set('Idempotency-Key', 'order-key-1')
    .send({
      restaurant_id: restaurantId,
      items: [
        { menu_item_id: itemA, quantity: 1 },
        { menu_item_id: itemB, quantity: 1 },
        { menu_item_id: itemA, quantity: 1 },
      ],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(201);

  expect(created.headers['idempotency-replayed']).toBeUndefined();
  expect(created.body).toMatchObject({
    id: expect.any(String),
    status: 'PLACED',
    total: 50000,
    currency: 'INR',
    restaurant_id: restaurantId,
    payment_status: 'PENDING',
  });
  expect(prisma.state.orderItems).toHaveLength(2);
  expect(prisma.state.statusChanges).toHaveLength(1);
  expect(prisma.state.payments.get(created.body.id)).toEqual({
    orderId: created.body.id,
    status: 'PENDING',
  });

  // Change menu price and order status—replay must return the original creation response.
  prisma.state.menuItems.set(itemA, { id: itemA, restaurantId, name: 'Paneer Roll', price: 99999 });
  prisma.state.orders.get(created.body.id).status = 'READY';
  prisma.state.activeAssignments.set(created.body.id, assignedRiderId);

  const replayed = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customerToken}`)
    .set('Idempotency-Key', 'order-key-1')
    .send({
      restaurant_id: restaurantId,
      items: [
        { menu_item_id: itemB, quantity: 1 },
        { menu_item_id: itemA, quantity: 2 },
      ],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(201);

  expect(replayed.headers['idempotency-replayed']).toBe('true');
  expect(replayed.body).toEqual(created.body);
  expect(prisma.state.orders.size).toBe(1);

  // Changed payload under the same key returns 409.
  const conflict = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customerToken}`)
    .set('Idempotency-Key', 'order-key-1')
    .send({
      restaurant_id: restaurantId,
      items: [{ menu_item_id: itemB, quantity: 2 }],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(409);
  expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

  // Another customer can reuse the same Idempotency-Key independently.
  const secondCustomerOrder = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${otherCustomerToken}`)
    .set('Idempotency-Key', 'order-key-1')
    .send({
      restaurant_id: restaurantId,
      items: [{ menu_item_id: itemB, quantity: 1 }],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(201);
  expect(secondCustomerOrder.body.id).not.toBe(created.body.id);

  // Live GET returns updated status with original snapshotted prices.
  const ownerView = await request(app)
    .get(`/api/orders/${created.body.id}`)
    .set('Authorization', `Bearer ${customerToken}`)
    .expect(200);
  expect(ownerView.body.status).toBe('READY');
  expect(ownerView.body.total).toBe(50000);
  expect(ownerView.body.items.find(i => i.menu_item_id === itemA).unit_price).toBe(12500);
  expect(ownerView.body.customer_id).toBeUndefined();

  const restaurantView = await request(app)
    .get(`/api/orders/${created.body.id}`)
    .set('Authorization', `Bearer ${restaurantToken}`)
    .expect(200);
  expect(restaurantView.body.customer_id).toBeUndefined();
  expect(restaurantView.body.payment_status).toBe('PENDING');

  const riderView = await request(app)
    .get(`/api/orders/${created.body.id}`)
    .set('Authorization', `Bearer ${assignedRiderToken}`)
    .expect(200);
  expect(riderView.body.assigned_rider_id).toBe(assignedRiderId);
  expect(riderView.body.customer_id).toBeUndefined();
  expect(riderView.body.payment_status).toBeUndefined();

  const adminView = await request(app)
    .get(`/api/orders/${created.body.id}`)
    .set('Authorization', `Bearer ${adminToken}`)
    .expect(200);
  expect(adminView.body.customer_id).toBe(customerId);
  expect(adminView.body.payment_status).toBe('PENDING');

  for (const token of [otherCustomerToken, otherRestaurantToken, unassignedRiderToken]) {
    const res = await request(app)
      .get(`/api/orders/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  }

  await request(app)
    .get(`/api/orders/${randomUUID()}`)
    .set('Authorization', `Bearer ${customerToken}`)
    .expect(404);

  expect(errorLog).toHaveBeenCalledTimes(5);
});

test('rejects missing Idempotency-Key, non-customer creation, mixed restaurants, and bad quantities', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const prisma = createFakeOrdersPrisma();
  const tokenService = createTokenService({ secret: SECRET });
  const app = createApp({ prisma, tokenService });

  const customerId = randomUUID();
  const restaurantA = randomUUID();
  const restaurantB = randomUUID();
  const itemA = randomUUID();
  const itemB = randomUUID();

  prisma.state.restaurants.set(restaurantA, { id: restaurantA, lat: 28.61, lng: 77.21 });
  prisma.state.restaurants.set(restaurantB, { id: restaurantB, lat: 28.62, lng: 77.22 });
  prisma.state.menuItems.set(itemA, { id: itemA, restaurantId: restaurantA, name: 'Item A', price: 1000 });
  prisma.state.menuItems.set(itemB, { id: itemB, restaurantId: restaurantB, name: 'Item B', price: 2000 });

  const customerToken = await tokenService.issueToken({ userId: customerId, role: ROLES.CUSTOMER });
  const riderToken = await tokenService.issueToken({ userId: randomUUID(), role: ROLES.RIDER });

  await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${riderToken}`)
    .set('Idempotency-Key', 'k1')
    .send({
      restaurant_id: restaurantA,
      items: [{ menu_item_id: itemA, quantity: 1 }],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(403);

  const missingKey = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customerToken}`)
    .send({
      restaurant_id: restaurantA,
      items: [{ menu_item_id: itemA, quantity: 1 }],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(400);
  expect(missingKey.body.error.code).toBe('INVALID_IDEMPOTENCY_KEY');

  const mixed = await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customerToken}`)
    .set('Idempotency-Key', 'k2')
    .send({
      restaurant_id: restaurantA,
      items: [
        { menu_item_id: itemA, quantity: 1 },
        { menu_item_id: itemB, quantity: 1 },
      ],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(400);
  expect(mixed.body.error.code).toBe('MIXED_RESTAURANT_ITEMS');

  await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customerToken}`)
    .set('Idempotency-Key', 'k3')
    .send({
      restaurant_id: restaurantA,
      items: [{ menu_item_id: itemA, quantity: -2 }],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(400);

  await request(app)
    .post('/api/orders')
    .set('Authorization', `Bearer ${customerToken}`)
    .set('Idempotency-Key', 'k4')
    .send({
      restaurant_id: randomUUID(),
      items: [{ menu_item_id: itemA, quantity: 1 }],
      dropoff: { lat: 28.62, lng: 77.22 },
    })
    .expect(404);

  expect(prisma.state.orders.size).toBe(0);
  expect(errorLog).toHaveBeenCalledTimes(5);
});
