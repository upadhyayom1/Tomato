import Redis from 'ioredis';
import { classifyErrorCode, log } from '../../logger.js';
import { withTimeout } from '../timeouts.js';

const ROLE_OPTIONS = {
  command: {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    connectTimeout: 3000,
    commandTimeout: 2000,
  },
  queue: {
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    connectTimeout: 3000,
    commandTimeout: 3000,
  },
  worker: {
    maxRetriesPerRequest: null,
    enableOfflineQueue: true,
    connectTimeout: 5000,
  },
  subscriber: {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    connectTimeout: 5000,
  },
};

function boundedRetryStrategy(times) {
  return Math.min(times * 200, 3000);
}

export function buildRedisOptions(redisUrl, role) {
  const roleOptions = ROLE_OPTIONS[role];
  if (!roleOptions) {
    throw new Error(`Unknown Redis client role: ${role}`);
  }
  const parsed = new URL(redisUrl);
  const options = {
    lazyConnect: true,
    retryStrategy: boundedRetryStrategy,
    ...roleOptions,
  };
  if (parsed.protocol === 'rediss:') {
    options.tls = {
      servername: parsed.hostname,
      minVersion: 'TLSv1.2',
    };
  }
  return options;
}

function createRedisClient(redisUrl, role) {
  const client = new Redis(redisUrl, buildRedisOptions(redisUrl, role));
  let lastLoggedCode = null;
  let closing = false;

  client.on('error', err => {
    if (closing) return;
    const code = classifyErrorCode(err, 'REDIS_ERROR');
    if (code === lastLoggedCode) return;
    lastLoggedCode = code;
    log.error('redis.connection_error', { dependency: 'redis', role, code });
  });

  client.on('ready', () => {
    const recovered = lastLoggedCode !== null;
    lastLoggedCode = null;
    if (recovered) {
      log.info('redis.reconnected', { dependency: 'redis', role });
    }
  });

  client.once('end', () => {
    closing = true;
  });

  // Expose a flag helper so closeRedisClient suppresses expected shutdown errors.
  Object.defineProperty(client, '_markClosing', {
    value: () => {
      closing = true;
    },
    enumerable: false,
  });

  return client;
}

export function createApiRedisClient(redisUrl) {
  return createRedisClient(redisUrl, 'command');
}

export function createQueueClient(redisUrl) {
  return createRedisClient(redisUrl, 'queue');
}

export function createWorkerRedisClient(redisUrl) {
  return createRedisClient(redisUrl, 'worker');
}

export function createSubscriberRedisClient(redisUrl) {
  return createRedisClient(redisUrl, 'subscriber');
}

export async function ensureRedisConnected(client, timeoutMs = 3000) {
  if (client.status === 'ready') return;
  if (client.status === 'wait') {
    await withTimeout(client.connect(), timeoutMs, 'TIMEOUT');
    return;
  }
  if (client.status === 'connecting' || client.status === 'connect' || client.status === 'reconnecting') {
    await withTimeout(
      new Promise((resolve, reject) => {
        const onReady = () => {
          cleanup();
          resolve();
        };
        const onClose = () => {
          cleanup();
          const err = new Error('REDIS_UNAVAILABLE');
          err.code = 'REDIS_UNAVAILABLE';
          reject(err);
        };
        const cleanup = () => {
          client.off('ready', onReady);
          client.off('close', onClose);
          client.off('end', onClose);
        };
        client.once('ready', onReady);
        client.once('close', onClose);
        client.once('end', onClose);
      }),
      timeoutMs,
      'TIMEOUT',
    );
  }
}

export async function pingRedis(client, timeoutMs = 2000) {
  if (client.status === 'wait') {
    await ensureRedisConnected(client, timeoutMs);
  }
  if (client.status !== 'ready') {
    const err = new Error('REDIS_UNAVAILABLE');
    err.code = 'REDIS_UNAVAILABLE';
    throw err;
  }
  const reply = await withTimeout(client.ping(), timeoutMs, 'TIMEOUT');
  if (reply !== 'PONG') {
    const err = new Error('REDIS_UNAVAILABLE');
    err.code = 'REDIS_UNAVAILABLE';
    throw err;
  }
  return true;
}

export async function checkNoEvictionPolicy(client) {
  try {
    const result = await withTimeout(client.config('GET', 'maxmemory-policy'), 2000, 'TIMEOUT');
    const policy = Array.isArray(result) && result.length >= 2 ? result[1] : null;
    if (!policy) return { verified: false, policy: null, safe: null };
    if (policy === 'noeviction') {
      return { verified: true, policy, safe: true };
    }
    log.warn('redis.eviction_policy_unsafe', {
      dependency: 'redis',
      policy: typeof policy === 'string' ? policy : 'unknown',
      code: 'EVICTION_ENABLED',
    });
    return { verified: true, policy, safe: false };
  } catch (err) {
    log.warn('redis.eviction_policy_unverified', {
      dependency: 'redis',
      code: classifyErrorCode(err, 'CONFIG_UNAVAILABLE'),
    });
    return { verified: false, policy: null, safe: null };
  }
}

export async function closeRedisClient(client, timeoutMs = 1500) {
  if (!client) return;
  client._markClosing?.();
  if (client.status === 'end' || client.status === 'close' || client.status === 'wait') {
    client.disconnect();
    return;
  }
  try {
    await withTimeout(client.quit(), timeoutMs, 'TIMEOUT');
  } catch {
    client.disconnect();
  }
}
