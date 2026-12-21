import { expect, test } from 'vitest';
import { readConfig } from '../../src/config/env.js';

test('reads the port without exposing unrelated variables', () => {
  expect(readConfig({ PORT: '3000', SECRET: 'private' })).toEqual({ PORT: 3000 });
});

test.each([undefined, '', '0', '65536', 'private'])('rejects missing or invalid port %s', PORT => {
  expect(() => readConfig({ PORT })).toThrow(/^Missing or invalid configuration: PORT$/);
});
