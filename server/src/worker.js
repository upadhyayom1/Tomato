import { configErrorCode, readWorkerConfig } from './config/env.js';
import { createDatabase } from './infrastructure/database/prisma.js';
import { createDispatchQueue } from './infrastructure/queues/dispatchQueue.js';
import {
  checkNoEvictionPolicy,
  closeRedisClient,
  createApiRedisClient,
  createQueueClient,
  createWorkerRedisClient,
} from './infrastructure/redis/client.js';
import { classifyErrorCode, log } from './logger.js';
import { startOutboxRelay } from './modules/dispatch/outbox.js';
import { startDispatchReconciler } from './modules/dispatch/reconciler.js';
import { startStaleRiderCleanup } from './modules/riders/cleanup.js';
import { createDispatchWorker } from './workers/dispatch.js';
import { createSystemCheckWorker } from './workers/systemCheck.js';

const SHUTDOWN_TIMEOUT_MS = 10000;

async function start() {
  let config;
  try {
    config = readWorkerConfig(process.env);
  } catch (err) {
    log.error('worker.config_failed', { role: 'worker', code: configErrorCode(err) });
    process.exitCode = 1;
    return;
  }

  const database = createDatabase({
    connectionString: config.DATABASE_URL,
    poolMax: config.DB_POOL_MAX,
    role: 'worker',
  });
  const redis = createApiRedisClient(config.REDIS_URL);
  const queueConnection = createQueueClient(config.REDIS_URL);
  const workerConnection = createWorkerRedisClient(config.REDIS_URL);
  const dispatchWorkerConnection = createWorkerRedisClient(config.REDIS_URL);

  let policyChecked = false;
  redis.once('ready', () => {
    if (policyChecked) return;
    policyChecked = true;
    void checkNoEvictionPolicy(redis);
  });

  await Promise.allSettled([
    database.ping().catch(err => {
      log.warn('worker.startup_dependency_check_failed', {
        dependency: 'database',
        role: 'worker',
        code: classifyErrorCode(err, 'DATABASE_UNAVAILABLE'),
      });
    }),
    redis.connect().catch(err => {
      log.warn('worker.startup_dependency_check_failed', {
        dependency: 'redis',
        role: 'command',
        code: classifyErrorCode(err, 'REDIS_UNAVAILABLE'),
      });
    }),
    workerConnection.connect().catch(err => {
      log.warn('worker.startup_dependency_check_failed', {
        dependency: 'redis',
        role: 'worker',
        code: classifyErrorCode(err, 'REDIS_UNAVAILABLE'),
      });
    }),
    queueConnection.connect().catch(err => {
      log.warn('worker.startup_dependency_check_failed', {
        dependency: 'redis',
        role: 'queue',
        code: classifyErrorCode(err, 'REDIS_UNAVAILABLE'),
      });
    }),
    dispatchWorkerConnection.connect().catch(err => {
      log.warn('worker.startup_dependency_check_failed', {
        dependency: 'redis',
        role: 'worker',
        code: classifyErrorCode(err, 'REDIS_UNAVAILABLE'),
      });
    }),
  ]);

  const dispatchQueue = createDispatchQueue(queueConnection);
  const worker = createSystemCheckWorker({
    connection: workerConnection,
    concurrency: config.WORKER_CONCURRENCY,
    database,
    redis,
  });
  const dispatchWorker = createDispatchWorker({
    connection: dispatchWorkerConnection,
    prisma: database.prisma,
    redis,
    concurrency: config.WORKER_CONCURRENCY,
    surgeEnabled: config.SURGE_ENABLED,
  });
  const stopOutboxRelay = startOutboxRelay({
    prisma: database.prisma,
    queue: dispatchQueue,
  });
  const stopDispatchReconciler = startDispatchReconciler({
    prisma: database.prisma,
  });
  const stopStaleCleanup = startStaleRiderCleanup({ redis });

  let shuttingDown = false;

  async function shutdown(signal, exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('worker.shutting_down', { role: 'worker', signal });

    const timer = setTimeout(() => {
      log.error('worker.shutdown_timeout', {
        role: 'worker',
        signal,
        code: 'SHUTDOWN_TIMEOUT',
      });
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref?.();

    try {
      stopOutboxRelay();
      stopDispatchReconciler();
      stopStaleCleanup();
      await Promise.allSettled([worker.close(), dispatchWorker.close()]);
      await dispatchQueue.close();
      await Promise.allSettled([
        closeRedisClient(dispatchWorkerConnection),
        closeRedisClient(workerConnection),
        closeRedisClient(queueConnection),
        closeRedisClient(redis),
        database.close(),
      ]);
      log.info('worker.stopped', { role: 'worker', signal });
      process.exitCode = exitCode;
    } catch (err) {
      log.error('worker.shutdown_failed', {
        role: 'worker',
        signal,
        code: classifyErrorCode(err, 'SHUTDOWN_FAILED'),
      });
      process.exitCode = 1;
    } finally {
      clearTimeout(timer);
    }
  }

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM', 0);
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT', 0);
  });
  process.once('unhandledRejection', () => {
    log.error('worker.unhandled_rejection', { role: 'worker', code: 'UNHANDLED_REJECTION' });
    void shutdown('UNHANDLED_REJECTION', 1);
  });
  process.once('uncaughtException', () => {
    log.error('worker.uncaught_exception', { role: 'worker', code: 'UNCAUGHT_EXCEPTION' });
    void shutdown('UNCAUGHT_EXCEPTION', 1);
  });
}

void start();
