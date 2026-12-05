(() => {
  const API = 'https://aybode-delivery-api.onrender.com';
  if (document.getElementById('aybode-sales-robot')) return;
  const style = document.createElement('style');
  style.textContent = `
  #aybode-sales-robot{position:fixed;right:18px;bottom:18px;z-index:9999;font-family:Arial,sans-serif}
  #aybode-sales-robot button{cursor:pointer}
  #aybode-robot-open{border:0;border-radius:999px;background:#941d22;color:#fff;padding:14px 18px;font-weight:800;box-shadow:0 8px 28px #241e1a35}
  #aybode-robot-panel{display:none;width:min(350px,calc(100vw - 28px));height:440px;max-height:70vh;background:#fff;border:1px solid #eadfce;border-radius:18px;box-shadow:0 20px 60px #241e1a35;overflow:hidden;margin-bottom:10px}
  #aybode-robot-panel.open{display:flex;flex-direction:column}
  #aybode-robot-head{background:#241e1a;color:#fff;padding:14px 16px;font-weight:800;display:flex;justify-content:space-between;align-items:center}
  #aybode-robot-head small{display:block;color:#e9b746;font-size:11px;font-weight:600;margin-top:3px}
  #aybode-robot-close{border:0;background:transparent;color:#fff;font-size:22px}
  #aybode-robot-messages{padding:14px;display:flex;flex:1;flex-direction:column;gap:9px;overflow:auto;background:#fffaf3}
  .aybode-bubble{max-width:88%;padding:10px 12px;border-radius:13px;font-size:13px;line-height:1.45;white-space:pre-wrap}
  .aybode-bubble.bot{align-self:flex-start;background:#f1e8dc;color:#30271f}
  .aybode-bubble.user{align-self:flex-end;background:#941d22;color:#fff}
  #aybode-robot-contact{padding:9px 12px 2px;background:#fffaf3;font-size:11px;color:#665d54}#aybode-robot-contact input[type=text],#aybode-robot-contact input[type=tel]{width:100%;border:1px solid #e2d8cd;border-radius:8px;padding:7px;margin:4px 0;font-size:11px}#aybode-robot-consent{display:flex;gap:6px;align-items:flex-start;margin:5px 0 2px}#aybode-robot-consent input{margin:2px 0 0}#aybode-robot-form{display:flex;gap:7px;padding:10px;border-top:1px solid #eee4d8;background:#fff}
  #aybode-robot-input{min-width:0;flex:1;border:1px solid #e2d8cd;border-radius:10px;padding:11px;font-size:13px}
  #aybode-robot-send{border:0;border-radius:10px;background:#941d22;color:#fff;padding:0 14px;font-weight:800}
  #aybode-robot-note{font-size:10px;color:#82786d;padding:0 12px 9px;background:#fff}
  `;
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.id = 'aybode-sales-robot';
  root.innerHTML = `
    <section id="aybode-robot-panel" aria-label="Atendimento do AyBode">
      <header id="aybode-robot-head"><div>🤠 Robô Vendedor<small>AyBode Delivery do Sertão</small></div><button id="aybode-robot-close" aria-label="Fechar">×</button></header>
      <div id="aybode-robot-messages" aria-live="polite"><div class="aybode-bubble bot">Olá! Sou o Robô Vendedor do AyBode. Posso explicar como funciona para clientes, lojistas, entregadores e vendedores parceiros. Como posso ajudar?</div></div>
      <details id="aybode-robot-contact"><summary>Quero receber retorno da equipe (opcional)</summary><input id="aybode-robot-name" type="text" maxlength="100" placeholder="Seu nome"><input id="aybode-robot-phone" type="tel" maxlength="20" placeholder="Seu WhatsApp"><label id="aybode-robot-consent"><input id="aybode-robot-optin" type="checkbox"><span>Autorizo o AyBode a usar meu contato para responder a esta solicitação.</span></label></details>
      <div id="aybode-robot-note">Não envie senhas, documentos ou dados bancários. Mensagens podem ser processadas pela Central de IA.</div>
      <form id="aybode-robot-form"><input id="aybode-robot-input" maxlength="500" placeholder="Digite sua dúvida..." autocomplete="off" required><button id="aybode-robot-send" type="submit">Enviar</button></form>
    </section>
    <button id="aybode-robot-open" type="button">💬 Falar com o AyBode</button>`;
  document.body.appendChild(root);
  const panel = root.querySelector('#aybode-robot-panel');
  const messages = root.querySelector('#aybode-robot-messages');
  const input = root.querySelector('#aybode-robot-input');
  let conversationToken = null;
  const sellerCode = new URLSearchParams(window.location.search).get('ref') || null;
  const add = (text, who) => {
    const bubble = document.createElement('div');
    bubble.className = 'aybode-bubble ' + who;
    bubble.textContent = text;
    messages.appendChild(bubble);
    messages.scrollTop = messages.scrollHeight;
  };
  root.querySelector('#aybode-robot-open').addEventListener('click', () => { panel.classList.add('open'); input.focus(); });
  root.querySelector('#aybode-robot-close').addEventListener('click', () => panel.classList.remove('open'));
  root.querySelector('#aybode-robot-form').addEventListener('submit', async event => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message) return;
    add(message, 'user');
    input.value = '';
    const waiting = document.createElement('div');
    waiting.className = 'aybode-bubble bot';
    waiting.textContent = 'Um instante...';
    messages.appendChild(waiting);
    try {
      const response = await fetch(API + '/api/sales/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, conversationToken, sellerCode, name: root.querySelector('#aybode-robot-name').value, phone: root.querySelector('#aybode-robot-phone').value, consentToContact: root.querySelector('#aybode-robot-optin').checked })
      });
      const data = await response.json();
      if (data.conversationToken) conversationToken = data.conversationToken;
      waiting.textContent = response.ok ? (data.reply || 'Não consegui responder agora.') : (data.error || 'Atendimento temporariamente indisponível.');
    } catch (_error) {
      waiting.textContent = 'Não consegui conectar ao atendimento agora. Tente novamente em instantes.';
    }
    messages.scrollTop = messages.scrollHeight;
  });
})();