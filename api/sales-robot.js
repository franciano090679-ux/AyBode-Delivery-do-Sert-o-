import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { rateLimit } from 'express-rate-limit';

const clean = value => String(value ?? '').trim().slice(0, 500);
const normalizePhone = value => String(value ?? '').replace(/[^\d+]/g, '').slice(0, 20);

function replyFor(message, catalog = []) {
  const text = String(message || '').toLowerCase();
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const terms = normalized.split(/[^a-z0-9]+/).filter(word => word.length > 2 && !['qual','quais','para','com','uma','dos','das','por','tem','ter','voc','aqui','mais','como','onde'].includes(word));
  const matches = catalog.filter(item => {
    const haystack = (item.name + ' ' + item.description + ' ' + item.shop).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return terms.some(term => haystack.includes(term));
  }).slice(0, 5);
  if (matches.length) {
    return 'Encontrei estas opções no catálogo atual do AyBode:\n' + matches.map(item => '• ' + item.name + ' — ' + Number(item.price).toLocaleString('pt-BR', {style:'currency',currency:'BRL'}) + ' (' + item.shop + ')').join('\n') + '\n\nQuer saber mais sobre algum deles?';
  }
  if (catalog.length && /(produto|cardapio|cardápio|comida|lanche|mercado|comprar|pedido)/i.test(text)) {
    return 'Posso ajudar a encontrar. No momento, estes são alguns produtos cadastrados: ' + catalog.slice(0,5).map(item => item.name + ' (' + item.shop + ')').join(', ') + '. Qual produto ou categoria você procura?';
  }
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

async function answerFor(message, catalog = []) {
  const centralUrl = String(process.env.AI_CENTRAL_URL || '').replace(/\/$/, '');
  const centralToken = process.env.CENTRAL_ACCESS_TOKEN;
  if (centralUrl && centralToken) {
    try {
      const response = await fetch(centralUrl + '/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-central-token': centralToken },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          task: [
            'Você é o Robô Vendedor oficial do AyBode Delivery do Sertão, em português brasileiro.',
            'Ajude clientes, lojistas, entregadores, vendedores parceiros e responsáveis por Células.',
            'Regras comerciais confirmadas: vendedor recebe 8%, colaborador responsável recebe 2% e AyBode fica com 90% do valor líquido efetivamente recebido; se não houver colaborador responsável ativo, a parte dele não é atribuída.',
            'Nunca invente preços, planos, cobertura, prazos, políticas ou funcionalidades. Se não houver informação, diga que vai encaminhar para a equipe.',
            'Nunca peça senhas, códigos de autenticação, documentos completos, dados bancários ou dados de cartão.',
            'Cadastros e vendedores dependem de aprovação do proprietário. Não prometa aprovação automática.',
            'Use somente os dados reais do catálogo abaixo para falar de produtos, preços e lojas. Nunca invente disponibilidade ou taxa de entrega. Se não houver correspondência, pergunte o que a pessoa procura.', 
            'Responda de forma breve, acolhedora e comercial, sem inventar fatos. Se o cliente pedir pessoa humana, ofereça encaminhamento.'
          ].join(' '),
          text: 'CATÁLOGO ATUAL DO AYBODE (fonte do banco de dados): ' + JSON.stringify(catalog) + '\nMensagem do cliente: ' + message
        })
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        const answer = String(data.openai || '').trim();
        const fallback = String(data.claude || '').trim();
        const selected = answer && !answer.startsWith('Falha:') ? answer : fallback;
        if (selected && !selected.startsWith('Falha:')) return selected.slice(0, 1800);
      }
    } catch (error) {
      console.warn('Central de IA indisponível; usando respostas locais:', error.message);
    }
  }
  return replyFor(message, catalog);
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
  const publicDb = supabaseUrl && process.env.SUPABASE_ANON_KEY
    ? createClient(supabaseUrl, process.env.SUPABASE_ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;

  async function loadCatalog() {
    const db = admin || publicDb;
    if (!db) return [];
    const [{ data: shops, error: shopsError }, { data: products, error: productsError }] = await Promise.all([
      db.from('shops').select('id,business_name,is_open').eq('is_open', true).order('business_name').limit(80),
      db.from('products').select('id,shop_id,name,description,price,stock_quantity,is_available').eq('is_available', true).order('name').limit(200)
    ]);
    if (shopsError || productsError) {
      console.warn('Robô vendedor: catálogo indisponível:', shopsError?.message || productsError?.message);
      return [];
    }
    const shopMap = new Map((shops || []).map(shop => [shop.id, shop.business_name]));
    return (products || []).filter(product => shopMap.has(product.shop_id) && (product.stock_quantity == null || product.stock_quantity > 0))
      .map(product => ({ name: product.name, description: product.description || '', price: Number(product.price), shop: shopMap.get(product.shop_id) }));
  }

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
        .select('id,collaborator_id').eq('referral_code', code).eq('status', 'active').maybeSingle();
      sellerId = seller?.id || null;
    }
    let collaboratorId = null;
    if (sellerId) {
      const { data: sellerProfile } = await admin.from('salespeople').select('collaborator_id').eq('id', sellerId).maybeSingle();
      collaboratorId = sellerProfile?.collaborator_id || null;
    }
    let leadId = null;
    if (consent && (name || phone)) {
      const { data: lead } = await admin.from('sales_robot_leads').insert({
        seller_id: sellerId,
        collaborator_id: collaboratorId,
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

  app.get('/api/seller/dashboard', async (req, res) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!token || !supabaseUrl || !process.env.SUPABASE_ANON_KEY) return res.sendStatus(401);
    const userClient = createClient(supabaseUrl, process.env.SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: 'Bearer ' + token } },
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const { data: authData, error: authError } = await userClient.auth.getUser(token);
    if (authError || !authData?.user) return res.sendStatus(401);
    const { data: profile } = await userClient.from('users')
      .select('id,role,status,auth_user_id').eq('email', authData.user.email.toLowerCase()).eq('auth_user_id', authData.user.id).maybeSingle();
    if (!profile || profile.role !== 'vendedor' || profile.status !== 'approved') return res.sendStatus(403);
    const { data: seller, error } = await userClient.from('salespeople')
      .select('id,referral_code,status,city_cells(city,state),city_collaborators(full_name)')
      .eq('user_id', profile.id).maybeSingle();
    if (error) return res.status(500).json({ error: 'Não foi possível carregar o perfil do vendedor.' });
    if (!seller) return res.status(404).json({ error: 'Perfil de vendedor não encontrado.' });
    const [{ data: leads, error: leadsError }, { data: commissions, error: commissionsError }] = await Promise.all([
      userClient.from('sales_robot_leads').select('id,source,full_name,stage,created_at')
        .eq('seller_id', seller.id).order('created_at', { ascending: false }).limit(100),
      userClient.from('sales_commissions').select('id,net_received,seller_amount,status,confirmed_at,paid_at')
        .eq('seller_id', seller.id).order('created_at', { ascending: false }).limit(100)
    ]);
    if (leadsError || commissionsError) return res.status(500).json({ error: 'Não foi possível carregar os resultados.' });
    const total = (commissions || []).reduce((sum, item) => sum + Number(item.seller_amount || 0), 0);
    const paid = (commissions || []).filter(item => item.status === 'paid')
      .reduce((sum, item) => sum + Number(item.seller_amount || 0), 0);
    return res.json({
      seller: { id: seller.id, referralCode: seller.referral_code, status: seller.status, cell: seller.city_cells, collaborator: seller.city_collaborators },
      referralLink: process.env.APP_ORIGIN ? process.env.APP_ORIGIN.replace(/\/$/, '') + '/?ref=' + encodeURIComponent(seller.referral_code) : null,
      totals: { leads: (leads || []).length, commissions: total, paidCommissions: paid },
      leads: leads || [],
      commissions: commissions || []
    });
  });

  app.post('/api/admin/salespeople', async (req, res) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!token || !supabaseUrl || !process.env.SUPABASE_ANON_KEY) return res.sendStatus(401);
    const userClient = createClient(supabaseUrl, process.env.SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: 'Bearer ' + token } },
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const { data: authData, error: authError } = await userClient.auth.getUser(token);
    if (authError || !authData?.user) return res.sendStatus(401);
    const { data: adminProfile } = await userClient.from('users')
      .select('id,email,role,status,auth_user_id').eq('email', authData.user.email.toLowerCase()).eq('auth_user_id', authData.user.id).maybeSingle();
    if (!adminProfile || adminProfile.role !== 'admin' || adminProfile.status !== 'approved' || adminProfile.email.toLowerCase() !== 'angelessolucoes2026@gmail.com') return res.sendStatus(403);
    if (!admin) return res.status(503).json({ error: 'Configuração administrativa do servidor pendente.' });
    const userId = Number(req.body?.userId);
    const cellId = Number(req.body?.cellId);
    const collaboratorId = req.body?.collaboratorId == null ? null : Number(req.body.collaboratorId);
    const referralCode = clean(req.body?.referralCode).toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
    if (!Number.isSafeInteger(userId) || userId < 1 || !Number.isSafeInteger(cellId) || cellId < 1 || referralCode.length < 5) {
      return res.status(400).json({ error: 'Informe usuário, Célula e código de indicação válido (mínimo 5 caracteres).' });
    }
    const { data: cell } = await admin.from('city_cells').select('id,status').eq('id', cellId).maybeSingle();
    if (!cell || cell.status !== 'active') return res.status(400).json({ error: 'Célula inexistente ou inativa.' });
    if (collaboratorId) {
      const { data: collaborator } = await admin.from('city_collaborators').select('id,cell_id,status')
        .eq('id', collaboratorId).maybeSingle();
      if (!collaborator || collaborator.cell_id !== cellId || collaborator.status !== 'active') {
        return res.status(400).json({ error: 'Colaborador não pertence à Célula ou não está ativo.' });
      }
    }
    const { data: user } = await admin.from('users').select('id,role').eq('id', userId).maybeSingle();
    if (!user || !['cliente','vendedor'].includes(user.role)) return res.status(400).json({ error: 'Usuário não encontrado ou perfil incompatível.' });
    const { data: created, error } = await admin.from('salespeople').insert({
      user_id: userId, cell_id: cellId, collaborator_id: collaboratorId,
      referral_code: referralCode, status: 'pending'
    }).select('id,user_id,cell_id,collaborator_id,referral_code,status').single();
    if (error) return res.status(400).json({ error: 'Não foi possível criar o cadastro. Verifique se o usuário ou código já está vinculado.' });
    const { error: updateError } = await admin.from('users').update({ role: 'vendedor', status: 'pending', updated_at: new Date().toISOString() }).eq('id', userId);
    if (updateError) {
      await admin.from('salespeople').delete().eq('id', created.id);
      return res.status(500).json({ error: 'Cadastro criado, mas não foi possível colocar a conta em análise.' });
    }
    return res.status(201).json(created);
  });

  app.patch('/api/admin/salespeople/:id/status', async (req, res) => {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!token || !supabaseUrl || !process.env.SUPABASE_ANON_KEY) return res.sendStatus(401);
    const userClient = createClient(supabaseUrl, process.env.SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: 'Bearer ' + token } },
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const { data: authData, error: authError } = await userClient.auth.getUser(token);
    if (authError || !authData?.user) return res.sendStatus(401);
    const { data: adminProfile } = await userClient.from('users')
      .select('id,email,role,status,auth_user_id').eq('email', authData.user.email.toLowerCase()).eq('auth_user_id', authData.user.id).maybeSingle();
    if (!adminProfile || adminProfile.role !== 'admin' || adminProfile.status !== 'approved' || adminProfile.email.toLowerCase() !== 'angelessolucoes2026@gmail.com') return res.sendStatus(403);
    if (!admin) return res.status(503).json({ error: 'Configuração administrativa do servidor pendente.' });
    const sellerId = Number(req.params.id);
    const status = clean(req.body?.status);
    if (!Number.isSafeInteger(sellerId) || sellerId < 1 || !['active','blocked'].includes(status)) {
      return res.status(400).json({ error: 'Vendedor ou situação inválida.' });
    }
    const { data: seller, error } = await admin.from('salespeople').update({ status, updated_at: new Date().toISOString() })
      .eq('id', sellerId).select('id,user_id,status').maybeSingle();
    if (error || !seller) return res.status(404).json({ error: 'Vendedor não encontrado.' });
    const { error: userError } = await admin.from('users').update({
      role: 'vendedor', status: status === 'active' ? 'approved' : 'blocked', updated_at: new Date().toISOString()
    }).eq('id', seller.user_id);
    if (userError) return res.status(500).json({ error: 'Não foi possível atualizar a conta vinculada.' });
    return res.json(seller);
  });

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
    const catalog = await loadCatalog();
    const answer = await answerFor(message, catalog);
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
          const catalog = await loadCatalog();
          const answer = await answerFor(body, catalog);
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
