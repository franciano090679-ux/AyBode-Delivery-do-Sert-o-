import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../demo/index.html', import.meta.url), 'utf8');
const match = html.match(/<script>([\s\S]*?)<\/script>/i);
const script = match?.[1] ?? '';
test('demo has a valid inline JavaScript program', () => {
  assert.ok(match, 'inline script must exist');
  assert.doesNotThrow(() => new vm.Script(script));
});
test('demo exposes all four intended profiles', () => {
  for (const role of ['cliente', 'loja', 'entregador', 'admin']) {
    assert.ok(html.includes('data-role="' + role + '"'));
    assert.ok(html.includes('id="' + role + '"'));
  }
});
test('demo clearly identifies simulated operations and no real payment', () => {
  assert.ok(html.includes('AMBIENTE DE DEMONSTRAÇÃO'));
  assert.ok(html.includes('Nenhuma cobrança será feita'));
  assert.ok(html.includes('gateway Pix'));
  assert.ok(html.includes('dados fictícios'));
});
test('demo does not connect to production services', () => {
  for (const domain of ['supabase.co', 'onrender.com', 'whatsapp.com', 'api.stripe.com']) {
    assert.ok(!html.toLowerCase().includes(domain), 'unexpected external service: ' + domain);
  }
  assert.ok(!script.includes('fetch('));
  assert.ok(!script.includes('XMLHttpRequest'));
  assert.ok(!script.includes('WebSocket'));
});
