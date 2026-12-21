import { QueueEvents } from 'bullmq';
import { configErrorCode, readRedisConfig } from '../src/config/env.js';
import {
  DEFAULT_QUEUE_PREFIX,
  SYSTEM_CHECK_QUEUE,
  createSystemCheckQueue,
  enqueueSystemCheck,
} from '../src/infrastructure/queues/systemQueue.js';
import {
  closeRedisClient,
  createQueueClient,
  createWorkerRedisClient,
  ensureRedisConnected,
} from '../src/infrastructure/redis/client.js';
import { classifyErrorCode, log } from '../src/logger.js';

const CLI_ERROR_CODES = new Set(['INVALID_ARGS', 'INVALID_DELAY', 'INVALID_TIMEOUT']);

function parseArgs(argv) {
  let delayMs = 0;
  let wait = false;
  let timeoutMs = 15000;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--wait') {
      wait = true;
    } else if (arg === '--delay' && argv[i + 1]) {
      delayMs = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--timeout' && argv[i + 1]) {
      timeoutMs = Number(argv[i + 1]);
      i += 1;
    } else {
      throw Object.assign(new Error('INVALID_ARGS'), { code: 'INVALID_ARGS' });
    }
  }

  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 3600000) {
    throw Object.assign(new Error('INVALID_DELAY'), { code: 'INVALID_DELAY' });
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120000) {
    throw Object.assign(new Error('INVALID_TIMEOUT'), { code: 'INVALID_TIMEOUT' });
  }

  return { delayMs, wait, timeoutMs };
}

async function run() {
  let config;
  try {
    config = readRedisConfig(process.env);
  } catch (err) {
    log.error('queue.config_failed', { role: 'queue', code: configErrorCode(err) });
    process.exitCode = 1;
    return;
  }

  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    const code = CLI_ERROR_CODES.has(err?.code) ? err.code : 'INVALID_ARGS';
    log.error('queue.invalid_args', { role: 'queue', code });
    process.exitCode = 1;
    return;
  }

  const queueConnection = createQueueClient(config.REDIS_URL);
  let eventsConnection;
  let queue;
  let queueEvents;

  try {
    await ensureRedisConnected(queueConnection);
    queue = createSystemCheckQueue(queueConnection);

    if (args.wait) {
      eventsConnection = createWorkerRedisClient(config.REDIS_URL);
      await ensureRedisConnected(eventsConnection);
      queueEvents = new QueueEvents(SYSTEM_CHECK_QUEUE, {
        connection: eventsConnection,
        prefix: DEFAULT_QUEUE_PREFIX,
      });
      await queueEvents.waitUntilReady();
    }

    const { jobId } = await enqueueSystemCheck(queue, {
      probe: 'cli',
      delayMs: args.delayMs,
    });

    log.info('queue.job_enqueued', {
      queue: SYSTEM_CHECK_QUEUE,
      role: 'queue',
      jobId,
      durationMs: args.delayMs,
    });

    if (args.wait && queueEvents) {
      const startedAt = Date.now();
      const job = await queue.getJob(jobId);
      if (!job) {
        throw Object.assign(new Error('JOB_NOT_FOUND'), { code: 'QUEUE_ERROR' });
      }
      await job.waitUntilFinished(queueEvents, args.timeoutMs);
      log.info('queue.job_observed_completed', {
        queue: SYSTEM_CHECK_QUEUE,
        role: 'queue',
        jobId,
        durationMs: Math.max(0, Date.now() - startedAt),
      });
    }
  } catch (err) {
    log.error('queue.test_job_failed', {
      queue: SYSTEM_CHECK_QUEUE,
      role: 'queue',
      code: classifyErrorCode(err, 'QUEUE_ERROR'),
    });
    process.exitCode = 1;
  } finally {
    await Promise.allSettled([queueEvents?.close(), queue?.close()]);
    await Promise.allSettled([
      closeRedisClient(eventsConnection),
      closeRedisClient(queueConnection),
    ]);
  }
}

void run();
