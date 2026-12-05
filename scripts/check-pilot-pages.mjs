import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const candidates = [
  '../consumidor.html',
  '../loja.html',
  '../celula-tamboril.html',
  '../owner.html'
];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aybode-html-check-'));
let checked = 0;
try {
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    const match = html.match(/<script\s+type=["']module["']\s*>([\s\S]*?)<\/script>/i);
    if (!match) throw new Error(file + ': módulo JavaScript não encontrado.');
    const target = path.join(temp, path.basename(file) + '.mjs');
    fs.writeFileSync(target, match[1], 'utf8');
    const result = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(file + ': erro de sintaxe\n' + (result.stderr || result.stdout));
    }
    checked += 1;
  }
  if (!checked) throw new Error('Nenhuma interface HTML encontrada para validar.');
  process.stdout.write('Interfaces HTML validadas: ' + checked + '\n');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
