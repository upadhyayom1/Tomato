import { pingRedis } from './redis/client.js';

export function createReadinessCheck({ database, redis, redisPing = pingRedis }) {
  return async function checkReadiness() {
    const [dbResult, redisResult] = await Promise.allSettled([
      database.ping(),
      redisPing(redis),
    ]);

    const dbOk = dbResult.status === 'fulfilled';
    const redisOk = redisResult.status === 'fulfilled';
    const dependencies = {
      database: dbOk ? 'ok' : 'down',
      redis: redisOk ? 'ok' : 'down',
    };

    if (dbOk && redisOk) {
      return { ok: true, dependencies };
    }

    const code = !dbOk && !redisOk
      ? 'DEPENDENCY_UNAVAILABLE'
      : !dbOk
        ? 'DATABASE_UNAVAILABLE'
        : 'REDIS_UNAVAILABLE';

    return { ok: false, dependencies, code };
  };
}
