import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, expect, test, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';

const SECRET = 'eval-actors-test-secret-with-at-least-32-chars';

function createFakePrisma() {
  const users = new Map();
  const riders = new Map();
  const restaurants = new Map();
  const menuItems = [];
  const customers = new Map();

  const tx = {
    user: {
      createMany: async ({ data }) => {
        for (const row of data) users.set(row.id, row);
        return { count: data.length };
      },
    },
    rider: {
      createMany: async ({ data }) => {
        for (const row of data) riders.set(row.id, row);
        return { count: data.length };
      },
    },
    restaurant: {
      createMany: async ({ data }) => {
        for (const row of data) restaurants.set(row.id, row);
        return { count: data.length };
      },
    },
    menuItem: {
      createMany: async ({ data }) => {
        menuItems.push(...data);
        return { count: data.length };
      },
    },
    customer: {
      createMany: async ({ data }) => {
        for (const row of data) customers.set(row.id, row);
        return { count: data.length };
      },
    },
  };

  return {
    state: { users, riders, restaurants, menuItems, customers },
    $transaction: async fn => fn(tx),
    restaurant: {
      findUnique: async ({ where }) => {
        const restaurant = restaurants.get(where.id);
        if (!restaurant) return null;
        const menu = menuItems
          .filter(item => item.restaurantId === where.id)
          .sort((a, b) => a.id.localeCompare(b.id))
          .map(({ id, name, price }) => ({ id, name, price }));
        return { id: restaurant.id, menu };
      },
    },
  };
}

afterEach(() => vi.restoreAllMocks());

test('POST /api/eval/actors returns 404 when disabled', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = createApp({
    prisma: createFakePrisma(),
    tokenService: createTokenService({ secret: SECRET }),
    enableEvalActors: false,
  });

  const res = await request(app)
    .post('/api/eval/actors')
    .send({ riders: 1, restaurants: 1, customers: 1, near: { lat: 28.61, lng: 77.21 }, rider_capacity: 2 })
    .expect(404);

  expect(res.body).toEqual({
    error: { code: 'NOT_FOUND', message: 'Route not found', request_id: res.headers['x-request-id'] },
  });
  expect(errorLog).toHaveBeenCalledTimes(1);
});

test('creates independent actors with exact keys, clamped nearby coordinates, seeded menus, and usable non-admin tokens', async () => {
  const prisma = createFakePrisma();
  const tokenService = createTokenService({ secret: SECRET });
  const app = createApp({ prisma, tokenService, enableEvalActors: true });

  const first = await request(app)
    .post('/api/eval/actors')
    .send({
      riders: 2,
      restaurants: 2,
      customers: 3,
      near: { lat: 90, lng: 180 },
      rider_capacity: 2,
    })
    .expect(201);

  expect(Object.keys(first.body).sort()).toEqual(['customers', 'restaurants', 'riders']);
  expect(first.body.riders).toHaveLength(2);
  expect(first.body.restaurants).toHaveLength(2);
  expect(first.body.customers).toHaveLength(3);

  for (const rider of first.body.riders) {
    expect(Object.keys(rider).sort()).toEqual(['capacity', 'id', 'token']);
    expect(rider.capacity).toBe(2);
    expect(await tokenService.verifyToken(rider.token)).toEqual({ id: rider.id, role: ROLES.RIDER });
    expect(prisma.state.riders.get(rider.id)).toMatchObject({ capacity: 2, reserved: 0, active: 0 });
  }

  for (const restaurant of first.body.restaurants) {
    expect(Object.keys(restaurant).sort()).toEqual(['id', 'token']);
    expect(await tokenService.verifyToken(restaurant.token)).toEqual({ id: restaurant.id, role: ROLES.RESTAURANT });
    const row = prisma.state.restaurants.get(restaurant.id);
    expect(row.lat).toBeGreaterThanOrEqual(-90);
    expect(row.lat).toBeLessThanOrEqual(90);
    expect(row.lng).toBeGreaterThanOrEqual(-180);
    expect(row.lng).toBeLessThanOrEqual(180);

    const menuRes = await request(app).get(`/api/restaurants/${restaurant.id}/menu`).expect(200);
    expect(menuRes.body.restaurant_id).toBe(restaurant.id);
    expect(menuRes.body.currency).toBe('INR');
    expect(menuRes.body.items).toHaveLength(2);
  }

  for (const customer of first.body.customers) {
    expect(Object.keys(customer).sort()).toEqual(['id', 'token']);
    expect(await tokenService.verifyToken(customer.token)).toEqual({ id: customer.id, role: ROLES.CUSTOMER });
  }

  // Repeated run creates completely independent IDs and never mints ADMIN users.
  const second = await request(app)
    .post('/api/eval/actors')
    .send({ riders: 1, restaurants: 1, customers: 1, near: { lat: 28.61, lng: 77.21 } })
    .expect(201);

  expect(second.body.riders[0].capacity).toBe(1);
  expect(second.body.riders[0].id).not.toBe(first.body.riders[0].id);
  expect([...prisma.state.users.values()].some(u => u.role === ROLES.ADMIN)).toBe(false);
});

test('rejects invalid coordinates, negative counts, bad capacity, and unexpected admin fields safely', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = createApp({
    prisma: createFakePrisma(),
    tokenService: createTokenService({ secret: SECRET }),
    enableEvalActors: true,
  });

  const invalidPayloads = [
    { riders: 1, restaurants: 1, customers: 1, near: { lat: 91, lng: 77 }, rider_capacity: 2 },
    { riders: 1, restaurants: 1, customers: 1, near: { lat: 28, lng: -181 }, rider_capacity: 2 },
    { riders: -1, restaurants: 1, customers: 1, near: { lat: 28, lng: 77 }, rider_capacity: 1 },
    { riders: 1, restaurants: 1, customers: 1, near: { lat: 28, lng: 77 }, rider_capacity: 0 },
    { riders: 1, restaurants: 1, customers: 1, near: { lat: 28, lng: 77 }, admins: 1 },
  ];

  for (const payload of invalidPayloads) {
    const res = await request(app).post('/api/eval/actors').send(payload).expect(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
    expect(res.body.error.request_id).toBe(res.headers['x-request-id']);
  }

  expect(errorLog).toHaveBeenCalledTimes(invalidPayloads.length);
  for (const call of errorLog.mock.calls) {
    expect(JSON.parse(call[0])).toMatchObject({
      level: 'warn',
      event: 'http.request_failed',
      status: 400,
      code: 'INVALID_INPUT',
    });
  }
});

test('menu discovery validates UUIDs and returns 404 for unknown restaurants', async () => {
  const app = createApp({ prisma: createFakePrisma() });

  await request(app).get('/api/restaurants/not-a-uuid/menu').expect(400);
  await request(app).get(`/api/restaurants/${randomUUID()}/menu`).expect(404);
});
