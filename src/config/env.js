import { z } from 'zod';

const portField = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535));
const nodeEnvField = z.enum(['development', 'test', 'production']).default('development');
const poolMaxField = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(50)).default(5);
const concurrencyField = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(100)).default(5);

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

const basePortSchema = z.object({ PORT: portField });
const databaseSchema = z.object({
  DATABASE_URL: databaseUrlField,
  DB_POOL_MAX: poolMaxField,
});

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
}));

const workerSchema = withProductionTlsCheck(z.object({
  NODE_ENV: nodeEnvField,
  DATABASE_URL: databaseUrlField,
  REDIS_URL: redisUrlField,
  DB_POOL_MAX: poolMaxField,
  WORKER_CONCURRENCY: concurrencyField,
}));

const FIELD_ERROR_CODES = new Map([
  ['PORT', 'INVALID_PORT'],
  ['NODE_ENV', 'INVALID_NODE_ENV'],
  ['DATABASE_URL', 'INVALID_DATABASE_URL'],
  ['REDIS_URL', 'INVALID_REDIS_URL'],
  ['DB_POOL_MAX', 'INVALID_DB_POOL_MAX'],
  ['WORKER_CONCURRENCY', 'INVALID_WORKER_CONCURRENCY'],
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

export function readApiConfig(env) {
  return parseOrThrow(apiSchema, env);
}

export function readWorkerConfig(env) {
  return parseOrThrow(workerSchema, env);
}
