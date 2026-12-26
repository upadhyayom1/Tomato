import { createGroqClient } from './modules/support/groq.js';
import { createApp } from './app.js';
import { configErrorCode, readApiConfig } from './config/env.js';
import { createDatabase } from './infrastructure/database/prisma.js';
import { createReadinessCheck } from './infrastructure/readiness.js';
import {
  closeRedisClient,
  createApiRedisClient,
  createSubscriberRedisClient,
} from './infrastructure/redis/client.js';
import { classifyErrorCode, log } from './logger.js';
import { createTokenService } from './modules/auth/tokens.js';
import { createTrackingHub } from './modules/tracking/hub.js';

const SHUTDOWN_TIMEOUT_MS = 10000;

async function closeResources({ server, trackingHub, subscriberRedis, redis, database }) {
  if (server) {
    await new Promise(resolve => {
      server.closeIdleConnections?.();
      server.close(() => resolve());
    });
  }
  await trackingHub?.close().catch(() => {});
  await Promise.allSettled([
    closeRedisClient(subscriberRedis),
    closeRedisClient(redis),
    database?.close(),
  ]);
}

function start() {
  let config;
  try {
    config = readApiConfig(process.env);
  } catch (err) {
    log.error('server.config_failed', { code: configErrorCode(err) });
    process.exitCode = 1;
    return;
  }

  const database = createDatabase({
    connectionString: config.DATABASE_URL,
    poolMax: config.DB_POOL_MAX,
    role: 'server',
  });
  const redis = createApiRedisClient(config.REDIS_URL);
  const subscriberRedis = createSubscriberRedisClient(config.REDIS_URL);
  const trackingHub = createTrackingHub({ subscriber: subscriberRedis });

  redis.connect().catch(err => {
    log.warn('server.startup_dependency_check_failed', {
      dependency: 'redis',
      role: 'command',
      code: classifyErrorCode(err, 'REDIS_UNAVAILABLE'),
    });
  });

  subscriberRedis.connect().catch(err => {
    log.warn('server.startup_dependency_check_failed', {
      dependency: 'redis',
      role: 'subscriber',
      code: classifyErrorCode(err, 'REDIS_UNAVAILABLE'),
    });
  });

  const tokenService = createTokenService({
    secret: config.JWT_SECRET,
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    ttlSeconds: config.JWT_TTL_SECONDS,
  });

  const app = createApp({
    llmClient: createGroqClient(process.env.GROQ_API_KEY, process.env.GROQ_MODEL),
    readinessCheck: createReadinessCheck({ database, redis }),
    tokenService,
    prisma: database.prisma,
    redis,
    trackingHub,
    enableEvalActors: config.ENABLE_EVAL_ACTORS,
    paymentWebhookSecret: config.PAYMENT_WEBHOOK_SECRET,
    paymentWebhookToleranceSeconds: config.PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
    trustProxy: config.TRUST_PROXY,
  });

  let shuttingDown = false;
  let server;

  async function shutdown(signal, exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('server.shutting_down', { signal });

    const timer = setTimeout(() => {
      log.error('server.shutdown_timeout', { signal, code: 'SHUTDOWN_TIMEOUT' });
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref?.();

    try {
      await closeResources({ server, trackingHub, subscriberRedis, redis, database });
      log.info('server.stopped', { signal });
      process.exitCode = exitCode;
    } catch (err) {
      log.error('server.shutdown_failed', {
        signal,
        code: classifyErrorCode(err, 'SHUTDOWN_FAILED'),
      });
      process.exitCode = 1;
    } finally {
      clearTimeout(timer);
    }
  }

  server = app.listen(config.PORT, async err => {
    if (err) {
      const code = err.code === 'EADDRINUSE' ? 'PORT_IN_USE' : 'LISTEN_FAILED';
      log.error('server.listen_failed', { port: config.PORT, code });
      await closeResources({ trackingHub, subscriberRedis, redis, database });
      process.exitCode = 1;
      return;
    }
    log.info('server.listening', { port: config.PORT });
  });

  // Keep upstream proxy connections reusable between GPS and offer polls.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM', 0);
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT', 0);
  });
  process.once('unhandledRejection', () => {
    log.error('server.unhandled_rejection', { code: 'UNHANDLED_REJECTION' });
    void shutdown('UNHANDLED_REJECTION', 1);
  });
  process.once('uncaughtException', () => {
    log.error('server.uncaught_exception', { code: 'UNCAUGHT_EXCEPTION' });
    void shutdown('UNCAUGHT_EXCEPTION', 1);
  });
}

start();
