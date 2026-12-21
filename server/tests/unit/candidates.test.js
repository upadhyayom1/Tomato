import { expect, test } from 'vitest';
import {
  DEFAULT_RETRY_BACKOFF_SECONDS,
  computeDispatchRetryBackoffSeconds,
} from '../../src/modules/dispatch/candidates.js';

test('bounds dispatch retry backoff strictly to the configured schedule', () => {
  expect(computeDispatchRetryBackoffSeconds(-1)).toBe(DEFAULT_RETRY_BACKOFF_SECONDS[0]);
  expect(computeDispatchRetryBackoffSeconds(0)).toBe(5);
  expect(computeDispatchRetryBackoffSeconds(1)).toBe(10);
  expect(computeDispatchRetryBackoffSeconds(2)).toBe(20);
  expect(computeDispatchRetryBackoffSeconds(3)).toBe(30);
  expect(computeDispatchRetryBackoffSeconds(4)).toBe(60);
  expect(computeDispatchRetryBackoffSeconds(99)).toBe(60);
});
