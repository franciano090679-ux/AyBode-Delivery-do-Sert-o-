import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const html = readFileSync('index.html', 'utf8');
const scripts = [...html.matchAll(/<script\\b[^>]*type=["']module["'][^>]*>([\\s\\S]*?)<\\/script>/gi)];
if (!scripts.length) throw new Error('Nenhum script de módulo foi encontrado em index.html.');

for (const [index, match] of scripts.entries()) {
  const result = spawnSync(process.execPath, ['--check', '--input-type=module'], {
    input: match[1],
    encoding: 'utf8'
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || ('Falha ao validar o módulo ' + (index + 1)));
    process.exit(result.status || 1);
  }
}

for (const required of ['async function loadAdminRegistrations()', 'async function loadAdminDispatch()', '/api/admin/dispatch-recommendations', '/api/admin/orders/']) {
  if (!html.includes(required)) throw new Error('Integração administrativa ausente: ' + required);
}
process.stdout.write('Módulo JavaScript e integração do painel administrativo: sintaxe válida.\\n');
