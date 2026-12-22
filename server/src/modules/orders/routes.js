import express from 'express';
import { createAuthenticate, requireRole } from '../auth/middleware.js';
import { ROLES } from '../auth/roles.js';
import { publishOrderUpdate } from '../tracking/hub.js';
import { createOrder, getOrderForActor, transitionOrderStatus } from './service.js';
import {
  validateCreateOrderInput,
  validateIdempotencyKey,
  validateOrderId,
  validateStatusTransitionInput,
} from './validation.js';

export function createOrdersRouter({ prisma, redis, city, tokenService }) {
  const router = express.Router();
  const authenticate = createAuthenticate(tokenService);

  router.post('/', authenticate, requireRole(ROLES.CUSTOMER), async (req, res) => {
    const idempotencyKey = validateIdempotencyKey(req.get('Idempotency-Key'));
    const input = validateCreateOrderInput(req.body);
    const { order, replayed } = await createOrder({
      prisma,
      customerId: req.actor.id,
      input,
      idempotencyKey,
    });
    if (replayed) {
      res.set('Idempotency-Replayed', 'true');
    }
    res.status(201).json(order);
  });

  router.get('/:id', authenticate, async (req, res) => {
    const orderId = validateOrderId(req.params.id);
    const order = await getOrderForActor({
      prisma,
      actor: req.actor,
      orderId,
    });
    res.status(200).json(order);
  });

  router.post('/:id/status', authenticate, async (req, res) => {
    const orderId = validateOrderId(req.params.id);
    const { targetStatus } = validateStatusTransitionInput(req.body);
    const result = await transitionOrderStatus({
      prisma,
      actor: req.actor,
      orderId,
      targetStatus,
    });
    void publishOrderUpdate(redis, {
      city,
      orderId: result.id,
      status: result.status,
    });
    res.status(200).json(result);
  });

  return router;
}
