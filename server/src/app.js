import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { log } from './logger.js';
import { handleError, notFound } from './middleware/errors.js';
import { parseTrustProxy } from './middleware/rateLimit.js';
import { createEvaluationRouter } from './modules/evaluation/routes.js';
import { createCatalogRouter } from './modules/orders/catalog.js';
import { createOrdersRouter } from './modules/orders/routes.js';
import { createPaymentsRouter } from './modules/payments/routes.js';
import { createRidersRouter } from './modules/riders/routes.js';
import { createAdminOpsRouter, createSupportRouter } from './modules/support/routes.js';
import { createTrackingRouter } from './modules/tracking/routes.js';
import { openapi } from './openapi.js';

export function createApp({
  readinessCheck,
  tokenService,
  prisma,
  redis,
  trackingHub,
  heartbeatMs,
  city,
  llmClient,
  delayThresholds,
  enableEvalActors = false,
  paymentWebhookSecret,
  paymentWebhookToleranceSeconds,
  trustProxy = false,
  rateLimitPolicies,
  rateLimitKeyPrefix,
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', parseTrustProxy(trustProxy));
  if (tokenService) {
    app.locals.tokenService = tokenService;
  }

  app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.set('X-Request-Id', res.locals.requestId);
    next();
  });

  // Payment signatures cover the exact bytes, including whitespace.
  app.post('/api/payments/webhook', express.raw({ type: 'application/json', inflate: false }));
  app.use(express.json());

  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  app.get('/ready', async (req, res) => {
    if (!readinessCheck) {
      log.requestError(res, 503, 'READINESS_NOT_CONFIGURED');
      return res.status(503).json({
        status: 'not_ready',
        dependencies: { database: 'unconfigured', redis: 'unconfigured' },
        error: {
          code: 'READINESS_NOT_CONFIGURED',
          message: 'Readiness checks are not configured',
          request_id: res.locals.requestId,
        },
      });
    }

    const result = await readinessCheck();
    if (result.ok) {
      return res.status(200).json({ status: 'ready', dependencies: result.dependencies });
    }

    const code = result.code || 'DEPENDENCY_UNAVAILABLE';
    log.requestError(res, 503, code);
    return res.status(503).json({
      status: 'not_ready',
      dependencies: result.dependencies,
      error: {
        code,
        message: 'One or more required dependencies are unavailable',
        request_id: res.locals.requestId,
      },
    });
  });

  app.get('/openapi.json', (req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));

  if (prisma) {
    app.use('/api/restaurants', createCatalogRouter({ prisma, redis, rateLimitPolicies, rateLimitKeyPrefix }));
  }

  if (prisma && tokenService) {
    app.use(
      '/api/orders',
      createOrdersRouter({ prisma, redis, city, tokenService, rateLimitPolicies, rateLimitKeyPrefix }),
    );
    app.use(
      '/api/support',
      createSupportRouter({
        prisma,
        redis,
        city,
        tokenService,
        llmClient,
        delayThresholds,
        rateLimitPolicies,
        rateLimitKeyPrefix,
      }),
    );
    app.use(
      '/api/admin',
      createAdminOpsRouter({
        prisma,
        redis,
        city,
        tokenService,
        delayThresholds,
        rateLimitPolicies,
        rateLimitKeyPrefix,
      }),
    );
  }

  if (prisma && tokenService && trackingHub) {
    app.use(
      '/api/orders',
      createTrackingRouter({
        prisma,
        redis,
        trackingHub,
        tokenService,
        city,
        heartbeatMs,
        rateLimitPolicies,
        rateLimitKeyPrefix,
      }),
    );
  }

  if ((redis || prisma) && tokenService) {
    app.use(
      '/api/riders',
      createRidersRouter({ redis, prisma, tokenService, city, rateLimitPolicies, rateLimitKeyPrefix }),
    );
  }

  if (prisma && paymentWebhookSecret) {
    app.use(
      '/api/payments',
      createPaymentsRouter({
        prisma,
        redis,
        webhookSecret: paymentWebhookSecret,
        toleranceSeconds: paymentWebhookToleranceSeconds,
        rateLimitPolicies,
        rateLimitKeyPrefix,
      }),
    );
  }

  // Only mount the evaluation actor hook when explicitly enabled by config.
  if (enableEvalActors && prisma && tokenService) {
    app.use(
      '/api/eval',
      createEvaluationRouter({ prisma, redis, tokenService, paymentWebhookSecret, rateLimitPolicies, rateLimitKeyPrefix }),
    );
  }

  app.use(express.static(fileURLToPath(new URL('../../client/dist/', import.meta.url))));
  // React Router deep links. Unknown API routes must retain JSON 404s.
  app.get(/^\/(customer|restaurant|rider|admin)(?:\/.*)?$/, (req, res, next) => {
    if (!req.accepts('html')) return next();
    res.sendFile(fileURLToPath(new URL('../../client/dist/index.html', import.meta.url)),
      err => { if (err) next(err.status === 404 ? undefined : err); });
  });
  app.use(notFound);
  app.use(handleError);

  return app;
}

export const app = createApp();
