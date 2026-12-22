import express from 'express';
import { createRateLimitMiddleware } from '../../middleware/rateLimit.js';
import { processPaymentSucceededEvent } from './service.js';
import { verifyWebhookSignature } from './signature.js';
import { parsePaymentWebhookBody } from './validation.js';

export function createPaymentsRouter({ prisma, redis, webhookSecret, toleranceSeconds, rateLimitPolicies, rateLimitKeyPrefix }) {
  const router = express.Router();
  const limitWebhook = createRateLimitMiddleware({ redis, routeName: 'payments.webhook', policies: rateLimitPolicies, keyPrefix: rateLimitKeyPrefix });

  // Raw bytes are parsed in app.js before global express.json() middleware.
  router.post('/webhook', limitWebhook, async (req, res) => {
    verifyWebhookSignature({
      rawBody: req.body,
      headerValue: req.get('X-Signature'),
      secret: webhookSecret,
      toleranceSeconds,
    });

    const event = parsePaymentWebhookBody(req.body);
    const result = await processPaymentSucceededEvent({ prisma, event });
    res.status(200).json(result);
  });

  return router;
}
