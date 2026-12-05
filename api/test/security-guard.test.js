import test from 'node:test';
import assert from 'node:assert/strict';
import { detectSecuritySignals } from '../security-guard.js';

test('detects path traversal probes without storing request payloads', () => {
  const signals = detectSecuritySignals({
    originalUrl: '/api/../../.env',
    headers: { 'user-agent': 'Mozilla/5.0' },
    body: {}
  });
  assert.ok(signals.includes('path_traversal'));
  assert.ok(signals.includes('common_scanner_path'));
});

test('detects common SQL injection probes', () => {
  const signals = detectSecuritySignals({
    originalUrl: '/api/search',
    headers: { 'user-agent': 'Mozilla/5.0' },
    body: { search: '1 UNION SELECT * FROM users' }
  });
  assert.ok(signals.includes('sql_injection_probe'));
});

test('does not flag ordinary Portuguese consumer messages', () => {
  const signals = detectSecuritySignals({
    originalUrl: '/api/sales/assistant',
    headers: { 'user-agent': 'Mozilla/5.0' },
    body: { message: 'Quais lojas vendem água mineral em Tamboril?' }
  });
  assert.deepEqual(signals, []);
});

test('detects script injection probes', () => {
  const signals = detectSecuritySignals({
    originalUrl: '/api/contact',
    headers: { 'user-agent': 'Mozilla/5.0' },
    body: { message: '<script>alert(1)</script>' }
  });
  assert.ok(signals.includes('script_injection_probe'));
});
