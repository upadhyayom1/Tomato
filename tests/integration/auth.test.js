import { randomUUID } from 'node:crypto';
import express from 'express';
import { SignJWT } from 'jose';
import request from 'supertest';
import { afterEach, expect, test, vi } from 'vitest';
import { handleError, notFound } from '../../src/middleware/errors.js';
import { assertCanAccessOrder } from '../../src/modules/auth/authorization.js';
import { createAuthenticate, requireRole, requireSelfParam } from '../../src/modules/auth/middleware.js';
import { provisionAdmin } from '../../src/modules/auth/provisioning.js';
import { ROLES } from '../../src/modules/auth/roles.js';
import { createTokenService } from '../../src/modules/auth/tokens.js';

const SECRET = 'integration-test-jwt-secret-with-32-plus-characters';

function buildProtectedTestApp(tokenService, fixtureOrder) {
  const app = express();
  app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.set('X-Request-Id', res.locals.requestId);
    next();
  });

  const authenticate = createAuthenticate(tokenService);

  app.get('/orders/:id', authenticate, (req, res) => {
    assertCanAccessOrder(req.actor, fixtureOrder);
    res.json({ id: req.params.id, actor_role: req.actor.role });
  });

  app.post('/admin/check', authenticate, requireRole(ROLES.ADMIN), (req, res) => {
    res.json({ ok: true });
  });

  app.get('/riders/:id/offers', authenticate, requireSelfParam('id', [ROLES.RIDER]), (req, res) => {
    res.json({ offers: [] });
  });

  app.use(notFound);
  app.use(handleError);
  return app;
}

afterEach(() => vi.restoreAllMocks());

test('enforces 401 envelope and safe logging for missing, malformed, query, expired, and forged tokens', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const tokenService = createTokenService({ secret: SECRET });
  const ownerId = randomUUID();
  const orderId = randomUUID();
  const app = buildProtectedTestApp(tokenService, {
    customerId: ownerId,
    restaurantId: randomUUID(),
    assignedRiderId: null,
  });

  const validToken = await tokenService.issueToken({ userId: ownerId, role: ROLES.CUSTOMER });
  const now = Math.floor(Date.now() / 1000);
  const expiredToken = await new SignJWT({ role: ROLES.CUSTOMER })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(ownerId)
    .setIssuer(tokenService.issuer)
    .setAudience(tokenService.audience)
    .setIssuedAt(now - 60)
    .setExpirationTime(now - 10)
    .sign(new TextEncoder().encode(SECRET));

  const missing = await request(app).get(`/orders/${orderId}`).expect(401);
  expect(missing.body).toEqual({
    error: { code: 'AUTH_REQUIRED', message: 'Authentication required', request_id: missing.headers['x-request-id'] },
  });

  const inQuery = await request(app).get(`/orders/${orderId}?token=${validToken}`).expect(401);
  expect(inQuery.body.error.code).toBe('AUTH_REQUIRED');

  const malformed = await request(app)
    .get(`/orders/${orderId}`)
    .set('Authorization', 'Basic secret-value')
    .expect(401);
  expect(malformed.body.error.code).toBe('AUTH_TOKEN_INVALID');

  const expired = await request(app)
    .get(`/orders/${orderId}`)
    .set('Authorization', `Bearer ${expiredToken}`)
    .expect(401);
  expect(expired.body).toEqual({
    error: {
      code: 'AUTH_TOKEN_EXPIRED',
      message: 'Authentication token has expired',
      request_id: expired.headers['x-request-id'],
    },
  });

  const forged = await request(app)
    .get(`/orders/${orderId}`)
    .set('Authorization', 'Bearer forged.jwt.token')
    .expect(401);
  expect(forged.body.error.code).toBe('AUTH_TOKEN_INVALID');

  expect(errorLog).toHaveBeenCalledTimes(5);
  const serializedLogs = JSON.stringify(errorLog.mock.calls);
  expect(serializedLogs).not.toContain(validToken);
  expect(serializedLogs).not.toContain(expiredToken);
  expect(serializedLogs).not.toContain('secret-value');
  expect(serializedLogs).not.toContain('forged.jwt.token');
});

test('enforces 403 envelope for wrong roles and cross-actor resource access', async () => {
  const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  const tokenService = createTokenService({ secret: SECRET });
  const ownerId = randomUUID();
  const otherCustomerId = randomUUID();
  const restaurantId = randomUUID();
  const riderId = randomUUID();
  const otherRiderId = randomUUID();
  const adminId = randomUUID();
  const orderId = randomUUID();

  const app = buildProtectedTestApp(tokenService, {
    customerId: ownerId,
    restaurantId,
    assignedRiderId: riderId,
  });

  const ownerToken = await tokenService.issueToken({ userId: ownerId, role: ROLES.CUSTOMER });
  const otherCustomerToken = await tokenService.issueToken({ userId: otherCustomerId, role: ROLES.CUSTOMER });
  const restaurantToken = await tokenService.issueToken({ userId: restaurantId, role: ROLES.RESTAURANT });
  const riderToken = await tokenService.issueToken({ userId: riderId, role: ROLES.RIDER });
  const otherRiderToken = await tokenService.issueToken({ userId: otherRiderId, role: ROLES.RIDER });
  const adminToken = await tokenService.issueToken({ userId: adminId, role: ROLES.ADMIN });

  await request(app).get(`/orders/${orderId}`).set('Authorization', `Bearer ${ownerToken}`).expect(200);
  await request(app).get(`/orders/${orderId}`).set('Authorization', `Bearer ${restaurantToken}`).expect(200);
  await request(app).get(`/orders/${orderId}`).set('Authorization', `Bearer ${riderToken}`).expect(200);
  await request(app).get(`/orders/${orderId}`).set('Authorization', `Bearer ${adminToken}`).expect(200);
  await request(app).post('/admin/check').set('Authorization', `Bearer ${adminToken}`).expect(200);
  await request(app).get(`/riders/${riderId}/offers`).set('Authorization', `Bearer ${riderToken}`).expect(200);

  const otherCustomerRes = await request(app)
    .get(`/orders/${orderId}`)
    .set('Authorization', `Bearer ${otherCustomerToken}`)
    .expect(403);
  expect(otherCustomerRes.body).toEqual({
    error: {
      code: 'FORBIDDEN',
      message: 'You do not have permission to access this resource',
      request_id: otherCustomerRes.headers['x-request-id'],
    },
  });

  const wrongRoleRes = await request(app)
    .post('/admin/check')
    .set('Authorization', `Bearer ${ownerToken}`)
    .expect(403);
  expect(wrongRoleRes.body.error.code).toBe('FORBIDDEN');

  const otherRiderRes = await request(app)
    .get(`/riders/${riderId}/offers`)
    .set('Authorization', `Bearer ${otherRiderToken}`)
    .expect(403);
  expect(otherRiderRes.body.error.code).toBe('FORBIDDEN');

  const adminAsRiderRes = await request(app)
    .get(`/riders/${riderId}/offers`)
    .set('Authorization', `Bearer ${adminToken}`)
    .expect(403);
  expect(adminAsRiderRes.body.error.code).toBe('FORBIDDEN');

  expect(errorLog).toHaveBeenCalledTimes(4);
  for (const call of errorLog.mock.calls) {
    expect(JSON.parse(call[0])).toMatchObject({
      level: 'warn',
      event: 'http.request_failed',
      status: 403,
      code: 'FORBIDDEN',
    });
  }
});

test('provisionAdmin creates an ADMIN user without profile rows and returns a verifiable token', async () => {
  const createdId = randomUUID();
  const create = vi.fn().mockResolvedValue({ id: createdId, role: ROLES.ADMIN });
  const prisma = {
    $transaction: vi.fn(cb => cb({ user: { create } })),
  };
  const tokenService = createTokenService({ secret: SECRET });

  const admin = await provisionAdmin({ prisma, tokenService, ttlSeconds: 600 });
  expect(create).toHaveBeenCalledWith({
    data: { role: ROLES.ADMIN },
    select: { id: true, role: true },
  });
  expect(admin).toMatchObject({
    id: createdId,
    role: ROLES.ADMIN,
    expiresInSeconds: 600,
  });
  await expect(tokenService.verifyToken(admin.token)).resolves.toEqual({
    id: createdId,
    role: ROLES.ADMIN,
  });
});
