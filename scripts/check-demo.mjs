import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../demo/index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\\s\\S]*?)<\\/script>/gi)].map(m => m[1]);
test('demo has a single valid inline JavaScript program', () => {
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new vm.Script(scripts[0]));
});
test('demo exposes all four intended profiles', () => {
  for (const role of ['cliente', 'loja', 'entregador', 'admin']) {
    assert.match(html, new RegExp('data-role="' + role + '"'));
    assert.match(html, new RegExp('id="' + role + '"'));
  }
});
test('demo clearly identifies simulated operations and no real payment', () => {
  assert.match(html, /AMBIENTE DE DEMONSTRAÇÃO/);
  assert.match(html, /Nenhuma cobrança será feita/);
  assert.match(html, /gateway Pix/);
  assert.match(html, /dados fictícios/);
});
test('demo does not connect to production services', () => {
  assert.doesNotMatch(html, /supabase\\.co|onrender\\.com|whatsapp\\.com|api\\.stripe\\.com/i);
  assert.doesNotMatch(scripts[0], /fetch\\s*\\(|XMLHttpRequest|WebSocket/);
});
