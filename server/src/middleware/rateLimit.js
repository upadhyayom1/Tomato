import { AppError } from '../errors/appError.js';
import {
  DEFAULT_RATE_LIMIT_POLICIES,
  buildRateLimitKey,
  consumeRateLimit,
} from '../infrastructure/redis/rateLimiter.js';
import { classifyErrorCode, log } from '../logger.js';

const NAMED_PROXY_SUBNETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

export function parseTrustProxy(value) {
  if (value === undefined || value === null || value === '' || value === 'false' || value === false) {
    return false;
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10) {
    return value;
  }
  if (typeof value === 'string') {
    if (/^\d+$/.test(value)) {
      const hops = Number(value);
      if (hops >= 0 && hops <= 10) return hops;
    }
    if (NAMED_PROXY_SUBNETS.has(value)) return value;
  }
  throw new Error('Invalid TRUST_PROXY value');
}

export function resolveRateLimitPolicy(routeName, overrides) {
  const base = DEFAULT_RATE_LIMIT_POLICIES[routeName];
  const override = overrides?.[routeName];
  if (!base && !override) return null;
  if (!override) return base;
  return { ...base, ...override };
}

export function createRateLimitMiddleware({
  redis,
  routeName,
  policies,
  keyPrefix = 'rl',
}) {
  const policy = resolveRateLimitPolicy(routeName, policies);

  return async function rateLimit(req, res, next) {
    if (!redis || typeof redis.eval !== 'function' || !policy || policy.enabled === false) {
      return next();
    }

    const scope = policy.scope === 'actor' ? 'actor' : 'ip';
    const identifier = scope === 'actor' && req.actor?.id
      ? req.actor.id
      : (req.ip || req.socket?.remoteAddress || 'unknown');
    const key = buildRateLimitKey({ keyPrefix, routeName, scope, identifier });

    try {
      const result = await consumeRateLimit(redis, {
        key,
        limit: policy.limit,
        windowMs: policy.windowMs,
      });

      res.set('X-RateLimit-Limit', String(result.limit));
      res.set('X-RateLimit-Remaining', String(result.remaining));

      if (!result.allowed) {
        res.set('Retry-After', String(result.retryAfterSeconds));
        return next(AppError.tooManyRequests(
          'RATE_LIMITED',
          'Too many requests. Please retry after the rate limit window resets.',
        ));
      }

      return next();
    } catch (err) {
      log.warn('rate_limit.unavailable', {
        dependency: 'redis',
        code: classifyErrorCode(err, 'REDIS_UNAVAILABLE'),
        requestId: res.locals.requestId,
        limit: policy.limit,
      });
      if (policy.failMode === 'closed') {
        return next(new AppError(
          503,
          'REDIS_UNAVAILABLE',
          'Rate limiting service is temporarily unavailable',
        ));
      }
      return next();
    }
  };
}
