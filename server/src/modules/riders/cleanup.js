import { classifyErrorCode, log } from '../../logger.js';
import { DEFAULT_CITY, RIDER_MAX_AGE_MS } from './keys.js';
import { cleanupStaleRiders } from './locationIndex.js';

export function startStaleRiderCleanup({
  redis,
  city = DEFAULT_CITY,
  intervalMs = 15_000,
  batchSize = 500,
  maxAgeMs = RIDER_MAX_AGE_MS,
}) {
  let running = false;

  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await cleanupStaleRiders(redis, { city, maxAgeMs, batchSize });
    } catch (err) {
      log.error('riders.cleanup_failed', {
        dependency: 'redis',
        role: 'worker',
        code: classifyErrorCode(err, 'REDIS_ERROR'),
      });
    } finally {
      running = false;
    }
  }, intervalMs);

  timer.unref?.();

  return function stop() {
    clearInterval(timer);
  };
}
