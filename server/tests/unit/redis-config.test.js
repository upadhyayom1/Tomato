import { expect, test } from 'vitest';
import { buildRedisOptions } from '../../src/infrastructure/redis/client.js';

test('configures bounded retries and offline queue disabled for API and queue clients', () => {
  const command = buildRedisOptions('redis://127.0.0.1:6379', 'command');
  expect(command.maxRetriesPerRequest).toBe(2);
  expect(command.enableOfflineQueue).toBe(false);
  expect(command.commandTimeout).toBe(2000);
  expect(command.lazyConnect).toBe(true);
  expect(command.tls).toBeUndefined();

  const queue = buildRedisOptions('redis://127.0.0.1:6379', 'queue');
  expect(queue.maxRetriesPerRequest).toBe(2);
  expect(queue.enableOfflineQueue).toBe(false);
  expect(queue.commandTimeout).toBe(3000);
});

test('configures dedicated blocking worker and subscriber clients', () => {
  const worker = buildRedisOptions('redis://127.0.0.1:6379', 'worker');
  expect(worker.maxRetriesPerRequest).toBeNull();
  expect(worker.enableOfflineQueue).toBe(true);
  expect(worker.commandTimeout).toBeUndefined();

  const subscriber = buildRedisOptions('redis://127.0.0.1:6379', 'subscriber');
  expect(subscriber.maxRetriesPerRequest).toBeNull();
  expect(subscriber.enableReadyCheck).toBe(true);
});

test('enables verified TLS 1.2+ with SNI for rediss URLs', () => {
  const opts = buildRedisOptions('rediss://default:secret@cache.example.com:6380', 'worker');
  expect(opts.tls).toEqual({
    servername: 'cache.example.com',
    minVersion: 'TLSv1.2',
  });
  expect(opts.tls.rejectUnauthorized).not.toBe(false);
});
