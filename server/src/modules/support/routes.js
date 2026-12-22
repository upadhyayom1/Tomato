import express from 'express';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { createAuthenticate, requireRole } from '../auth/middleware.js';
import { ROLES } from '../auth/roles.js';
import { validateOrderId } from '../orders/validation.js';
import {
  answerSupportQuestion,
  getAdminDelayEvidence,
  getAdminDispatchDecisions,
  validateSupportAskInput,
} from './service.js';

export function createSupportRouter({ prisma, redis, city, tokenService, llmClient, delayThresholds, rateLimitPolicies, rateLimitKeyPrefix }) {
  const router = express.Router();
  const authenticate = createAuthenticate(tokenService);
  const limitAsk = createRateLimitMiddleware({ redis, routeName: 'support.ask', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });

  router.post('/ask', authenticate, limitAsk, requireRole(ROLES.CUSTOMER), async (req, res) => {
    const { orderId, question } = validateSupportAskInput(req.body);
    const result = await answerSupportQuestion({
      prisma,
      redis,
      city,
      actor: req.actor,
      orderId,
      question,
      llmClient,
      thresholds: delayThresholds,
    });
    res.status(200).json(result);
  });

  return router;
}

export function createAdminOpsRouter({ prisma, redis, city, tokenService, delayThresholds, rateLimitPolicies, rateLimitKeyPrefix }) {
  const router = express.Router();
  const authenticate = createAuthenticate(tokenService);
  const limitAdmin = createRateLimitMiddleware({ redis, routeName: 'admin.ops', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });

  router.get('/orders', authenticate, limitAdmin, requireRole(ROLES.ADMIN), async (req, res) => {
    const orders = await prisma.order.findMany({
      orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, status: true, createdAt: true, total: true },
    });
    res.json({ orders });
  });

  router.get('/orders/:id/delay-evidence', authenticate, limitAdmin, requireRole(ROLES.ADMIN), async (req, res) => {
    const orderId = validateOrderId(req.params.id);
    const result = await getAdminDelayEvidence({
      prisma,
      redis,
      city,
      orderId,
      thresholds: delayThresholds,
    });
    res.status(200).json(result);
  });

  router.get('/orders/:id/dispatch-decisions', authenticate, limitAdmin, requireRole(ROLES.ADMIN), async (req, res) => {
    const orderId = validateOrderId(req.params.id);
    const result = await getAdminDispatchDecisions({
      prisma,
      orderId,
    });
    res.status(200).json(result);
  });

  return router;
}
