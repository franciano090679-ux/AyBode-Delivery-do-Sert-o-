import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAllowedOrigins, isAllowedOrigin } from '../cors-policy.js';

test('empty CORS configuration denies cross-origin browser requests', () => {
  const allowed = parseAllowedOrigins('');
  assert.deepEqual(allowed, []);
  assert.equal(isAllowedOrigin('https://attacker.example', allowed), false);
  assert.equal(isAllowedOrigin(undefined, allowed), true);
});

test('allows only explicitly configured origins', () => {
  const allowed = parseAllowedOrigins('https://aybode.example, https://loja.aybode.example,https://aybode.example');
  assert.deepEqual(allowed, ['https://aybode.example', 'https://loja.aybode.example']);
  assert.equal(isAllowedOrigin('https://aybode.example', allowed), true);
  assert.equal(isAllowedOrigin('https://attacker.example', allowed), false);
});
