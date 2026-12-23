import { createHmac } from 'node:crypto';
import { createAuthenticate, requireRole } from '../auth/middleware.js';
import { validateOrderId } from '../orders/validation.js';
import { getOrderForActor } from '../orders/service.js';
import { ROLES } from '../auth/roles.js';
import express from 'express';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { createEvalActors, validateEvalActorsInput } from './service.js';

export function createEvaluationRouter({
  prisma,
  redis,
  tokenService,
  paymentWebhookSecret,
  rateLimitPolicies,
  rateLimitKeyPrefix,
}) {
  const router = express.Router();
  const limitEval = createRateLimitMiddleware({
    redis,
    routeName: 'eval.actors',
    policies: rateLimitPolicies,
    keyPrefix: rateLimitKeyPrefix,
  });

  router.post('/actors', limitEval, async (req, res) => {
    const input = validateEvalActorsInput(req.body);
    const result = await createEvalActors({ prisma, tokenService, input, storefront: req.query.menu === 'storefront' && input.restaurants === 1 });
    res.status(201).json(result);
  });

  // Evaluation only. The browser never receives the shared signing key.
  if (paymentWebhookSecret) {
    router.post(
      '/orders/:id/pay',
      createAuthenticate(tokenService),
      requireRole(ROLES.CUSTOMER),
      limitEval,
      async (req, res) => {
        const order = await getOrderForActor({
          prisma,
          actor: req.actor,
          orderId: validateOrderId(req.params.id),
        });
        if (order.payment_status === 'SUCCEEDED') {
          return res.json({ payment_status: order.payment_status, order_id: order.id });
        }
        const body = JSON.stringify({
          id: 'eval-' + order.id,
          type: 'payment.succeeded',
          data: { order_id: order.id, amount: order.total },
        });
        const t = Math.floor(Date.now() / 1000);
        const sig = createHmac('sha256', paymentWebhookSecret)
          .update(t + '.' + body)
          .digest('hex');
        const response = await fetch(
          'http://127.0.0.1:' + req.socket.localPort + '/api/payments/webhook',
          {
            method: 'POST',
            body,
            signal: AbortSignal.timeout(25000),
            headers: { 'Content-Type': 'application/json', 'X-Signature': 't=' + t + ',v1=' + sig },
          },
        );
        const data = await response.json();
        if (data.error) data.error.request_id = res.locals.requestId;
        res.status(response.status).json(data);
      },
    );
  }

  return router;
}
