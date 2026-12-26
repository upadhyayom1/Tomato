import { getRiderLocation } from '../riders/locationIndex.js';
import { getRoadRoute } from '../tracking/roads.js';
import express from 'express';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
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

export function createOrdersRouter({ prisma, redis, city, tokenService, rateLimitPolicies, rateLimitKeyPrefix }) {
  const router = express.Router();
  const authenticate = createAuthenticate(tokenService);
  const limitCreate = createRateLimitMiddleware({ redis, routeName: 'orders.create', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });
  const limitRead = createRateLimitMiddleware({ redis, routeName: 'orders.read', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });
  const limitStatus = createRateLimitMiddleware({ redis, routeName: 'orders.status', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });

  router.post('/', authenticate, limitCreate, requireRole(ROLES.CUSTOMER), async (req, res) => {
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

  router.get('/:id/route', authenticate, limitRead, async (req, res) => {
    const orderId = validateOrderId(req.params.id);
    const order = await getOrderForActor({ prisma, actor: req.actor, orderId });
    let route;
    if (req.query.leg === 'pickup') {
      const riderId = order.assigned_rider_id;
      if (order.status === 'READY' && riderId) {
        const location = await getRiderLocation(redis, { city, riderId });
        if (location?.fresh) {
          route = await getRoadRoute({
            id: orderId + ':pickup:' + riderId, pickup: location, dropoff: order.pickup,
          });
        }
      }
    } else {
      route = await getRoadRoute(order);
    }
    res.json({ points: route?.points ?? [], distance_meters: route?.distance ?? null });
  });

  router.get('/:id', authenticate, limitRead, async (req, res) => {
    const orderId = validateOrderId(req.params.id);
    const order = await getOrderForActor({
      prisma,
      actor: req.actor,
      orderId,
    });
    res.status(200).json(order);
  });

  router.post('/:id/status', authenticate, limitStatus, async (req, res) => {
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
