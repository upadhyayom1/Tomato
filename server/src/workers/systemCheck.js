import { Worker } from 'bullmq';
import { DEFAULT_QUEUE_PREFIX, SYSTEM_CHECK_QUEUE } from '../infrastructure/queues/systemQueue.js';
import { pingRedis } from '../infrastructure/redis/client.js';
import { classifyErrorCode, log } from '../logger.js';

function createDependencyError(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function getJobDurationMs(job) {
  if (typeof job?.finishedOn === 'number' && typeof job?.processedOn === 'number') {
    return Math.max(0, job.finishedOn - job.processedOn);
  }
  return undefined;
}

export function createSystemCheckWorker({
  connection,
  concurrency = 5,
  prefix = DEFAULT_QUEUE_PREFIX,
  database,
  redis,
}) {
  let lastWorkerErrorCode = null;

  const worker = new Worker(
    SYSTEM_CHECK_QUEUE,
    async job => {
      const startedAt = Date.now();
      let dbState = 'skipped';
      let redisState = 'skipped';

      if (database) {
        try {
          await database.ping();
          dbState = 'ok';
        } catch {
          throw createDependencyError('DATABASE_UNAVAILABLE');
        }
      }

      if (redis) {
        try {
          await pingRedis(redis);
          redisState = 'ok';
        } catch {
          throw createDependencyError('REDIS_UNAVAILABLE');
        }
      }

      const durationMs = Math.max(0, Date.now() - startedAt);
      log.info('worker.job_completed', {
        queue: SYSTEM_CHECK_QUEUE,
        role: 'worker',
        jobId: job.id,
        attempt: job.attemptsMade + 1,
        durationMs,
      });

      return {
        status: 'ok',
        database: dbState,
        redis: redisState,
        completedAt: new Date().toISOString(),
      };
    },
    {
      connection,
      prefix,
      concurrency,
    },
  );

  worker.on('ready', () => {
    lastWorkerErrorCode = null;
    log.info('worker.ready', {
      queue: SYSTEM_CHECK_QUEUE,
      role: 'worker',
      concurrency,
    });
  });

  worker.on('failed', (job, err) => {
    log.workerError('worker.job_failed', {
      queue: SYSTEM_CHECK_QUEUE,
      role: 'worker',
      jobId: job?.id,
      attempt: job?.attemptsMade,
      durationMs: getJobDurationMs(job),
      code: classifyErrorCode(err, 'JOB_FAILED'),
    });
  });

  worker.on('stalled', jobId => {
    log.warn('worker.job_stalled', {
      queue: SYSTEM_CHECK_QUEUE,
      role: 'worker',
      jobId,
      code: 'JOB_STALLED',
    });
  });

  worker.on('error', err => {
    const code = classifyErrorCode(err, 'WORKER_ERROR');
    if (code === lastWorkerErrorCode) return;
    lastWorkerErrorCode = code;
    log.workerError('worker.error', {
      queue: SYSTEM_CHECK_QUEUE,
      role: 'worker',
      code,
    });
  });

  return worker;
}
