import { expect, test } from 'vitest';
import {
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_JWT_ISSUER,
  DEFAULT_JWT_TTL_SECONDS,
  DEFAULT_PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
  configErrorCode,
  readApiConfig,
  readAuthConfig,
  readConfig,
  readDatabaseConfig,
  readRedisConfig,
  readWorkerConfig,
} from '../../src/config/env.js';

const TEST_JWT_SECRET = 'a-very-long-test-jwt-secret-of-32-plus-chars';
const TEST_WEBHOOK_SECRET = 'whsec_test_secret';

test('reads the port without exposing unrelated variables', () => {
  expect(readConfig({ PORT: '3000', SECRET: 'private' })).toEqual({ PORT: 3000 });
});

test.each([undefined, '', '0', '65536', 'private'])('rejects missing or invalid port %s', PORT => {
  expect(() => readConfig({ PORT })).toThrow(/^Missing or invalid configuration: PORT$/);
});

test('reads API and worker configs with defaults in development', () => {
  const base = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/tomato',
    REDIS_URL: 'redis://127.0.0.1:6379',
    UNRELATED: 'private',
  };
  expect(readApiConfig({
    ...base,
    PORT: '3000',
    JWT_SECRET: TEST_JWT_SECRET,
    PAYMENT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  })).toEqual({
    PORT: 3000,
    NODE_ENV: 'development',
    DATABASE_URL: base.DATABASE_URL,
    REDIS_URL: base.REDIS_URL,
    DB_POOL_MAX: 5,
    JWT_SECRET: TEST_JWT_SECRET,
    JWT_ISSUER: DEFAULT_JWT_ISSUER,
    JWT_AUDIENCE: DEFAULT_JWT_AUDIENCE,
    JWT_TTL_SECONDS: DEFAULT_JWT_TTL_SECONDS,
    PAYMENT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    PAYMENT_WEBHOOK_TOLERANCE_SECONDS: DEFAULT_PAYMENT_WEBHOOK_TOLERANCE_SECONDS,
    ENABLE_EVAL_ACTORS: false,
    TRUST_PROXY: 'false',
  });
  expect(readApiConfig({
    ...base,
    PORT: '3000',
    JWT_SECRET: TEST_JWT_SECRET,
    PAYMENT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    TRUST_PROXY: '1',
  }).TRUST_PROXY).toBe('1');
  expect(() => readApiConfig({
    ...base,
    PORT: '3000',
    JWT_SECRET: TEST_JWT_SECRET,
    PAYMENT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    TRUST_PROXY: 'true',
  })).toThrow(/^Missing or invalid configuration: TRUST_PROXY$/);
  expect(readApiConfig({
    ...base,
    PORT: '3000',
    JWT_SECRET: TEST_JWT_SECRET,
    PAYMENT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    ENABLE_EVAL_ACTORS: 'true',
  }).ENABLE_EVAL_ACTORS).toBe(true);
  expect(() => readApiConfig({
    ...base,
    PORT: '3000',
    JWT_SECRET: TEST_JWT_SECRET,
    PAYMENT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    ENABLE_EVAL_ACTORS: 'yes',
  })).toThrow(/^Missing or invalid configuration: ENABLE_EVAL_ACTORS$/);
  expect(readAuthConfig({ JWT_SECRET: TEST_JWT_SECRET, UNRELATED: 'private' })).toEqual({
    JWT_SECRET: TEST_JWT_SECRET,
    JWT_ISSUER: DEFAULT_JWT_ISSUER,
    JWT_AUDIENCE: DEFAULT_JWT_AUDIENCE,
    JWT_TTL_SECONDS: DEFAULT_JWT_TTL_SECONDS,
  });
  expect(() => readAuthConfig({ JWT_SECRET: 'too-short-secret' })).toThrow(
    /^Missing or invalid configuration: JWT_SECRET$/,
  );
  expect(readWorkerConfig(base)).toEqual({
    NODE_ENV: 'development',
    DATABASE_URL: base.DATABASE_URL,
    REDIS_URL: base.REDIS_URL,
    DB_POOL_MAX: 5,
    WORKER_CONCURRENCY: 5,
    SURGE_ENABLED: false,
  });
  expect(readWorkerConfig({ ...base, SURGE_ENABLED: 'true' }).SURGE_ENABLED).toBe(true);
  expect(() => readWorkerConfig({ ...base, SURGE_ENABLED: 'yes' })).toThrow(
    /^Missing or invalid configuration: SURGE_ENABLED$/,
  );
  expect(readDatabaseConfig(base)).toEqual({
    DATABASE_URL: base.DATABASE_URL,
    DB_POOL_MAX: 5,
  });
  expect(readRedisConfig(base)).toEqual({
    NODE_ENV: 'development',
    REDIS_URL: base.REDIS_URL,
  });
});

test('requires TLS rediss URL in production without leaking credentials', () => {
  expect(() => readRedisConfig({
    NODE_ENV: 'production',
    REDIS_URL: 'redis://default:super-secret@redis.example.com:6379',
  })).toThrow(/^Missing or invalid configuration: REDIS_URL$/);

  expect(readRedisConfig({
    NODE_ENV: 'production',
    REDIS_URL: 'rediss://default:super-secret@redis.example.com:6380',
  })).toEqual({
    NODE_ENV: 'production',
    REDIS_URL: 'rediss://default:super-secret@redis.example.com:6380',
  });
});

test('rejects invalid URL protocols and maps stable error codes', () => {
  let caught;
  try {
    readDatabaseConfig({ DATABASE_URL: 'http://secret:password@localhost/db' });
  } catch (err) {
    caught = err;
  }
  expect(caught?.message).toBe('Missing or invalid configuration: DATABASE_URL');
  expect(caught?.message).not.toContain('password');
  expect(configErrorCode(caught)).toBe('INVALID_DATABASE_URL');

  let portErr;
  try {
    readApiConfig({ PORT: 'bad' });
  } catch (err) {
    portErr = err;
  }
  expect(configErrorCode(portErr)).toBe('INVALID_PORT');

  let multiErr;
  try {
    readWorkerConfig({ DATABASE_URL: 'bad', REDIS_URL: 'bad' });
  } catch (err) {
    multiErr = err;
  }
  expect(configErrorCode(multiErr)).toBe('INVALID_CONFIG');
});
