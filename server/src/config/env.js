import { z } from 'zod';

export const DEFAULT_JWT_ISSUER = 'tomato-live';
export const DEFAULT_JWT_AUDIENCE = 'tomato-live-api';
export const DEFAULT_JWT_TTL_SECONDS = 3600;
export const DEFAULT_PAYMENT_WEBHOOK_TOLERANCE_SECONDS = 300;
export const MIN_JWT_SECRET_LENGTH = 32;

const portField = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535));
const nodeEnvField = z.enum(['development', 'test', 'production']).default('development');
const poolMaxField = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(50)).default(5);
const concurrencyField = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).default(5);
const evalActorsFlagField = z
  .enum(['true', 'false'])
  .default('false')
  .transform(value => value === 'true');
const surgeEnabledFlagField = z
  .enum(['true', 'false'])
  .default('false')
  .transform(value => value === 'true');
const trustProxyField = z
  .string()
  .default('false')
  .refine(
    value => value === 'false'
      || ['loopback', 'linklocal', 'uniquelocal'].includes(value)
      || (/^\d+$/.test(value) && Number(value) >= 0 && Number(value) <= 10),
    'Invalid TRUST_PROXY value',
  );
const paymentWebhookSecretField = z.string().min(1);
const paymentWebhookToleranceField = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.int().min(30).max(3600))
  .default(DEFAULT_PAYMENT_WEBHOOK_TOLERANCE_SECONDS);
const jwtSecretField = z.string().min(MIN_JWT_SECRET_LENGTH);
const jwtIssuerField = z.string().min(1).default(DEFAULT_JWT_ISSUER);
const jwtAudienceField = z.string().min(1).default(DEFAULT_JWT_AUDIENCE);
const jwtTtlSecondsField = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.int().min(60).max(86400))
  .default(DEFAULT_JWT_TTL_SECONDS);

function isValidUrlProtocol(value, allowedProtocols) {
  try {
    const parsed = new URL(value);
    return allowedProtocols.includes(parsed.protocol);
  } catch {
    return false;
  }
}

const databaseUrlField = z.string().min(1).refine(
  value => isValidUrlProtocol(value, ['postgres:', 'postgresql:']),
  'Invalid DATABASE_URL protocol',
);

const redisUrlField = z.string().min(1).refine(
  value => isValidUrlProtocol(value, ['redis:', 'rediss:']),
  'Invalid REDIS_URL protocol',
);

function parseOrThrow(schema, env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map(issue => issue.path.join('.')))];
    const err = new Error('Missing or invalid configuration: ' + fields.join(', '));
    err.fields = fields;
    throw err;
  }
  return result.data;
}

function withProductionTlsCheck(schema) {
  return schema.superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production' && !data.REDIS_URL.startsWith('rediss://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['REDIS_URL'],
        message: 'TLS rediss:// URL is required in production',
      });
    }
  });
}

const basePortSchema = z.object({ PORT: portField });
const databaseSchema = z.object({
  DATABASE_URL: databaseUrlField,
  DB_POOL_MAX: poolMaxField,
});
const authSchema = z.object({
  JWT_SECRET: jwtSecretField,
  JWT_ISSUER: jwtIssuerField,
  JWT_AUDIENCE: jwtAudienceField,
  JWT_TTL_SECONDS: jwtTtlSecondsField,
});

const redisSchema = withProductionTlsCheck(z.object({
  NODE_ENV: nodeEnvField,
  REDIS_URL: redisUrlField,
}));

const apiSchema = withProductionTlsCheck(z.object({
  PORT: portField,
  NODE_ENV: nodeEnvField,
  DATABASE_URL: databaseUrlField,
  REDIS_URL: redisUrlField,
  DB_POOL_MAX: poolMaxField,
  JWT_SECRET: jwtSecretField,
  JWT_ISSUER: jwtIssuerField,
  JWT_AUDIENCE: jwtAudienceField,
  JWT_TTL_SECONDS: jwtTtlSecondsField,
  PAYMENT_WEBHOOK_SECRET: paymentWebhookSecretField,
  PAYMENT_WEBHOOK_TOLERANCE_SECONDS: paymentWebhookToleranceField,
  ENABLE_EVAL_ACTORS: evalActorsFlagField,
  TRUST_PROXY: trustProxyField,
}));

const workerSchema = withProductionTlsCheck(z.object({
  NODE_ENV: nodeEnvField,
  DATABASE_URL: databaseUrlField,
  REDIS_URL: redisUrlField,
  DB_POOL_MAX: poolMaxField,
  WORKER_CONCURRENCY: concurrencyField,
  SURGE_ENABLED: surgeEnabledFlagField,
}));

const FIELD_ERROR_CODES = new Map([
  ['PORT', 'INVALID_PORT'],
  ['NODE_ENV', 'INVALID_NODE_ENV'],
  ['DATABASE_URL', 'INVALID_DATABASE_URL'],
  ['REDIS_URL', 'INVALID_REDIS_URL'],
  ['DB_POOL_MAX', 'INVALID_DB_POOL_MAX'],
  ['WORKER_CONCURRENCY', 'INVALID_WORKER_CONCURRENCY'],
  ['JWT_SECRET', 'INVALID_JWT_SECRET'],
  ['JWT_ISSUER', 'INVALID_JWT_ISSUER'],
  ['JWT_AUDIENCE', 'INVALID_JWT_AUDIENCE'],
  ['JWT_TTL_SECONDS', 'INVALID_JWT_TTL_SECONDS'],
  ['PAYMENT_WEBHOOK_SECRET', 'INVALID_PAYMENT_WEBHOOK_SECRET'],
  ['PAYMENT_WEBHOOK_TOLERANCE_SECONDS', 'INVALID_PAYMENT_WEBHOOK_TOLERANCE_SECONDS'],
  ['ENABLE_EVAL_ACTORS', 'INVALID_ENABLE_EVAL_ACTORS'],
  ['SURGE_ENABLED', 'INVALID_SURGE_ENABLED'],
  ['TRUST_PROXY', 'INVALID_TRUST_PROXY'],
]);

export function configErrorCode(err) {
  const fields = Array.isArray(err?.fields) ? err.fields : [];
  // Keep PORT reporting stable even when other variables are also unset.
  if (fields.includes('PORT')) return 'INVALID_PORT';
  if (fields.length === 1 && FIELD_ERROR_CODES.has(fields[0])) {
    return FIELD_ERROR_CODES.get(fields[0]);
  }
  return 'INVALID_CONFIG';
}

export function readConfig(env) {
  return parseOrThrow(basePortSchema, env);
}

export function readDatabaseConfig(env) {
  return parseOrThrow(databaseSchema, env);
}

export function readRedisConfig(env) {
  return parseOrThrow(redisSchema, env);
}

export function readAuthConfig(env) {
  return parseOrThrow(authSchema, env);
}

export function readApiConfig(env) {
  return parseOrThrow(apiSchema, env);
}

export function readWorkerConfig(env) {
  return parseOrThrow(workerSchema, env);
}
