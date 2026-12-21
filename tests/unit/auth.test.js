import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { expect, test } from 'vitest';
import {
  assertCanAccessOrder,
  assertCanAccessRestaurant,
  assertCanAccessRider,
  orderAccessWhere,
  orderOwnerWhere,
} from '../../src/modules/auth/authorization.js';
import { ROLES, hasRole, isValidRole } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';

const SECRET = 'a-very-long-test-secret-with-at-least-32-chars';
const OTHER_SECRET = 'another-different-secret-with-at-least-32-chars';

test('validates roles strictly', () => {
  expect(isValidRole(ROLES.CUSTOMER)).toBe(true);
  expect(isValidRole(ROLES.RESTAURANT)).toBe(true);
  expect(isValidRole(ROLES.RIDER)).toBe(true);
  expect(isValidRole(ROLES.ADMIN)).toBe(true);
  expect(isValidRole('SUPERUSER')).toBe(false);
  expect(isValidRole(null)).toBe(false);

  expect(hasRole({ role: ROLES.RIDER }, [ROLES.RIDER, ROLES.ADMIN])).toBe(true);
  expect(hasRole({ role: ROLES.CUSTOMER }, [ROLES.RIDER])).toBe(false);
});

test('issues and verifies expiring JWTs for every role', async () => {
  const service = createTokenService({
    secret: SECRET,
    issuer: 'tomato-test',
    audience: 'tomato-test-api',
    ttlSeconds: 300,
  });

  for (const role of Object.values(ROLES)) {
    const userId = randomUUID();
    const token = await service.issueToken({ userId, role });
    const identity = await service.verifyToken(token);
    expect(identity).toEqual({ id: userId, role });
    expect(Object.isFrozen(identity)).toBe(true);
  }
});

test('rejects expired tokens, wrong secret, wrong alg, wrong issuer, wrong audience, and bad claims', async () => {
  const service = createTokenService({
    secret: SECRET,
    issuer: 'tomato-test',
    audience: 'tomato-test-api',
    ttlSeconds: 300,
  });
  const key = new TextEncoder().encode(SECRET);
  const wrongKey = new TextEncoder().encode(OTHER_SECRET);
  const userId = randomUUID();
  const now = Math.floor(Date.now() / 1000);

  const expired = await new SignJWT({ role: ROLES.CUSTOMER })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('tomato-test')
    .setAudience('tomato-test-api')
    .setIssuedAt(now - 120)
    .setExpirationTime(now - 1)
    .sign(key);

  await expect(service.verifyToken(expired)).rejects.toMatchObject({
    status: 401,
    code: 'AUTH_TOKEN_EXPIRED',
  });

  const wrongSig = await new SignJWT({ role: ROLES.CUSTOMER })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('tomato-test')
    .setAudience('tomato-test-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(wrongKey);

  const wrongAlg = await new SignJWT({ role: ROLES.CUSTOMER })
    .setProtectedHeader({ alg: 'HS384', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('tomato-test')
    .setAudience('tomato-test-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(key);

  const wrongIssuer = await new SignJWT({ role: ROLES.CUSTOMER })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('other-issuer')
    .setAudience('tomato-test-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(key);

  const wrongAudience = await new SignJWT({ role: ROLES.CUSTOMER })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('tomato-test')
    .setAudience('other-audience')
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(key);

  const badRole = await new SignJWT({ role: 'OWNER' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('tomato-test')
    .setAudience('tomato-test-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(key);

  const badSub = await new SignJWT({ role: ROLES.CUSTOMER })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject('not-a-uuid')
    .setIssuer('tomato-test')
    .setAudience('tomato-test-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(key);

  const algNonePayload = Buffer.from(JSON.stringify({
    sub: userId,
    role: ROLES.ADMIN,
    iss: 'tomato-test',
    aud: 'tomato-test-api',
    iat: now,
    exp: now + 60,
  })).toString('base64url');
  const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const algNone = `${algNoneHeader}.${algNonePayload}.`;

  for (const token of [wrongSig, wrongAlg, wrongIssuer, wrongAudience, badRole, badSub, algNone, 'malformed']) {
    await expect(service.verifyToken(token)).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_TOKEN_INVALID',
    });
  }
});

test('scopes order queries and enforces ownership rules per role', () => {
  const customerId = randomUUID();
  const otherCustomerId = randomUUID();
  const restaurantId = randomUUID();
  const otherRestaurantId = randomUUID();
  const riderId = randomUUID();
  const otherRiderId = randomUUID();
  const adminId = randomUUID();
  const orderId = randomUUID();

  expect(orderAccessWhere({ id: adminId, role: ROLES.ADMIN }, orderId)).toEqual({ id: orderId });
  expect(orderAccessWhere({ id: customerId, role: ROLES.CUSTOMER }, orderId)).toEqual({
    id: orderId,
    customerId,
  });
  expect(orderAccessWhere({ id: restaurantId, role: ROLES.RESTAURANT }, orderId)).toEqual({
    id: orderId,
    restaurantId,
  });
  expect(orderAccessWhere({ id: riderId, role: ROLES.RIDER }, orderId)).toEqual({
    id: orderId,
    offers: {
      some: {
        riderId,
        assignment: { is: { releasedAt: null } },
      },
    },
  });

  expect(orderOwnerWhere({ id: customerId, role: ROLES.CUSTOMER }, orderId)).toEqual({
    id: orderId,
    customerId,
  });
  expect(() => orderOwnerWhere({ id: adminId, role: ROLES.ADMIN }, orderId)).toThrow(/permission/);
  expect(() => orderOwnerWhere({ id: restaurantId, role: ROLES.RESTAURANT }, orderId)).toThrow(/permission/);

  const order = { customerId, restaurantId, assignedRiderId: riderId };
  expect(() => assertCanAccessOrder({ id: adminId, role: ROLES.ADMIN }, order)).not.toThrow();
  expect(() => assertCanAccessOrder({ id: customerId, role: ROLES.CUSTOMER }, order)).not.toThrow();
  expect(() => assertCanAccessOrder({ id: restaurantId, role: ROLES.RESTAURANT }, order)).not.toThrow();
  expect(() => assertCanAccessOrder({ id: riderId, role: ROLES.RIDER }, order)).not.toThrow();

  expect(() => assertCanAccessOrder({ id: otherCustomerId, role: ROLES.CUSTOMER }, order)).toThrow(/permission/);
  expect(() => assertCanAccessOrder({ id: otherRestaurantId, role: ROLES.RESTAURANT }, order)).toThrow(/permission/);
  expect(() => assertCanAccessOrder({ id: otherRiderId, role: ROLES.RIDER }, order)).toThrow(/permission/);
  expect(() => assertCanAccessOrder({ id: riderId, role: ROLES.RIDER }, { ...order, assignedRiderId: null })).toThrow(/permission/);

  expect(() => assertCanAccessRider({ id: riderId, role: ROLES.RIDER }, riderId)).not.toThrow();
  expect(() => assertCanAccessRider({ id: otherRiderId, role: ROLES.RIDER }, riderId)).toThrow(/permission/);
  expect(() => assertCanAccessRider({ id: adminId, role: ROLES.ADMIN }, riderId)).toThrow(/permission/);

  expect(() => assertCanAccessRestaurant({ id: restaurantId, role: ROLES.RESTAURANT }, restaurantId)).not.toThrow();
  expect(() => assertCanAccessRestaurant({ id: otherRestaurantId, role: ROLES.RESTAURANT }, restaurantId)).toThrow(/permission/);
});
