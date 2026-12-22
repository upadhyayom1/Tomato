// Atomically increments a fixed-window counter and sets its expiration on first hit.
const RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttlMs = redis.call('PTTL', KEYS[1])
if ttlMs < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttlMs = tonumber(ARGV[1])
end
return { current, ttlMs }
`;

export const DEFAULT_RATE_LIMIT_POLICIES = Object.freeze({
  'eval.actors': Object.freeze({ limit: 30, windowMs: 60_000, scope: 'ip', failMode: 'closed' }),
  'catalog.menu': Object.freeze({ limit: 600, windowMs: 60_000, scope: 'ip', failMode: 'open' }),
  'payments.webhook': Object.freeze({ limit: 600, windowMs: 60_000, scope: 'ip', failMode: 'open' }),
  'orders.create': Object.freeze({ limit: 120, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
  'orders.read': Object.freeze({ limit: 300, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
  'orders.status': Object.freeze({ limit: 300, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
  'orders.track': Object.freeze({ limit: 30, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
  'riders.location': Object.freeze({ limit: 60, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
  'riders.offers': Object.freeze({ limit: 600, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
  'riders.accept': Object.freeze({ limit: 120, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
  'support.ask': Object.freeze({ limit: 60, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
  'admin.ops': Object.freeze({ limit: 120, windowMs: 60_000, scope: 'actor', failMode: 'open' }),
});

export function buildRateLimitKey({ keyPrefix = 'rl', routeName, scope, identifier }) {
  return `${keyPrefix}:${routeName}:${scope}:${identifier}`;
}

export async function consumeRateLimit(redis, { key, limit, windowMs }) {
  const result = await redis.eval(
    RATE_LIMIT_LUA,
    1,
    key,
    String(Math.max(1, Math.floor(windowMs))),
  );
  const count = Number(result[0]);
  const ttlMs = Math.max(0, Number(result[1]));
  const retryAfterSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
  return {
    allowed: count <= limit,
    count,
    limit,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds,
    ttlMs,
  };
}
