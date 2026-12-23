import { randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors/appError.js';
import { ROLES } from '../auth/roles.js';

export const DEFAULT_CURRENCY = 'INR';
export const DEFAULT_MENU_ITEMS = Object.freeze([
  Object.freeze({ name: 'Paneer Roll', price: 12500 }),
  Object.freeze({ name: 'Veg Biryani', price: 25000 }),
]);

const MAX_ACTORS_PER_ROLE = 500;
const MAX_RIDER_CAPACITY = 10;
const MAX_COORD_JITTER_MICROS = 3000; // ±0.003 deg (~330 m)

const evalActorsSchema = z.strictObject({
  riders: z.int().min(0).max(MAX_ACTORS_PER_ROLE),
  restaurants: z.int().min(0).max(MAX_ACTORS_PER_ROLE),
  customers: z.int().min(0).max(MAX_ACTORS_PER_ROLE),
  near: z.strictObject({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
  }),
  rider_capacity: z.int().min(1).max(MAX_RIDER_CAPACITY).default(1),
});

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function jitterCoordinate(base, min, max) {
  const offset = randomInt(-MAX_COORD_JITTER_MICROS, MAX_COORD_JITTER_MICROS + 1) / 1_000_000;
  return Number(clamp(base + offset, min, max).toFixed(6));
}

export function validateEvalActorsInput(body) {
  const parsed = evalActorsSchema.safeParse(body);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path.join('.') || 'body'))];
    throw AppError.badRequest(
      'INVALID_INPUT',
      'Invalid evaluation actor payload: ' + fields.join(', '),
    );
  }
  return parsed.data;
}

export async function createEvalActors({ prisma, tokenService, input, storefront = false }) {
  const riderIds = Array.from({ length: input.riders }, () => randomUUID());
  const customerIds = Array.from({ length: input.customers }, () => randomUUID());
  const restaurantRecords = Array.from({ length: input.restaurants }, () => ({
    id: randomUUID(),
    lat: jitterCoordinate(input.near.lat, -90, 90),
    lng: jitterCoordinate(input.near.lng, -180, 180),
  }));

  const userRows = [
    ...riderIds.map(id => ({ id, role: ROLES.RIDER })),
    ...restaurantRecords.map(restaurant => ({ id: restaurant.id, role: ROLES.RESTAURANT })),
    ...customerIds.map(id => ({ id, role: ROLES.CUSTOMER })),
  ];

  // Keep the standard evaluation fixture unchanged for external clients.
  const menu = storefront ? [...DEFAULT_MENU_ITEMS,
    { name: 'Margherita Pizza', price: 27900 },
    { name: 'Aloo Tikki Burger', price: 14900 },
    { name: 'Masala Dosa', price: 12900 },
    { name: 'Paneer Butter Masala', price: 24900 },
  ] : DEFAULT_MENU_ITEMS;
  const menuRows = restaurantRecords.flatMap(restaurant =>
    menu.map(item => ({
      id: randomUUID(),
      restaurantId: restaurant.id,
      name: item.name,
      price: item.price,
    })),
  );

  // Never insert Redis GEO entries here: riders become online only via real location pings.
  if (userRows.length > 0) {
    await prisma.$transaction(async tx => {
      await tx.user.createMany({ data: userRows });

      if (riderIds.length > 0) {
        await tx.rider.createMany({
          data: riderIds.map(id => ({
            id,
            capacity: input.rider_capacity,
            reserved: 0,
            active: 0,
          })),
        });
      }

      if (restaurantRecords.length > 0) {
        await tx.restaurant.createMany({ data: restaurantRecords });
        await tx.menuItem.createMany({ data: menuRows });
      }

      if (customerIds.length > 0) {
        await tx.customer.createMany({
          data: customerIds.map(id => ({ id })),
        });
      }
    });
  }

  // Mint non-admin JWTs outside the transaction with hardcoded roles only.
  const [riders, restaurants, customers] = await Promise.all([
    Promise.all(riderIds.map(async id => ({
      id,
      token: await tokenService.issueToken({ userId: id, role: ROLES.RIDER }),
      capacity: input.rider_capacity,
    }))),
    Promise.all(restaurantRecords.map(async restaurant => ({
      id: restaurant.id,
      token: await tokenService.issueToken({ userId: restaurant.id, role: ROLES.RESTAURANT }),
    }))),
    Promise.all(customerIds.map(async id => ({
      id,
      token: await tokenService.issueToken({ userId: id, role: ROLES.CUSTOMER }),
    }))),
  ]);

  return { riders, restaurants, customers };
}
