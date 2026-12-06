import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const files = ["index.html", "central-comando.html", "celulas/index.html"];
let checked = 0;
for (const file of files) {
  const html = readFileSync(new URL("../" + file, import.meta.url), "utf8");
  const tags = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)];
  for (const [, attributes, source] of tags) {
    if (/\\bsrc\\s*=/.test(attributes)) continue;
    if (!source.trim()) continue;
    const isModule = /\\btype\\s*=\\s*["']module["']/i.test(attributes);
    const args = ["--check", ...(isModule ? ["--input-type=module"] : [])];
    const result = spawnSync(process.execPath, args, { input: source, encoding: "utf8" });
    if (result.status !== 0) {
      process.stderr.write("\\nFalha de sintaxe em " + file + ":\\n" + (result.stderr || result.stdout));
      process.exit(result.status || 1);
    }
    checked++;
  }
}
console.log("Sintaxe JavaScript aprovada em " + checked + " bloco(s) inline.");
