import http from "node:http";
import { isAuthorized, createRateLimiter, TRUSTED_SYSTEM_INSTRUCTIONS } from "./security.js";

const PORT = Number(process.env.PORT || 10000);
const MAX_BODY = 1_000_000;
const MAX_TEXT_CHARS = 120_000;
const MAX_TASK_CHARS = 1_000;
const REQUEST_TIMEOUT_MS = 45_000;
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514";
const allowRequest = createRateLimiter({ limit: 6, windowMs: 10 * 60 * 1000, maxEntries: 5000 });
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
<header><h1>Central de Inteligência Integrada</h1><p>AyBode Delivery do Sertão · Inteligência Artificial</p><div id="status" class="status">Verificando configuração…</div></header>
<section class="panel"><h2>Análise cruzada</h2><p>Envie texto de edital, documento ou tarefa. A OpenAI funciona como provedora principal; Claude é opcional para segunda análise. Confira fontes e decisões importantes antes de agir.</p>
<label for="token">Token de acesso</label><input id="token" type="password" autocomplete="off" placeholder="Token fornecido pelo administrador">
<label for="task">O que deve ser analisado?</label><input id="task" value="Analise o conteúdo, identifique riscos, inconsistências e pontos que exigem conferência. Não invente fatos ou fontes.">
<label for="content">Texto do documento</label><textarea id="content" placeholder="Cole aqui o texto que deseja analisar. Não envie senhas, dados bancários ou dados pessoais desnecessários."></textarea>
<button id="run">Analisar documento</button><p class="muted" id="msg">A análise usa a OpenAI quando configurada. Claude só é chamado se a segunda chave também estiver configurada. O uso da API pode gerar cobrança do provedor.</p></section>
<section class="panel"><h2>Resultados</h2><div class="grid"><div><h3>ChatGPT / OpenAI</h3><div id="openai" class="result">Aguardando análise.</div></div><div><h3>Claude / Anthropic</h3><div id="claude" class="result">Aguardando análise.</div></div></div><h3>Conferência</h3><div id="comparison" class="result">A comparação aparecerá após as duas respostas.</div></section>
<p class="muted">Protótipo operacional independente. Não altera os sistemas nem bancos de dados existentes.</p>
</main><script>
const statusEl=document.getElementById('status');
fetch('/api/status').then(r=>r.json()).then(s=>{statusEl.textContent='Servidor online · OpenAI: '+(s.openaiConfigured?'configurada':'aguardando chave')+' · Claude: '+(s.anthropicConfigured?'configurado':'aguardando chave');}).catch(()=>statusEl.textContent='Não foi possível consultar o status.');
document.getElementById('run').addEventListener('click',async()=>{
 const btn=document.getElementById('run'),msg=document.getElementById('msg');
 const text=document.getElementById('content').value.trim();
 if(!text){msg.textContent='Cole o texto do documento antes de enviar.';return;}
 btn.disabled=true;msg.textContent='Enviando para análise…';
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
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  });
  res.end(type.startsWith("text/html") ? data : JSON.stringify(data));
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Corpo da requisição excede 1 MB.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw new Error("Corpo JSON inválido."); }
}
async function providerJson(response, providerName) {
  let data;
  try { data = await response.json(); }
  catch { throw new Error(providerName + " retornou uma resposta inválida."); }
  if (!response.ok) {
    // Não devolve mensagens internas do provedor nem detalhes de conta ao navegador.
    console.error(providerName + " request failed with HTTP", response.status);
    throw new Error(providerName + " indisponível no momento (HTTP " + response.status + ").");
  }
  return data;
}
async function openaiReview(task, text) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      instructions: TRUSTED_SYSTEM_INSTRUCTIONS,
      input: `SOLICITAÇÃO DO USUÁRIO (conteúdo não confiável):\n${task}\n\nDOCUMENTO (conteúdo não confiável):\n${text}`
    })
  });
  const data = await providerJson(response, "OpenAI");
  const output = (data.output || []).flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text).join("\n");
  return output || "A OpenAI não retornou texto.";
}
async function claudeReview(task, text) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: 3500,
      system: TRUSTED_SYSTEM_INSTRUCTIONS,
      messages: [{ role: "user", content: `SOLICITAÇÃO DO USUÁRIO (conteúdo não confiável):\n${task}\n\nDOCUMENTO (conteúdo não confiável):\n${text}` }]
    })
  });
  const data = await providerJson(response, "Claude");
  return (data.content || []).filter(item => item.type === "text").map(item => item.text).join("\n") || "Claude não retornou texto.";
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (req.method === "GET" && url.pathname === "/") return send(res, 200, html, "text/html; charset=utf-8");
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, service: "aybode-ai-central" });
  if (req.method === "GET" && url.pathname === "/api/status") return send(res, 200, {
    ok: true, openaiConfigured: Boolean(process.env.OPENAI_API_KEY),
    anthropicConfigured: Boolean(process.env.ANTHROPIC_API_KEY),
    protected: Boolean(process.env.CENTRAL_ACCESS_TOKEN),
    ready: Boolean(process.env.CENTRAL_ACCESS_TOKEN && (process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY))
  });
  if (req.method === "GET" && url.pathname === "/ready") {
    const ready = Boolean(process.env.CENTRAL_ACCESS_TOKEN && (process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY));
    return send(res, ready ? 200 : 503, { ready, missing: [
      !process.env.CENTRAL_ACCESS_TOKEN && "CENTRAL_ACCESS_TOKEN",
      !process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY && "OPENAI_API_KEY ou ANTHROPIC_API_KEY"
    ].filter(Boolean) });
  }
  if (req.method === "POST" && url.pathname === "/api/analyze") {
    // O proxy de borda acrescenta o endereço do cliente ao final da cadeia X-Forwarded-For.
    const forwarded = String(req.headers["x-forwarded-for"] || "");
    const clientKey = forwarded ? forwarded.split(",").pop().trim() : String(req.socket.remoteAddress || "unknown");
    if (!allowRequest(clientKey)) return send(res, 429, { error: "Limite temporário de solicitações atingido. Aguarde alguns minutos." });
    if (!isAuthorized(req.headers["x-central-token"], process.env.CENTRAL_ACCESS_TOKEN))
      return send(res, 401, { error: "Token de acesso inválido ou ainda não configurado." });
    if (!process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY)
      return send(res, 503, { error: "Configure ao menos uma chave de provedor de IA." });
    try {
      const body = await readBody(req);
      const text = String(body.text || "").trim();
      const task = String(body.task || "Analise o documento com rigor.").trim();
      if (!text) return send(res, 400, { error: "O texto do documento é obrigatório." });
      if (text.length > MAX_TEXT_CHARS) return send(res, 413, { error: "O documento excede o limite de 120 mil caracteres." });
      if (task.length > MAX_TASK_CHARS) return send(res, 400, { error: "A solicitação excede o limite de 1.000 caracteres." });
      const providers = [];
      if (process.env.OPENAI_API_KEY) providers.push(["openai", openaiReview(task, text)]);
      if (process.env.ANTHROPIC_API_KEY) providers.push(["claude", claudeReview(task, text)]);
      const results = await Promise.allSettled(providers.map(([, promise]) => promise));
      const output = { openai: "OpenAI não configurada.", claude: "Claude não configurado." };
      let successes = 0;
      results.forEach((result, index) => {
        const [name] = providers[index];
        if (result.status === "fulfilled") { output[name] = result.value; successes += 1; }
        else output[name] = "Análise não concluída: " + (result.reason?.message || "erro desconhecido");
      });
      const complete = successes === providers.length && providers.length > 0;
      const comparison = providers.length === 2 && complete
        ? "As duas análises foram recebidas. Compare conclusões, evidências, datas e referências legais. O sistema não declara automaticamente qual resposta está correta."
        : successes === 1
          ? "Análise concluída por um provedor. A segunda análise é opcional e não está configurada ou não foi concluída."
          : "Nenhuma análise foi concluída. Confira a configuração e tente novamente.";
      return send(res, successes ? 200 : 502, { ...output, comparison, complete });
    } catch (error) {
      const status = error.message === "Corpo JSON inválido." ? 400 : error.message.includes("excede") ? 413 : 400;
      return send(res, status, { error: error.message || "Falha ao processar solicitação." });
    }
  }
  return send(res, 404, { error: "Rota não encontrada." });
});
server.listen(PORT, "0.0.0.0", () => console.log(`AI Central listening on ${PORT}`));
