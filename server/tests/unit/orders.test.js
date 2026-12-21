import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { isIdempotencyKeyConflict, priceOrderItems } from '../../src/modules/orders/service.js';
import {
  MAX_PG_INT,
  computeOrderFingerprint,
  normalizeOrderItems,
  validateCreateOrderInput,
  validateIdempotencyKey,
} from '../../src/modules/orders/validation.js';

test('validates Idempotency-Key strictly', () => {
  expect(validateIdempotencyKey('  key-123  ')).toBe('key-123');
  expect(() => validateIdempotencyKey(undefined)).toThrow(/Idempotency-Key/);
  expect(() => validateIdempotencyKey('   ')).toThrow(/Idempotency-Key/);
  expect(() => validateIdempotencyKey('a'.repeat(256))).toThrow(/Idempotency-Key/);
  expect(() => validateIdempotencyKey('bad\r\nkey')).toThrow(/Idempotency-Key/);
});

test('combines duplicate menu lines and sorts deterministically by item ID', () => {
  const itemA = '00000000-0000-4000-8000-000000000001';
  const itemB = '00000000-0000-4000-8000-000000000002';

  expect(normalizeOrderItems([
    { menu_item_id: itemB, quantity: 1 },
    { menu_item_id: itemA, quantity: 2 },
    { menu_item_id: itemB, quantity: 3 },
  ])).toEqual([
    { menu_item_id: itemA, quantity: 2 },
    { menu_item_id: itemB, quantity: 4 },
  ]);

  expect(() => normalizeOrderItems([
    { menu_item_id: itemA, quantity: MAX_PG_INT },
    { menu_item_id: itemA, quantity: 1 },
  ])).toThrow(/limit/);
});

test('validates create order payload and rejects unknown client price fields', () => {
  const restaurantId = randomUUID();
  const itemId = randomUUID();

  expect(() => validateCreateOrderInput({
    restaurant_id: restaurantId,
    items: [{ menu_item_id: itemId, quantity: 0 }],
    dropoff: { lat: 28.62, lng: 77.22 },
  })).toThrow(/Invalid order payload/);

  expect(() => validateCreateOrderInput({
    restaurant_id: restaurantId,
    items: [{ menu_item_id: itemId, quantity: 1, unit_price: 1 }],
    dropoff: { lat: 28.62, lng: 77.22 },
  })).toThrow(/Invalid order payload/);

  expect(() => validateCreateOrderInput({
    restaurant_id: restaurantId,
    items: [{ menu_item_id: itemId, quantity: 1 }],
    dropoff: { lat: 95, lng: 77.22 },
  })).toThrow(/Invalid order payload/);
});

test('computes server-owned totals and rejects mixed restaurants and Int overflow', () => {
  const restaurantId = randomUUID();
  const otherRestaurantId = randomUUID();
  const itemA = randomUUID();
  const itemB = randomUUID();

  const { pricedItems, total } = priceOrderItems({
    restaurantId,
    requestedItems: [
      { menu_item_id: itemA, quantity: 2 },
      { menu_item_id: itemB, quantity: 1 },
    ],
    menuItems: [
      { id: itemA, restaurantId, name: 'Paneer Roll', price: 12500 },
      { id: itemB, restaurantId, name: 'Veg Biryani', price: 25000 },
    ],
  });

  expect(total).toBe(50000);
  expect(pricedItems).toEqual([
    { menuItemId: itemA, name: 'Paneer Roll', unitPrice: 12500, quantity: 2 },
    { menuItemId: itemB, name: 'Veg Biryani', unitPrice: 25000, quantity: 1 },
  ]);

  expect(() => priceOrderItems({
    restaurantId,
    requestedItems: [{ menu_item_id: itemA, quantity: 1 }],
    menuItems: [{ id: itemA, restaurantId: otherRestaurantId, name: 'Wrong', price: 100 }],
  })).toThrow(/selected restaurant/);

  expect(() => priceOrderItems({
    restaurantId,
    requestedItems: [{ menu_item_id: itemA, quantity: 1000000 }],
    menuItems: [{ id: itemA, restaurantId, name: 'Expensive', price: 10000 }],
  })).toThrow(/limit/);
});

test('computes stable fingerprints for normalized customer intent', () => {
  const restaurantId = randomUUID();
  const itemA = '00000000-0000-4000-8000-000000000001';
  const itemB = '00000000-0000-4000-8000-000000000002';

  const first = computeOrderFingerprint({
    restaurantId,
    items: normalizeOrderItems([
      { menu_item_id: itemB, quantity: 1 },
      { menu_item_id: itemA, quantity: 1 },
      { menu_item_id: itemA, quantity: 1 },
    ]),
    dropoff: { lat: -0, lng: 77.22 },
  });
  const equivalent = computeOrderFingerprint({
    restaurantId,
    items: normalizeOrderItems([
      { menu_item_id: itemA, quantity: 2 },
      { menu_item_id: itemB, quantity: 1 },
    ]),
    dropoff: { lat: 0, lng: 77.22 },
  });
  const changed = computeOrderFingerprint({
    restaurantId,
    items: normalizeOrderItems([
      { menu_item_id: itemA, quantity: 3 },
      { menu_item_id: itemB, quantity: 1 },
    ]),
    dropoff: { lat: 0, lng: 77.22 },
  });

  expect(first).toBe(equivalent);
  expect(first).not.toBe(changed);
});

test('matches only IdempotencyRecord (customerId, key) unique conflicts', () => {
  expect(isIdempotencyKeyConflict({ code: 'P2002', meta: { target: ['customerId', 'key'] } })).toBe(true);
  expect(isIdempotencyKeyConflict({ code: 'P2002', meta: { target: 'IdempotencyRecord_pkey' } })).toBe(true);
  expect(isIdempotencyKeyConflict({
    code: 'P2002',
    meta: { driverAdapterError: { cause: { constraint: { fields: ['customerId', 'key'] } } } },
  })).toBe(true);

  expect(isIdempotencyKeyConflict({ code: 'P2002', meta: { target: ['orderId', 'customerId'] } })).toBe(false);
  expect(isIdempotencyKeyConflict({ code: 'P2002', meta: { target: ['orderId', 'menuItemId'] } })).toBe(false);
  expect(isIdempotencyKeyConflict({ code: 'P2025', meta: { target: ['customerId', 'key'] } })).toBe(false);
});
