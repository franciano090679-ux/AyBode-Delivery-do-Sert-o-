import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { rateLimit } from 'express-rate-limit';

const clean = value => String(value ?? '').trim().slice(0, 500);
const normalizePhone = value => String(value ?? '').replace(/[^\d+]/g, '').slice(0, 20);

function replyFor(message) {
  const text = String(message || '').toLowerCase();
  if (/entregador|entrega|frete/.test(text)) {
    return 'O AyBode conecta clientes, lojas e entregadores da cidade. Posso explicar como funciona para quem deseja trabalhar com entregas. Você quer falar sobre cadastro ou funcionamento?';
  }
  if (/lojista|loja|comerciante|vender produto/.test(text)) {
    return 'O lojista pode cadastrar sua loja e seus produtos para receber pedidos pelo AyBode. O cadastro passa pela aprovação do proprietário. Quer saber como começar?';
  }
  if (/vendedor|parceiro|comiss|indica|link/.test(text)) {
    return 'O Vendedor Parceiro divulga o AyBode por seu link individual e acompanha os clientes indicados e as comissões confirmadas após o pagamento. O cadastro depende de aprovação.';
  }
  if (/preço|preco|plano|valor|mensalidade/.test(text)) {
    return 'Posso apresentar os planos disponíveis. Para não passar valores desatualizados, vou encaminhar a tabela vigente ou um atendente humano.';
  }
  if (/célula|celula|cidade|município|municipio/.test(text)) {
    return 'As Células representam a operação do AyBode em cada município. A ativação e os acessos são controlados pelo proprietário da plataforma.';
  }
  if (/humano|pessoa|atendente|falar com alguém/.test(text)) {
    return 'Claro. Vou encaminhar seu atendimento para a equipe do AyBode.';
  }
  return 'Olá! Sou o Robô Vendedor do AyBode Delivery do Sertão. Posso explicar como funciona para clientes, lojistas, entregadores, vendedores parceiros e Células. O que você gostaria de conhecer?';
}

function verifyMetaSignature(req, appSecret) {
  if (!appSecret || !req.rawBody) return false;
  const signature = req.get('x-hub-signature-256') || '';
  if (!signature.startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(req.rawBody).digest('hex');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function registerSalesRobot(app) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const admin = supabaseUrl && serviceKey
    ? createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;

  async function storeInbound({ channel, message, name, phone, sellerCode, consent, conversationToken, providerMessageId }) {
    if (!admin) return null;
    if (providerMessageId) {
      const { data: duplicate } = await admin.from('sales_robot_messages').select('id')
        .eq('provider_message_id', providerMessageId).maybeSingle();
      if (duplicate) return { duplicate: true };
    }
    let sellerId = null;
    const code = clean(sellerCode);
    if (code) {
      const { data: seller } = await admin.from('salespeople')
        .select('id').eq('referral_code', code).eq('status', 'active').maybeSingle();
      sellerId = seller?.id || null;
    }
    let leadId = null;
    if (consent && (name || phone)) {
      const { data: lead } = await admin.from('sales_robot_leads').insert({
        seller_id: sellerId,
        source: channel,
        full_name: clean(name) || null,
        phone_e164: normalizePhone(phone) || null,
        consent_to_contact: true,
        stage: 'new'
      }).select('id').single();
      leadId = lead?.id || null;
    }
    let conversation = null;
    if (channel === 'whatsapp' && phone) {
      const { data } = await admin.from('sales_robot_conversations')
        .select('id,seller_id,lead_id').eq('channel', 'whatsapp')
        .eq('external_contact_id', normalizePhone(phone)).eq('state', 'open')
        .order('last_message_at', { ascending: false }).limit(1).maybeSingle();
      conversation = data;
    } else if (channel === 'platform' && typeof conversationToken === 'string' && /^[0-9a-f-]{36}$/i.test(conversationToken)) {
      const { data } = await admin.from('sales_robot_conversations')
        .select('id,seller_id,lead_id,public_token').eq('public_token', conversationToken)
        .eq('channel', 'platform').maybeSingle();
      conversation = data;
    }
    if (!conversation) {
      const { data } = await admin.from('sales_robot_conversations').insert({
        channel,
        external_contact_id: channel === 'whatsapp' ? normalizePhone(phone) : null,
        phone_e164: normalizePhone(phone) || null,
        seller_id: sellerId,
        lead_id: leadId
      }).select('id,seller_id,lead_id,public_token').single();
      conversation = data;
    }
    if (conversation?.id) {
      await admin.from('sales_robot_messages').insert({
        conversation_id: conversation.id, direction: 'inbound', provider_message_id: providerMessageId || null, body: clean(message), delivery_status: 'received'
      });
      await admin.from('sales_robot_conversations').update({ last_message_at: new Date().toISOString() })
        .eq('id', conversation.id);
    }
    return { conversationId: conversation?.id || null, conversationToken: conversation?.public_token || null, leadId: conversation?.lead_id || leadId, sellerId: conversation?.seller_id || sellerId };
  }

  const chatLimiter = rateLimit({ windowMs: 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Muitas mensagens em pouco tempo. Aguarde um minuto.' } });

  app.post('/api/sales/assistant', chatLimiter, async (req, res) => {
    const rawMessage = String(req.body?.message ?? '').trim();
    if (!rawMessage) return res.status(400).json({ error: 'Digite uma mensagem.' });
    if (rawMessage.length > 500) return res.status(400).json({ error: 'Mensagem muito longa.' });
    const message = clean(rawMessage);
    const consent = req.body?.consentToContact === true;
    const name = consent ? clean(req.body?.name) : '';
    const phone = consent ? normalizePhone(req.body?.phone) : '';
    const stored = await storeInbound({
      channel: 'platform', message, name, phone,
      sellerCode: req.body?.sellerCode, consent, conversationToken: req.body?.conversationToken
    }).catch(error => {
      console.error('Robô vendedor: falha ao salvar conversa:', error.message);
      return null;
    });
    const answer = replyFor(message);
    if (admin && stored?.conversationId) {
      await admin.from('sales_robot_messages').insert({
        conversation_id: stored.conversationId, direction: 'outbound', body: answer, delivery_status: 'sent'
      }).catch(() => {});
      await admin.from('sales_robot_conversations').update({ last_message_at: new Date().toISOString() })
        .eq('id', stored.conversationId).catch(() => {});
    }
    return res.json({ reply: answer, handoff: /humano|atendente|pessoa/.test(message.toLowerCase()), saved: Boolean(stored?.conversationId), conversationToken: stored?.conversationToken || null });
  });

  app.get('/webhooks/whatsapp', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && process.env.META_VERIFY_TOKEN && token === process.env.META_VERIFY_TOKEN) {
      return res.status(200).send(String(challenge || ''));
    }
    return res.sendStatus(403);
  });

  app.post('/webhooks/whatsapp', async (req, res) => {
    const appSecret = process.env.META_APP_SECRET;
    if (!verifyMetaSignature(req, appSecret)) return res.sendStatus(401);
    const accessToken = process.env.META_WHATSAPP_TOKEN;
    const phoneNumberId = process.env.META_PHONE_NUMBER_ID;
    if (!accessToken || !phoneNumberId || !admin) return res.sendStatus(503);

    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
    for (const entry of entries) {
      for (const change of (entry.changes || [])) {
        const value = change.value || {};
        const contacts = value.contacts || [];
        for (const msg of (value.messages || [])) {
          if (msg.type !== 'text' || !msg.from || !msg.text?.body) continue;
          const phone = normalizePhone(msg.from);
          const name = contacts.find(c => c.wa_id === msg.from)?.profile?.name || '';
          const body = clean(msg.text.body);
          const answer = replyFor(body);
          const stored = await storeInbound({ channel: 'whatsapp', message: body, name, phone, consent: false, providerMessageId: msg.id }).catch(() => null);
          if (stored?.duplicate) continue;
          let outboundMessageId = null;
          if (stored?.conversationId) {
            const { data: outbound } = await admin.from('sales_robot_messages').insert({
              conversation_id: stored.conversationId,
              direction: 'outbound',
              provider_message_id: null,
              body: answer,
              delivery_status: 'queued'
            }).select('id').single();
            outboundMessageId = outbound?.id || null;
          }
          const response = await fetch('https://graph.facebook.com/v22.0/' + phoneNumberId + '/messages', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: phone,
              type: 'text',
              text: { body: answer }
            })
          });
          const result = await response.json().catch(() => ({}));
          if (outboundMessageId) {
            await admin.from('sales_robot_messages').update({
              provider_message_id: result?.messages?.[0]?.id || null,
              delivery_status: response.ok ? 'sent' : 'failed'
            }).eq('id', outboundMessageId);
          }
        }
      }
    }
    return res.sendStatus(200);
  });
}
