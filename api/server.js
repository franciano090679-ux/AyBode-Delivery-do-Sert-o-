import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createHash, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { registerSalesRobot } from './sales-robot.js';
import { buildDispatchRecommendations } from './dispatch-recommendations.js';

const app = express();
app.set('trust proxy', 1); // Render reverse proxy: rate limiting uses the visitor IP.
const port = process.env.PORT || 10000;
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;
const supabaseAnon = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
    })
  : null;

const allowedOrigins = process.env.APP_ORIGIN
  ? process.env.APP_ORIGIN.split(',').map(value => value.trim()).filter(Boolean)
  : true;

app.use(helmet());
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: '32kb', verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
app.get('/healthz', (_req, res) => res.json({ ok: true, service: 'aybode-api' }));

// A URL e a chave anon do Supabase são configurações públicas do cliente.
// Nenhuma chave de serviço ou segredo é exposto por esta rota.
app.get('/api/public-config', (_req, res) => {
  if (!supabaseUrl || !supabaseKey) return res.status(503).json({ error: 'Configuração pública indisponível.' });
  return res.json({ supabaseUrl, supabaseAnonKey: supabaseKey });
});

// Robô Vendedor: endpoints isolados; gravação exige SUPABASE_SERVICE_ROLE_KEY no servidor.
registerSalesRobot(app);

const clean = value => String(value ?? '').trim();
const numericId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

function userClient(token) {
  return createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: 'Bearer ' + token } },
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
  });
}

function auth(roles = []) {
  return async (req, res, next) => {
    try {
      if (!supabaseAnon) return res.status(503).json({ error: 'Autenticação ainda não configurada.' });
      const raw = req.headers.authorization || '';
      const token = raw.replace(/^Bearer\s+/i, '').trim();
      if (!token) return res.status(401).json({ error: 'Autenticação necessária.' });

      const { data, error } = await supabaseAnon.auth.getUser(token);
      if (error || !data?.user?.email) return res.status(401).json({ error: 'Sessão inválida ou expirada.' });

      const client = userClient(token);
      const { data: profile, error: profileError } = await client
        .from('users')
        .select('id,email,role,full_name,status,auth_user_id')
        .eq('email', data.user.email.toLowerCase())
        .eq('auth_user_id', data.user.id)
        .maybeSingle();

      if (profileError) {
        console.error('Falha ao consultar perfil:', profileError.message);
        return res.status(500).json({ error: 'Não foi possível carregar seu perfil.' });
      }
      if (!profile) return res.status(403).json({ error: 'Perfil AyBode não encontrado ou não vinculado à sessão autenticada.' });
      if (profile.auth_user_id !== data.user.id) return res.status(403).json({ error: 'Vínculo de identidade inválido.' });
      if (profile.status !== 'approved') return res.status(403).json({ error: 'Cadastro pendente ou bloqueado.' });
      if (profile.role === 'admin' && profile.email.toLowerCase() !== 'angelessolucoes2026@gmail.com') return res.status(403).json({ error: 'Acesso administrativo exclusivo do proprietário.' });
      // AyBode: todas as contas administrativas aprovadas compartilham os poderes de administrador.
      if (roles.length && !roles.includes(profile.role)) {
        return res.status(403).json({ error: 'Acesso não permitido para este perfil.' });
      }

      req.supabase = client;
      req.authUser = data.user;
      req.user = profile;
      return next();
    } catch (error) {
      console.error('Falha ao validar sessão:', error);
      return res.status(500).json({ error: 'Não foi possível validar o acesso.' });
    }
  };
}

function fail(res, error, fallback = 'Não foi possível concluir a operação.') {
  console.error('AyBode API:', error?.message || error);
  const message = String(error?.message || '');
  if (/not found|indisponível|não encontrado/i.test(message)) return res.status(404).json({ error: message });
  if (/permission|não pode|não permitido|não ativa|pendente|inválid|insuficiente|fechada/i.test(message)) {
    return res.status(403).json({ error: message });
  }
  return res.status(400).json({ error: message || fallback });
}

app.get('/health', async (_req, res) => {
  if (!supabaseAnon) return res.status(503).json({ ok: false, authentication: 'not_configured' });
  const { error } = await supabaseAnon.from('shops').select('id').limit(1);
  if (error) return res.status(503).json({ ok: false, database: 'unavailable', authentication: 'configured' });
  return res.json({ ok: true, service: 'AyBode API', database: 'connected', authentication: 'supabase-auth' });
});

app.use('/api', (_req, res, next) => {
  if (!supabaseAnon) return res.status(503).json({ error: 'Conexão com Supabase ainda não configurada.' });
  return next();
});

// Login de perfis de operação: o telefone é dado de contato, nunca credencial.
app.post('/api/auth/login', async (req, res) => {
  const email = clean(req.body?.email).toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ error: 'Informe e-mail e senha.' });
  const client = createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data?.session?.access_token) return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
  const token = data.session.access_token;
  const scoped = userClient(token);
  const { data: profile, error: profileError } = await scoped.from('users')
    .select('id,email,role,full_name,status')
    .eq('auth_user_id', data.user.id)
    .maybeSingle();
  if (profileError || !profile || profile.status !== 'approved' || (profile.role === 'admin' && profile.email.toLowerCase() !== 'angelessolucoes2026@gmail.com')) {
    await client.auth.signOut();
    return res.status(403).json({ error: 'Conta não aprovada ou perfil AyBode não vinculado.' });
  }
  return res.json({ token, user: { email: profile.email, role: profile.role, fullName: profile.full_name } });
});

// Public catalog: only approved stores and available products are exposed by RLS.
app.get('/api/shops', async (_req, res) => {
  const { data, error } = await supabaseAnon
    .from('shop_public_catalog')
    .select('id,business_name,category,address,city,state,opening_hours,is_open,photo_url,phone')
    .order('business_name');
  if (error) return fail(res, error, 'Não foi possível carregar as lojas.');
  return res.json(data || []);
});

app.get('/api/shops/:id/products', async (req, res) => {
  const shopId = numericId(req.params.id);
  if (!shopId) return res.status(400).json({ error: 'Loja inválida.' });
  const { data, error } = await supabaseAnon
    .from('products')
    .select('id,shop_id,name,description,price,image_url,is_available,stock_quantity')
    .eq('shop_id', shopId)
    .eq('is_available', true)
    .order('name');
  if (error) return fail(res, error, 'Não foi possível carregar os produtos.');
  return res.json(data || []);
});

// Customer signup is performed directly through Supabase Auth on the website.
app.post('/api/register/customer', (_req, res) => {
  return res.status(410).json({ error: 'O cadastro de cliente agora é feito pela autenticação segura do AyBode.' });
});
app.post('/api/login', (_req, res) => {
  return res.status(410).json({ error: 'Use o formulário Entrar do AyBode para autenticar com Supabase.' });
});
app.post('/api/admin/first-access', (_req, res) => {
  return res.status(410).json({ error: 'O primeiro acesso do administrador usa o e-mail verificado no Supabase Auth.' });
});

app.post('/api/register/shop', auth(['cliente']), async (req, res) => {
  const { businessName, category, address, documentNumber, openingHours } = req.body || {};
  if (![businessName, category, address].every(value => clean(value))) {
    return res.status(400).json({ error: 'Informe nome do negócio, categoria e endereço.' });
  }
  const { data, error } = await req.supabase.rpc('apply_for_shop', {
    p_business_name: clean(businessName),
    p_category: clean(category),
    p_address: clean(address),
    p_document_number: clean(documentNumber) || null,
    p_opening_hours: clean(openingHours) || null
  });
  if (error) return fail(res, error, 'Não foi possível registrar a loja.');
  return res.status(201).json({
    message: 'Solicitação de loja recebida. O acesso será liberado após análise do administrador.',
    shopId: data
  });
});

app.post('/api/register/courier', auth(['cliente']), async (req, res) => {
  const { vehicleType, address, documentNumber } = req.body || {};
  if (![vehicleType, address].every(value => clean(value))) {
    return res.status(400).json({ error: 'Informe o tipo de veículo e o endereço.' });
  }
  const { data, error } = await req.supabase.rpc('apply_for_courier', {
    p_vehicle_type: clean(vehicleType),
    p_address: clean(address),
    p_document_number: clean(documentNumber) || null
  });
  if (error) return fail(res, error, 'Não foi possível registrar o entregador.');
  return res.status(201).json({
    message: 'Solicitação de entregador recebida. O acesso será liberado após análise do administrador.',
    courierId: data
  });
});

app.get('/api/my/shop', auth(['lojista']), async (req, res) => {
  const { data, error } = await req.supabase.rpc('get_my_shop');
  if (error) return fail(res, error, 'Não foi possível carregar sua loja.');
  return res.json(data);
});

app.patch('/api/my/shop', auth(['lojista']), async (req, res) => {
  const { data, error } = await req.supabase.rpc('set_my_shop_status', {
    p_is_open: req.body?.isOpen === true,
    p_opening_hours: clean(req.body?.openingHours) || null
  });
  if (error) return fail(res, error, 'Não foi possível atualizar sua loja.');
  return res.json(data);
});

app.get('/api/my/shop/products', auth(['lojista']), async (req, res) => {
  const { data: shop, error: shopError } = await req.supabase.rpc('get_my_shop');
  if (shopError) return fail(res, shopError, 'Não foi possível localizar sua loja.');
  const { data, error } = await req.supabase.from('products')
    .select('id,shop_id,name,description,price,image_url,is_available,stock_quantity')
    .eq('shop_id', shop.id)
    .order('name');
  if (error) return fail(res, error, 'Não foi possível carregar seus produtos.');
  return res.json(data || []);
});

// Store owners can manage only products belonging to their own approved shop.
app.post('/api/shops/:id/products', auth(['lojista']), async (req, res) => {
  const shopId = numericId(req.params.id);
  const { name, description, price, imageUrl, stockQuantity } = req.body || {};
  if (!shopId || !clean(name) || !Number.isFinite(Number(price)) || Number(price) < 0) {
    return res.status(400).json({ error: 'Informe loja, nome e preço válido.' });
  }
  const stock = stockQuantity === '' || stockQuantity == null ? null : Number(stockQuantity);
  if (stock !== null && (!Number.isInteger(stock) || stock < 0)) {
    return res.status(400).json({ error: 'Estoque inválido.' });
  }
  const { data, error } = await req.supabase.from('products').insert({
    shop_id: shopId,
    name: clean(name),
    description: clean(description) || null,
    price: Math.round(Number(price) * 100) / 100,
    image_url: clean(imageUrl) || null,
    stock_quantity: stock
  }).select('id,shop_id,name,description,price,image_url,is_available,stock_quantity').single();
  if (error) return fail(res, error, 'Não foi possível cadastrar o produto.');
  return res.status(201).json(data);
});

app.patch('/api/products/:id', auth(['lojista','admin']), async (req, res) => {
  const productId = numericId(req.params.id);
  if (!productId) return res.status(400).json({ error: 'Produto inválido.' });
  const { name, description, price, imageUrl, isAvailable, stockQuantity } = req.body || {};
  const changes = {};
  if (name !== undefined) changes.name = clean(name);
  if (description !== undefined) changes.description = clean(description) || null;
  if (price !== undefined) {
    if (!Number.isFinite(Number(price)) || Number(price) < 0) return res.status(400).json({ error: 'Preço inválido.' });
    changes.price = Math.round(Number(price) * 100) / 100;
  }
  if (imageUrl !== undefined) changes.image_url = clean(imageUrl) || null;
  if (typeof isAvailable === 'boolean') changes.is_available = isAvailable;
  if (stockQuantity !== undefined) {
    const stock = stockQuantity === null || stockQuantity === '' ? null : Number(stockQuantity);
    if (stock !== null && (!Number.isInteger(stock) || stock < 0)) return res.status(400).json({ error: 'Estoque inválido.' });
    changes.stock_quantity = stock;
  }
  if (!Object.keys(changes).length) return res.status(400).json({ error: 'Nenhuma alteração informada.' });
  changes.updated_at = new Date().toISOString();

  const { data, error } = await req.supabase.from('products')
    .update(changes)
    .eq('id', productId)
    .select('id,shop_id,name,description,price,image_url,is_available,stock_quantity')
    .maybeSingle();
  if (error) return fail(res, error, 'Não foi possível atualizar o produto.');
  if (!data) return res.status(404).json({ error: 'Produto não encontrado nesta loja.' });
  return res.json(data);
});

app.post('/api/orders', auth(['cliente']), async (req, res) => {
  const { shopId, items, deliveryAddress, customerNote, paymentMethod } = req.body || {};
  const id = numericId(shopId);
  if (!id || !Array.isArray(items) || !items.length || !clean(deliveryAddress)) {
    return res.status(400).json({ error: 'Informe loja, itens e endereço de entrega.' });
  }
  const method = paymentMethod || 'pix';
  if (method !== 'pix') {
    return res.status(400).json({ error: 'Forma de pagamento inválida.' });
  }
  const safeItems = items.map(item => ({
    productId: numericId(item?.productId),
    quantity: Number(item?.quantity)
  }));
  if (safeItems.some(item => !item.productId || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50)) {
    return res.status(400).json({ error: 'Produto ou quantidade inválida.' });
  }

  const { data, error } = await req.supabase.rpc('create_order', {
    p_shop_id: id,
    p_items: safeItems,
    p_delivery_address: clean(deliveryAddress),
    p_customer_note: clean(customerNote) || null,
    p_payment_method: method
  });
  if (error) return fail(res, error, 'Não foi possível criar o pedido.');
  return res.status(201).json({ message: 'Pedido recebido. A loja precisa confirmar.', order: data });
});


// O entregador recebe exclusivamente pedidos atribuídos à própria conta.
app.get('/api/courier/orders', auth(['entregador']), async (req, res) => {
  const { data, error } = await req.supabase.rpc('courier_my_orders');
  if (error) return fail(res, error, 'Não foi possível carregar suas entregas.');
  return res.json(Array.isArray(data) ? data : []);
});

// O consumidor consulta apenas os próprios pedidos; o telefone do entregador só
// aparece depois que um entregador foi atribuído ao pedido.
app.get('/api/customer/orders', auth(['cliente']), async (req, res) => {
  const { data, error } = await req.supabase.rpc('customer_my_orders');
  if (error) return fail(res, error, 'Não foi possível carregar seus pedidos.');
  return res.json(Array.isArray(data) ? data : []);
});

app.get('/api/orders', auth(), async (req, res) => {
  const { data, error } = await req.supabase.from('orders')
    .select('id,customer_id,shop_id,courier_id,status,subtotal,delivery_fee,total,delivery_address,customer_note,payment_method,payment_status,created_at,updated_at')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return fail(res, error, 'Não foi possível carregar os pedidos.');
  return res.json(data || []);
});

app.patch('/api/orders/:id/payment-status', auth(['admin','lojista']), async (req, res) => {
  const orderId = numericId(req.params.id);
  if (!orderId) return res.status(400).json({ error: 'Pedido inválido.' });
  const paymentStatus = clean(req.body?.paymentStatus);
  if (!['paid','pending'].includes(paymentStatus)) {
    return res.status(400).json({ error: 'Situação de recebimento inválida.' });
  }
  const { data, error } = await req.supabase.rpc('set_order_payment_status', {
    p_order_id: orderId,
    p_payment_status: paymentStatus
  });
  if (error) return fail(res, error, 'Não foi possível atualizar o recebimento.');
  return res.json(data);
});

app.get('/api/admin/dispatch-orders', auth(['admin']), async (req, res) => {
  const { data, error } = await req.supabase.from('orders')
    .select('id,total,delivery_address,status,created_at')
    .eq('status', 'ready_for_pickup')
    .is('courier_id', null)
    .order('created_at');
  if (error) return fail(res, error, 'Não foi possível carregar pedidos para distribuição.');
  return res.json(data || []);
});

// Robô Entregador: recomendações explicáveis; a atribuição continua sendo uma decisão humana.
app.get('/api/admin/dispatch-recommendations', auth(['admin']), async (req, res) => {
  const [{ data: orders, error: ordersError }, { data: couriers, error: couriersError }] = await Promise.all([
    req.supabase.from('orders')
      .select('id,shop_id,total,delivery_address,status,created_at')
      .eq('status', 'ready_for_pickup')
      .is('courier_id', null)
      .order('created_at')
      .limit(100),
    req.supabase.rpc('admin_list_couriers')
  ]);
  if (ordersError) return fail(res, ordersError, 'Não foi possível carregar pedidos para recomendação.');
  if (couriersError) return fail(res, couriersError, 'Não foi possível carregar entregadores.');

  // Conta todas as entregas em andamento em páginas para não truncar a carga no limite padrão da API.
  const assigned = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await req.supabase.from('orders')
      .select('courier_id')
      .eq('status', 'out_for_delivery')
      .not('courier_id', 'is', null)
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) return fail(res, error, 'Não foi possível calcular a carga dos entregadores.');
    assigned.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }

  return res.json(buildDispatchRecommendations({ orders: orders || [], couriers: couriers || [], assigned }));
});

app.get('/api/admin/couriers', auth(['admin']), async (req, res) => {
  const { data, error } = await req.supabase.rpc('admin_list_couriers');
  if (error) return fail(res, error, 'Não foi possível carregar entregadores aprovados.');
  return res.json(data || []);
});

app.patch('/api/admin/orders/:id/assign-courier', auth(['admin']), async (req, res) => {
  const orderId = numericId(req.params.id);
  const courierId = numericId(req.body?.courierId);
  if (!orderId || !courierId) return res.status(400).json({ error: 'Pedido e entregador são obrigatórios.' });
  const { data, error } = await req.supabase.rpc('collaborator_offer_delivery', {
    p_order_id: orderId,
    p_courier_id: courierId
  });
  if (error) return fail(res, error, 'Não foi possível enviar a oferta ao entregador.');
  return res.status(201).json(data);
});

app.post('/api/collaborator/orders/:id/offer-courier', auth(['admin','celula','colaborador']), async (req, res) => {
  const orderId = numericId(req.params.id);
  const courierId = numericId(req.body?.courierId);
  if (!orderId || !courierId) return res.status(400).json({ error: 'Pedido e entregador são obrigatórios.' });
  const { data, error } = await req.supabase.rpc('collaborator_offer_delivery', {
    p_order_id: orderId,
    p_courier_id: courierId
  });
  if (error) return fail(res, error, 'Não foi possível enviar a oferta ao entregador.');
  return res.status(201).json(data);
});

app.get('/api/courier/offers', auth(['entregador']), async (req, res) => {
  const { data, error } = await req.supabase.rpc('courier_delivery_offers');
  if (error) return fail(res, error, 'Não foi possível carregar ofertas.');
  return res.json((data || []).map(row => ({ offerId: row.offer_id, deliveryFee: row.delivery_fee })));
});

app.post('/api/courier/offers/:id/respond', auth(['entregador']), async (req, res) => {
  const offerId = numericId(req.params.id);
  if (!offerId || typeof req.body?.accept !== 'boolean') {
    return res.status(400).json({ error: 'Informe a oferta e escolha aceitar ou recusar.' });
  }
  const { data, error } = await req.supabase.rpc('courier_respond_delivery', {
    p_offer_id: offerId,
    p_accept: req.body.accept
  });
  if (error) return fail(res, error, 'Não foi possível responder à oferta.');
  return res.json(data);
});

app.patch('/api/orders/:id/status', auth(['admin','lojista','entregador']), async (req, res) => {
  const orderId = numericId(req.params.id);
  if (!orderId) return res.status(400).json({ error: 'Pedido inválido.' });
  const { data, error } = await req.supabase.rpc('set_order_status', {
    p_order_id: orderId,
    p_status: clean(req.body?.status),
    p_note: clean(req.body?.note) || null
  });
  if (error) return fail(res, error, 'Não foi possível atualizar o pedido.');
  return res.json(data);
});

app.patch('/api/courier/availability', auth(['entregador']), async (req, res) => {
  const { data, error } = await req.supabase.rpc('set_courier_availability', {
    p_availability: clean(req.body?.availability)
  });
  if (error) return fail(res, error, 'Não foi possível atualizar a disponibilidade.');
  return res.json(data);
});

app.get('/api/admin/registrations', auth(['admin']), async (req, res) => {
  const { data, error } = await req.supabase.from('users')
    .select('id,email,role,full_name,phone,status,created_at')
    .in('role', ['lojista','entregador','cliente','vendedor'])
    .order('created_at', { ascending: false });
  if (error) return fail(res, error, 'Não foi possível carregar os cadastros.');
  return res.json(data || []);
});


/* Convites municipais: token aleatório de uso único; apenas o hash fica no banco. */
app.post('/api/admin/city-invitations', auth(['admin']), async (req, res) => {
  const email = clean(req.body?.email).toLowerCase();
  const city = clean(req.body?.city);
  const state = (clean(req.body?.state) || 'PI').toUpperCase();
  if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email) || city.length < 2 || state.length !== 2) {
    return res.status(400).json({ error: 'Informe e-mail válido, município e UF.' });
  }
  try {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
    const { data, error } = await req.supabase.rpc('create_city_invitation', {
      p_email: email,
      p_city: city,
      p_state: state,
      p_token_hash: tokenHash,
      p_expires_at: expiresAt
    });
    if (error) return fail(res, error, 'Não foi possível criar o convite municipal.');
    const inviteUrl = 'https://aybode-central-celulas.onrender.com/celulas/aceitar-convite.html?token=' + encodeURIComponent(token);
    return res.status(201).json({ id: data, email, city, state, expiresAt, inviteUrl });
  } catch (error) {
    return fail(res, error, 'Não foi possível criar o convite municipal.');
  }
});

/* Aceitação: exige sessão Supabase válida e e-mail exatamente igual ao destinatário. */
app.post('/api/invitations/redeem', async (req, res) => {
  try {
    if (!supabaseAnon) return res.status(503).json({ error: 'Autenticação ainda não configurada.' });
    const token = clean(req.headers.authorization || '').replace(/^Bearer\\s+/i, '');
    if (!token) return res.status(401).json({ error: 'Entre com o e-mail convidado para aceitar.' });
    const { data: authData, error: authError } = await supabaseAnon.auth.getUser(token);
    if (authError || !authData?.user?.email) return res.status(401).json({ error: 'Sessão inválida ou expirada.' });
    const inviteToken = clean(req.body?.inviteToken);
    const fullName = clean(req.body?.fullName);
    const phone = clean(req.body?.phone);
    if (inviteToken.length < 30 || fullName.length < 3) return res.status(400).json({ error: 'Convite ou nome inválido.' });
    const tokenHash = createHash('sha256').update(inviteToken).digest('hex');
    const client = userClient(token);
    const { data, error } = await client.rpc('redeem_city_invitation', {
      p_token_hash: tokenHash,
      p_full_name: fullName,
      p_phone: phone
    });
    if (error) return fail(res, error, 'Não foi possível aceitar o convite.');
    return res.json(data);
  } catch (error) {
    return fail(res, error, 'Não foi possível aceitar o convite.');
  }
});

app.patch('/api/admin/users/:id/status', auth(['admin']), async (req, res) => {
  const userId = numericId(req.params.id);
  if (!userId) return res.status(400).json({ error: 'Usuário inválido.' });
  const { data, error } = await req.supabase.rpc('admin_set_user_status', {
    p_user_id: userId,
    p_status: clean(req.body?.status)
  });
  if (error) return fail(res, error, 'Não foi possível atualizar o cadastro.');
  return res.json(data);
});


/* Painel central do proprietário: somente indicadores agregados. */
app.get('/api/admin/dashboard', auth(['admin']), async (req, res) => {
  const countRows = async (table, filters = []) => {
    let query = req.supabase.from(table).select('id', { count: 'exact', head: true });
    for (const [column, operator, value] of filters) query = query[operator](column, value);
    const { count, error } = await query;
    if (error) throw error;
    return count || 0;
  };
  try {
    const [
      users, shops, products, customers, couriers, orders, cityCells,
      pendingApprovals, openOrders, completedOrders
    ] = await Promise.all([
      countRows('users'),
      countRows('shops'),
      countRows('products'),
      countRows('customers'),
      countRows('couriers'),
      countRows('orders'),
      countRows('city_cells'),
      countRows('users', [['status', 'eq', 'pending']]),
      countRows('orders', [['status', 'in', ['pending','confirmed','preparing','ready_for_pickup','out_for_delivery']]]),
      countRows('orders', [['status', 'eq', 'delivered']])
    ]);
    return res.json({
      users, shops, products, customers, couriers, orders, cityCells,
      pendingApprovals, openOrders, completedOrders,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    return fail(res, error, 'Não foi possível carregar os indicadores da Central Bode.');
  }
});

/* Células municipais: acesso isolado por cidade e recursos sob autorização central. */
app.get('/api/admin/cells', auth(['admin']), async (req, res) => {
  const { data, error } = await req.supabase.from('city_cells')
    .select('id,city,state,status,created_at,user_id,users!city_cells_user_id_fkey(id,email,full_name,status)')
    .order('city');
  if (error) return fail(res, error, 'Não foi possível carregar as Células.');
  return res.json(data || []);
});

app.post('/api/admin/cells', auth(['admin']), async (req, res) => {
  const userId = numericId(req.body?.userId);
  const city = clean(req.body?.city);
  const state = (clean(req.body?.state) || 'PI').toUpperCase();
  if (!userId || city.length < 2 || state.length !== 2) {
    return res.status(400).json({ error: 'Informe o usuário aprovado, a cidade e a UF.' });
  }
  const { data, error } = await req.supabase.rpc('admin_create_city_cell', {
    p_user_id: userId, p_city: city, p_state: state
  });
  if (error) return fail(res, error, 'Não foi possível criar a Célula.');
  return res.status(201).json({ message: 'Célula criada. O acesso usa a conta já aprovada do responsável.', cellId: data });
});

app.get('/api/cell/profile', auth(['celula']), async (req, res) => {
  const { data, error } = await req.supabase.from('city_cells')
    .select('id,city,state,status,created_at')
    .eq('user_id', req.user.id).maybeSingle();
  if (error) return fail(res, error, 'Não foi possível carregar a Célula.');
  if (!data) return res.status(404).json({ error: 'Nenhuma cidade foi vinculada a esta conta.' });
  return res.json(data);
});

app.get('/api/cell/collaborators', auth(['celula']), async (req, res) => {
  const { data, error } = await req.supabase.from('city_collaborators')
    .select('id,full_name,role_title,salary_multiplier,status,created_at')
    .order('created_at', { ascending: false });
  if (error) return fail(res, error, 'Não foi possível carregar o colaborador.');
  return res.json(data || []);
});

app.get('/api/cell/funding-requests', auth(['celula']), async (req, res) => {
  const { data, error } = await req.supabase.from('cell_funding_requests')
    .select('id,amount,reason,status,requested_at,reviewed_at,admin_note')
    .order('requested_at', { ascending: false });
  if (error) return fail(res, error, 'Não foi possível carregar as solicitações.');
  return res.json(data || []);
});

app.post('/api/cell/funding-requests', auth(['celula']), async (req, res) => {
  const amount = Number(req.body?.amount);
  const reason = clean(req.body?.reason);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000 || reason.length < 8) {
    return res.status(400).json({ error: 'Informe um valor válido e explique a necessidade (mínimo 8 caracteres).' });
  }
  const { data: cell, error: cellError } = await req.supabase.from('city_cells')
    .select('id').eq('user_id', req.user.id).maybeSingle();
  if (cellError || !cell) return res.status(403).json({ error: 'Célula não encontrada ou inativa.' });
  const { data, error } = await req.supabase.from('cell_funding_requests')
    .insert({ cell_id: cell.id, amount: Math.round(amount * 100) / 100, reason })
    .select('id,amount,reason,status,requested_at').single();
  if (error) return fail(res, error, 'Não foi possível enviar a solicitação.');
  return res.status(201).json(data);
});

app.post('/api/admin/cells/:id/collaborators', auth(['admin']), async (req, res) => {
  const cellId = numericId(req.params.id);
  const fullName = clean(req.body?.fullName);
  const multiplier = Number(req.body?.salaryMultiplier ?? 1);
  if (!cellId || fullName.length < 3 || !Number.isFinite(multiplier) || multiplier < 1 || multiplier > 2) {
    return res.status(400).json({ error: 'Informe Célula, nome e remuneração entre 1 e 2 salários mínimos.' });
  }
  const { data, error } = await req.supabase.from('city_collaborators')
    .insert({ cell_id: cellId, full_name: fullName, salary_multiplier: multiplier, status: 'pending_review' })
    .select('id,cell_id,full_name,role_title,salary_multiplier,status,created_at').single();
  if (error) return fail(res, error, 'Não foi possível cadastrar o colaborador.');
  return res.status(201).json(data);
});



app.get('/api/admin/city-collaborators', auth(['admin']), async (req, res) => {
  const { data, error } = await req.supabase.from('city_collaborators')
    .select('id,cell_id,full_name,role_title,salary_multiplier,status,created_at,city_cells(city,state)')
    .order('created_at', { ascending: false });
  if (error) return fail(res, error, 'Não foi possível carregar os colaboradores das Células.');
  return res.json(data || []);
});

app.patch('/api/admin/city-collaborators/:id/status', auth(['admin']), async (req, res) => {
  const collaboratorId = numericId(req.params.id);
  const status = clean(req.body?.status);
  if (!collaboratorId || !['active','inactive','pending_review'].includes(status)) {
    return res.status(400).json({ error: 'Colaborador ou situação inválida.' });
  }
  const { data, error } = await req.supabase.from('city_collaborators')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', collaboratorId)
    .select('id,cell_id,full_name,status,salary_multiplier').maybeSingle();
  if (error) return fail(res, error, 'Não foi possível atualizar o colaborador.');
  if (!data) return res.status(404).json({ error: 'Colaborador não encontrado.' });
  return res.json(data);
});

app.get('/api/admin/cell-funding-requests', auth(['admin']), async (req, res) => {
  const { data, error } = await req.supabase.from('cell_funding_requests')
    .select('id,cell_id,amount,reason,status,requested_at,reviewed_at,admin_note,city_cells(city,state)')
    .order('requested_at', { ascending: false });
  if (error) return fail(res, error, 'Não foi possível carregar as solicitações das Células.');
  return res.json(data || []);
});

app.patch('/api/admin/cell-funding-requests/:id', auth(['admin']), async (req, res) => {
  const requestId = numericId(req.params.id);
  const status = clean(req.body?.status);
  const adminNote = clean(req.body?.adminNote);
  if (!requestId || !['approved','rejected'].includes(status)) {
    return res.status(400).json({ error: 'Solicitação ou decisão inválida.' });
  }
  const { data, error } = await req.supabase.from('cell_funding_requests')
    .update({ status, reviewed_by: req.user.id, reviewed_at: new Date().toISOString(), admin_note: adminNote || null })
    .eq('id', requestId).eq('status', 'pending')
    .select('id,cell_id,amount,reason,status,reviewed_at,admin_note').maybeSingle();
  if (error) return fail(res, error, 'Não foi possível registrar a decisão.');
  if (!data) return res.status(404).json({ error: 'Solicitação não encontrada ou já analisada.' });
  return res.json(data);
});

app.use((err, _req, res, _next) => {
  console.error(err);
  return res.status(500).json({ error: 'Erro interno.' });
});

app.listen(port, '0.0.0.0', () => console.log('AyBode API iniciada na porta ' + port));
