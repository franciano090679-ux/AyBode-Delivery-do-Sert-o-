import http from "node:http";
import { timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.PORT || 10000);
const MAX_BODY = 1_000_000;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_REQUESTS = 8;
const authAttempts = new Map();
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514";

const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Central de Inteligência | AyBode</title>
<style>
:root{font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#18212f;background:#f4f6f8}
*{box-sizing:border-box}body{margin:0;padding:24px}.wrap{max-width:900px;margin:auto}
header,.panel{background:white;border:1px solid #e1e6eb;border-radius:16px;padding:22px;margin-bottom:16px}
h1{margin:0 0 8px;font-size:25px}p{line-height:1.5;color:#526071}
label{display:block;font-weight:650;margin:14px 0 6px}input,textarea{width:100%;padding:12px;border:1px solid #cbd3dc;border-radius:9px;font:inherit}
textarea{min-height:190px;resize:vertical}button{margin-top:14px;background:#163d35;color:white;border:0;border-radius:9px;padding:12px 18px;font-weight:700}
button:disabled{opacity:.55}.muted{font-size:13px;color:#697586}.status{padding:10px;border-radius:8px;background:#f1f5f9}
.result{white-space:pre-wrap;overflow-wrap:anywhere;background:#f8fafc;border:1px solid #e1e6eb;border-radius:10px;padding:14px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}@media(max-width:680px){.grid{grid-template-columns:1fr}body{padding:12px}}
</style></head><body><main class="wrap">
<header><h1>Central de Inteligência Integrada</h1><p>AyBode Delivery do Sertão · ChatGPT + Claude</p><div id="status" class="status">Verificando configuração…</div></header>
<section class="panel"><h2>Análise cruzada</h2><p>Envie texto de edital, documento ou tarefa. Os dois modelos analisam separadamente. Confira fontes e decisões importantes antes de agir.</p>
<label for="token">Token de acesso</label><input id="token" type="password" autocomplete="off" placeholder="Token fornecido pelo administrador">
<label for="task">O que deve ser analisado?</label><input id="task" value="Analise o conteúdo, identifique riscos, inconsistências e pontos que exigem conferência. Não invente fatos ou fontes.">
<label for="content">Texto do documento</label><textarea id="content" placeholder="Cole aqui o texto que deseja analisar. Não envie senhas, dados bancários ou dados pessoais desnecessários."></textarea>
<button id="run">Enviar para análise dupla</button><p class="muted" id="msg">O documento será enviado aos provedores OpenAI e Anthropic quando as chaves estiverem configuradas no servidor.</p></section>
<section class="panel"><h2>Resultados</h2><div class="grid"><div><h3>ChatGPT / OpenAI</h3><div id="openai" class="result">Aguardando análise.</div></div><div><h3>Claude / Anthropic</h3><div id="claude" class="result">Aguardando análise.</div></div></div><h3>Conferência</h3><div id="comparison" class="result">A comparação aparecerá após as duas respostas.</div></section>
<p class="muted">Protótipo operacional independente. Não altera os sistemas nem bancos de dados existentes.</p>
</main><script>
const statusEl=document.getElementById('status');
fetch('/api/status').then(r=>r.json()).then(s=>{statusEl.textContent='Servidor online · OpenAI: '+(s.openaiConfigured?'configurada':'aguardando chave')+' · Claude: '+(s.anthropicConfigured?'configurado':'aguardando chave');}).catch(()=>statusEl.textContent='Não foi possível consultar o status.');
document.getElementById('run').addEventListener('click',async()=>{
 const btn=document.getElementById('run'),msg=document.getElementById('msg');
 const text=document.getElementById('content').value.trim();
 if(!text){msg.textContent='Cole o texto do documento antes de enviar.';return;}
 btn.disabled=true;msg.textContent='Enviando para os dois modelos…';
 for(const id of ['openai','claude','comparison'])document.getElementById(id).textContent='Analisando…';
 try{
  const res=await fetch('/api/analyze',{method:'POST',headers:{'Content-Type':'application/json','x-central-token':document.getElementById('token').value},body:JSON.stringify({task:document.getElementById('task').value,text})});
  const data=await res.json();if(!res.ok)throw new Error(data.error||'Falha na análise');
  document.getElementById('openai').textContent=data.openai;
  document.getElementById('claude').textContent=data.claude;
  document.getElementById('comparison').textContent=data.comparison;
  msg.textContent='Análise concluída. Verifique divergências e confirme informações em fontes oficiais.';
 }catch(e){msg.textContent='Erro: '+e.message;for(const id of ['openai','claude','comparison'])if(document.getElementById(id).textContent==='Analisando…')document.getElementById(id).textContent='Não concluído.';}
 finally{btn.disabled=false;}
});
</script></body></html>`;

function send(res, status, data, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", "permissions-policy": "camera=(), microphone=(), geolocation=()" });
  res.end(type.startsWith("text/html") ? data : JSON.stringify(data));
}
async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY) throw new Error("Corpo da requisição excede 1 MB.");
  }
  return JSON.parse(raw || "{}");
}
async function openaiReview(task, text) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model: OPENAI_MODEL, input: `${task}\n\nDOCUMENTO:\n${text}` })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "Erro na API OpenAI.");
  const output = (data.output || []).flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text).join("\n");
  return output || "A OpenAI não retornou texto.";
}
async function claudeReview(task, text) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: 3500, messages: [{ role: "user", content: `${task}\n\nDOCUMENTO:\n${text}` }] })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "Erro na API Anthropic.");
  return (data.content || []).filter(item => item.type === "text").map(item => item.text).join("\n") || "Claude não retornou texto.";
}
function tokenMatches(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided, "utf8"), b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}
function rateLimited(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const ip = (typeof forwarded === "string" ? forwarded.split(",")[0].trim() : req.socket.remoteAddress) || "unknown";
  const now = Date.now();
  const record = authAttempts.get(ip);
  if (!record || now - record.start >= AUTH_WINDOW_MS) {
    authAttempts.set(ip, { start: now, count: 1 });
    return false;
  }
  record.count += 1;
  return record.count > AUTH_MAX_REQUESTS;
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (req.method === "GET" && url.pathname === "/") return send(res, 200, html, "text/html; charset=utf-8");
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, service: "aybode-ai-central" });
  if (req.method === "GET" && url.pathname === "/api/status") return send(res, 200, {
    ok: true, openaiConfigured: Boolean(process.env.OPENAI_API_KEY),
    anthropicConfigured: Boolean(process.env.ANTHROPIC_API_KEY),
    protected: Boolean(process.env.CENTRAL_ACCESS_TOKEN)
  });
  if (req.method === "POST" && url.pathname === "/api/analyze") {
    if (rateLimited(req)) return send(res, 429, { error: "Muitas tentativas. Aguarde 15 minutos antes de tentar novamente." });
    if (!process.env.CENTRAL_ACCESS_TOKEN || !tokenMatches(req.headers["x-central-token"], process.env.CENTRAL_ACCESS_TOKEN))
      return send(res, 401, { error: "Token de acesso inválido ou ainda não configurado." });
    if (!process.env.OPENAI_API_KEY || !process.env.ANTHROPIC_API_KEY)
      return send(res, 503, { error: "Configure OPENAI_API_KEY e ANTHROPIC_API_KEY nos segredos do serviço Render." });
    try {
      const body = await readBody(req);
      const text = String(body.text || "").trim(), task = String(body.task || "Analise o documento com rigor.").trim();
      if (!text) return send(res, 400, { error: "O texto do documento é obrigatório." });
      const [a, b] = await Promise.allSettled([openaiReview(task, text), claudeReview(task, text)]);
      const openai = a.status === "fulfilled" ? a.value : `Falha: ${a.reason.message}`;
      const claude = b.status === "fulfilled" ? b.value : `Falha: ${b.reason.message}`;
      const comparison = a.status === "fulfilled" && b.status === "fulfilled"
        ? "As duas análises foram recebidas. Compare conclusões, evidências, datas e referências legais. Este sistema não declara automaticamente qual resposta está correta."
        : "Uma ou ambas as análises falharam. Confira a configuração e tente novamente.";
      return send(res, 200, { openai, claude, comparison, complete: a.status === "fulfilled" && b.status === "fulfilled" });
    } catch (error) { return send(res, 400, { error: error.message || "Falha ao processar solicitação." }); }
  }
  return send(res, 404, { error: "Rota não encontrada." });
});
server.listen(PORT, "0.0.0.0", () => console.log(`AI Central listening on ${PORT}`));
