import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const { Pool } = pg;
const port = process.env.PORT || 10000;
const supabaseAuth = process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
    })
  : null;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: /supabase\.co|pooler\.supabase\.com|render\.com/.test(process.env.DATABASE_URL || '') ? { rejectUnauthorized: false } : undefined
});
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(helmet());
app.use(cors({ origin: process.env.APP_ORIGIN ? process.env.APP_ORIGIN.split(',') : true }));
app.use(express.json({ limit: '32kb' }));

const clean = v => String(v ?? '').trim();
const money = n => Math.round(Number(n) * 100) / 100;

async function initDb() {
  if (!process.env.DATABASE_URL) {
    console.warn('DATABASE_URL ainda não configurada; API aguardando conexão.');
    return;
  }
  const sql = await fs.readFile(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
}
function auth(roles = []) {
  return async (req, res, next) => {
    try {
      if (!supabaseAuth) return res.status(503).json({ error: 'Autenticação Supabase ainda não configurada.' });
      const raw = req.headers.authorization || '';
      const token = raw.replace(/^Bearer\\s+/i, '').trim();
      if (!token) return res.status(401).json({ error: 'Autenticação necessária.' });

      const { data, error } = await supabaseAuth.auth.getUser(token);
      if (error || !data?.user) return res.status(401).json({ error: 'Sessão inválida ou expirada.' });

      const result = await pool.query(
        'SELECT id,email,role,full_name,status FROM users WHERE auth_user_id=$1',
        [data.user.id]
      );
      if (!result.rowCount) return res.status(403).json({ error: 'Perfil AyBode não encontrado.' });

      req.user = result.rows[0];
      if (req.user.status !== 'approved') return res.status(403).json({ error: 'Cadastro pendente ou bloqueado.' });
      if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: 'Acesso não permitido para este perfil.' });
      return next();
    } catch (error) {
      console.error('Falha ao validar sessão:', error);
      return res.status(500).json({ error: 'Não foi possível validar o acesso.' });
    }
  };
}
async function ownsShop(userId, shopId) {
  const q = await pool.query('SELECT id FROM shops WHERE id=$1 AND user_id=$2', [shopId, userId]);
  return q.rowCount > 0;
}
app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'AyBode API', database: 'connected', authentication: supabaseAuth ? 'supabase-configured' : 'not-configured' });
  } catch {
    res.status(503).json({ ok: false, database: 'unavailable' });
  }
});
app.use('/api', (req, res, next) => {
  if (!process.env.DATABASE_URL) return res.status(503).json({ error: 'Banco de dados ainda não conectado no Render.' });
  next();
});

// Public catalogue: only approved shops are visible.
app.get('/api/shops', async (_req, res) => {
  const q = await pool.query(`SELECT s.id,s.business_name,s.category,s.address,s.city,s.state,s.opening_hours,s.is_open
    FROM shops s JOIN users u ON u.id=s.user_id
    WHERE u.status='approved' AND u.role='lojista' ORDER BY s.business_name`);
  res.json(q.rows);
});
app.get('/api/shops/:id/products', async (req, res) => {
  const q = await pool.query(`SELECT p.id,p.shop_id,p.name,p.description,p.price,p.image_url,p.is_available
    FROM products p JOIN shops s ON s.id=p.shop_id JOIN users u ON u.id=s.user_id
    WHERE p.shop_id=$1 AND p.is_available=true AND u.status='approved' ORDER BY p.name`, [req.params.id]);
  res.json(q.rows);
});

// Applications for shop owners and couriers require an authenticated customer account.
app.post('/api/register/shop', auth(['cliente']), async (req, res) => {
  const { businessName, category, address, documentNumber, openingHours } = req.body || {};
  if (![businessName, category, address].every(v => clean(v))) {
    return res.status(400).json({ error: 'Informe nome do negócio, categoria e endereço.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await client.query(
      "UPDATE users SET role='lojista',status='pending',updated_at=NOW() WHERE id=$1 AND role='cliente' AND status='approved' RETURNING id",
      [req.user.id]
    );
    if (!user.rowCount) throw new Error('Esta conta não pode solicitar cadastro de loja.');
    const shop = await client.query(
      'INSERT INTO shops(user_id,business_name,category,document_number,address,opening_hours) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
      [req.user.id,clean(businessName),clean(category),clean(documentNumber)||null,clean(address),clean(openingHours)||null]
    );
    await client.query('COMMIT');
    res.status(201).json({ message: 'Solicitação de loja recebida. O acesso será liberado após análise do administrador.', shopId: shop.rows[0].id });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(error.code === '23505' ? 409 : 400).json({ error: error.message || 'Não foi possível registrar a loja.' });
  } finally { client.release(); }
});

app.post('/api/register/courier', auth(['cliente']), async (req, res) => {
  const { vehicleType, address, documentNumber } = req.body || {};
  if (![vehicleType, address].every(v => clean(v))) {
    return res.status(400).json({ error: 'Informe o tipo de veículo e o endereço.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const user = await client.query(
      "UPDATE users SET role='entregador',status='pending',updated_at=NOW() WHERE id=$1 AND role='cliente' AND status='approved' RETURNING id",
      [req.user.id]
    );
    if (!user.rowCount) throw new Error('Esta conta não pode solicitar cadastro de entregador.');
    const courier = await client.query(
      'INSERT INTO couriers(user_id,vehicle_type,document_number,address) VALUES($1,$2,$3,$4) RETURNING id',
      [req.user.id,clean(vehicleType),clean(documentNumber)||null,clean(address)]
    );
    await client.query('COMMIT');
    res.status(201).json({ message: 'Solicitação de entregador recebida. O acesso será liberado após análise do administrador.', courierId: courier.rows[0].id });
  } catch (error) {
    await client.query('ROLLBACK');
    res.status(error.code === '23505' ? 409 : 400).json({ error: error.message || 'Não foi possível registrar o entregador.' });
  } finally { client.release(); }
});

// Customer profiles are created automatically by the Supabase Auth database trigger.
app.post('/api/register/customer', (_req, res) => {
  res.status(410).json({ error: 'O cadastro de cliente agora é feito pela autenticação segura do AyBode.' });
});

// Passwords and sessions are managed by Supabase Auth, never by this API.
app.post('/api/login', (_req, res) => {
  res.status(410).json({ error: 'Use o formulário Entrar do AyBode para autenticar com Supabase.' });
});
app.post('/api/admin/first-access', (_req, res) => {
  res.status(410).json({ error: 'O primeiro acesso do administrador usa o e-mail verificado no Supabase Auth.' });
});

// Store owners manage only their own catalogue.
app.post('/api/shops/:id/products', auth(['lojista']), async (req, res) => {
  if (!await ownsShop(req.user.id, req.params.id)) return res.status(403).json({ error: 'Loja não pertence a esta conta.' });
  const { name,description,price,imageUrl,stockQuantity } = req.body || {};
  if (!clean(name) || !Number.isFinite(Number(price)) || Number(price) < 0) return res.status(400).json({ error: 'Informe nome e preço válido.' });
  const q = await pool.query(`INSERT INTO products(shop_id,name,description,price,image_url,stock_quantity)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
    [req.params.id,clean(name),clean(description)||null,money(price),clean(imageUrl)||null,stockQuantity===''||stockQuantity==null?null:Number(stockQuantity)]);
  res.status(201).json(q.rows[0]);
});
app.patch('/api/products/:id', auth(['lojista']), async (req, res) => {
  const own = await pool.query('SELECT p.id FROM products p JOIN shops s ON s.id=p.shop_id WHERE p.id=$1 AND s.user_id=$2', [req.params.id,req.user.id]);
  if (!own.rowCount) return res.status(404).json({ error: 'Produto não encontrado nesta loja.' });
  const { name,description,price,imageUrl,isAvailable,stockQuantity } = req.body || {};
  const q = await pool.query(`UPDATE products SET
    name=COALESCE($1,name), description=COALESCE($2,description), price=COALESCE($3,price),
    image_url=COALESCE($4,image_url), is_available=COALESCE($5,is_available),
    stock_quantity=COALESCE($6,stock_quantity), updated_at=NOW()
    WHERE id=$7 RETURNING *`,
    [name==null?null:clean(name),description==null?null:clean(description),price==null?null:money(price),
     imageUrl==null?null:clean(imageUrl),typeof isAvailable==='boolean'?isAvailable:null,
     stockQuantity==null?null:Number(stockQuantity),req.params.id]);
  res.json(q.rows[0]);
});

// Create an order using current catalogue prices, never prices sent by the browser.
app.post('/api/orders', auth(['cliente']), async (req, res) => {
  const { shopId,items,deliveryAddress,customerNote,paymentMethod } = req.body || {};
  if (!shopId || !Array.isArray(items) || !items.length || !clean(deliveryAddress)) return res.status(400).json({ error: 'Informe loja, itens e endereço de entrega.' });
  if (!['cash','pix','card_on_delivery'].includes(paymentMethod || 'cash')) return res.status(400).json({ error: 'Forma de pagamento inválida.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const customer = await client.query('SELECT id FROM customers WHERE user_id=$1', [req.user.id]);
    if (!customer.rowCount) throw new Error('Perfil de cliente não encontrado.');
    const shop = await client.query(`SELECT s.id FROM shops s JOIN users u ON u.id=s.user_id WHERE s.id=$1 AND u.status='approved'`, [shopId]);
    if (!shop.rowCount) throw new Error('Loja indisponível.');
    let subtotal = 0;
    const lines = [];
    for (const item of items) {
      const product = await client.query('SELECT id,name,price FROM products WHERE id=$1 AND shop_id=$2 AND is_available=true', [item.productId,shopId]);
      const qty = Number(item.quantity);
      if (!product.rowCount || !Number.isInteger(qty) || qty < 1 || qty > 50) throw new Error('Produto ou quantidade inválida.');
      const price = Number(product.rows[0].price);
      const lineTotal = money(price * qty);
      subtotal = money(subtotal + lineTotal);
      lines.push({ ...product.rows[0], quantity:qty, lineTotal });
    }
    const deliveryFee = 0;
    const order = await client.query(`INSERT INTO orders(customer_id,shop_id,status,subtotal,delivery_fee,total,delivery_address,customer_note,payment_method)
      VALUES($1,$2,'pending',$3,$4,$5,$6,$7,$8) RETURNING *`,
      [customer.rows[0].id,shopId,subtotal,deliveryFee,money(subtotal+deliveryFee),clean(deliveryAddress),clean(customerNote)||null,paymentMethod||'cash']);
    for (const line of lines) await client.query(`INSERT INTO order_items(order_id,product_id,product_name,unit_price,quantity,line_total)
      VALUES($1,$2,$3,$4,$5,$6)`, [order.rows[0].id,line.id,line.name,line.price,line.quantity,line.lineTotal]);
    await client.query('INSERT INTO order_events(order_id,actor_user_id,new_status,note) VALUES($1,$2,$3,$4)',
      [order.rows[0].id,req.user.id,'pending','Pedido criado']);
    await client.query('COMMIT');
    res.status(201).json({ message:'Pedido recebido pela plataforma. A loja precisa confirmar.', order:order.rows[0], items:lines });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(400).json({ error:e.message || 'Não foi possível criar o pedido.' });
  } finally { client.release(); }
});

app.get('/api/orders', auth(), async (req, res) => {
  let where = '', params = [];
  if (req.user.role === 'cliente') {
    where = 'o.customer_id=(SELECT id FROM customers WHERE user_id=$1)'; params=[req.user.id];
  } else if (req.user.role === 'lojista') {
    where = 'o.shop_id IN (SELECT id FROM shops WHERE user_id=$1)'; params=[req.user.id];
  } else if (req.user.role === 'entregador') {
    where = '(o.courier_id=(SELECT id FROM couriers WHERE user_id=$1) OR (o.courier_id IS NULL AND o.status=\'ready_for_pickup\'))'; params=[req.user.id];
  } else if (req.user.role !== 'admin') return res.status(403).json({ error:'Acesso não permitido.' });
  const q = await pool.query(`SELECT o.*,s.business_name,c.full_name AS customer_name
    FROM orders o JOIN shops s ON s.id=o.shop_id
    JOIN customers cu ON cu.id=o.customer_id JOIN users c ON c.id=cu.user_id
    ${where ? 'WHERE '+where : ''} ORDER BY o.created_at DESC LIMIT 100`, params);
  res.json(q.rows);
});

app.patch('/api/orders/:id/status', auth(['admin','lojista','entregador']), async (req, res) => {
  const next = clean(req.body?.status);
  const allowed = ['confirmed','preparing','ready_for_pickup','out_for_delivery','delivered','cancelled'];
  if (!allowed.includes(next)) return res.status(400).json({ error:'Status inválido.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const q = await client.query(`SELECT o.*,s.user_id AS shop_owner,c.user_id AS courier_owner
      FROM orders o JOIN shops s ON s.id=o.shop_id LEFT JOIN couriers c ON c.id=o.courier_id
      WHERE o.id=$1 FOR UPDATE OF o`, [req.params.id]);
    if (!q.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error:'Pedido não encontrado.' }); }
    const o = q.rows[0];
    const isShopOwner = req.user.role==='lojista' && String(o.shop_owner)===String(req.user.id);
    const isCourier = req.user.role==='entregador' && String(o.courier_owner)===String(req.user.id);
    if (req.user.role==='lojista' && !isShopOwner || req.user.role==='entregador' && !isCourier) {
      await client.query('ROLLBACK'); return res.status(403).json({ error:'Você não pode alterar este pedido.' });
    }
    const shopStatuses = ['confirmed','preparing','ready_for_pickup','cancelled'];
    const courierStatuses = ['out_for_delivery','delivered'];
    if (isShopOwner && !shopStatuses.includes(next) || isCourier && !courierStatuses.includes(next)) {
      await client.query('ROLLBACK'); return res.status(403).json({ error:'Etapa não permitida para este perfil.' });
    }
    const updated = await client.query('UPDATE orders SET status=$1,updated_at=NOW() WHERE id=$2 RETURNING *', [next,req.params.id]);
    await client.query('INSERT INTO order_events(order_id,actor_user_id,old_status,new_status,note) VALUES($1,$2,$3,$4,$5)',
      [req.params.id,req.user.id,o.status,next,clean(req.body?.note)||null]);
    await client.query('INSERT INTO audit_log(actor_user_id,action,entity,entity_id) VALUES($1,$2,$3,$4)',
      [req.user.id,'order_status:'+next,'order',req.params.id]);
    await client.query('COMMIT');
    res.json(updated.rows[0]);
  } catch {
    await client.query('ROLLBACK'); res.status(500).json({ error:'Falha ao atualizar pedido.' });
  } finally { client.release(); }
});
app.post('/api/courier/orders/:id/accept', auth(['entregador']), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const courier = await client.query('SELECT id FROM couriers WHERE user_id=$1 AND availability<>\'offline\'', [req.user.id]);
    if (!courier.rowCount) { await client.query('ROLLBACK'); return res.status(403).json({ error:'Ative sua disponibilidade antes de aceitar entregas.' }); }
    const q = await client.query(`UPDATE orders SET courier_id=$1,status='out_for_delivery',updated_at=NOW()
      WHERE id=$2 AND courier_id IS NULL AND status='ready_for_pickup' RETURNING *`, [courier.rows[0].id,req.params.id]);
    if (!q.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error:'Pedido já foi aceito ou não está pronto para retirada.' }); }
    await client.query('UPDATE couriers SET availability=\'busy\' WHERE id=$1', [courier.rows[0].id]);
    await client.query('INSERT INTO order_events(order_id,actor_user_id,old_status,new_status,note) VALUES($1,$2,$3,$4,$5)',
      [req.params.id,req.user.id,'ready_for_pickup','out_for_delivery','Entrega aceita pelo entregador']);
    await client.query('COMMIT');
    res.json(q.rows[0]);
  } catch {
    await client.query('ROLLBACK'); res.status(500).json({ error:'Falha ao aceitar entrega.' });
  } finally { client.release(); }
});
app.patch('/api/courier/availability', auth(['entregador']), async (req,res) => {
  const availability=clean(req.body?.availability);
  if (!['offline','available'].includes(availability)) return res.status(400).json({error:'Disponibilidade inválida.'});
  const q=await pool.query('UPDATE couriers SET availability=$1 WHERE user_id=$2 AND availability<>\'busy\' RETURNING id,availability',[availability,req.user.id]);
  if (!q.rowCount) return res.status(409).json({error:'Entregador não encontrado ou com entrega em andamento.'});
  res.json(q.rows[0]);
});

app.get('/api/admin/registrations', auth(['admin']), async (_req,res) => {
  const q=await pool.query(`SELECT u.id,u.email,u.role,u.full_name,u.phone,u.status,u.created_at,
    s.business_name,s.category,s.address,c.vehicle_type,c.address AS courier_address
    FROM users u LEFT JOIN shops s ON s.user_id=u.id LEFT JOIN couriers c ON c.user_id=u.id
    WHERE u.role IN ('lojista','entregador','cliente') ORDER BY u.created_at DESC`);
  res.json(q.rows);
});
app.patch('/api/admin/users/:id/status', auth(['admin']), async (req,res) => {
  const status=clean(req.body?.status);
  if (!['approved','blocked','pending'].includes(status)) return res.status(400).json({error:'Status inválido.'});
  const q=await pool.query(`UPDATE users SET status=$1,updated_at=NOW()
    WHERE id=$2 AND role IN ('lojista','entregador','cliente') RETURNING id,email,role,status`,[status,req.params.id]);
  if (!q.rowCount) return res.status(404).json({error:'Cadastro não encontrado.'});
  await pool.query('INSERT INTO audit_log(actor_user_id,action,entity,entity_id) VALUES($1,$2,$3,$4)',
    [req.user.id,'status:'+status,'user',req.params.id]);
  res.json(q.rows[0]);
});
app.use((err,_req,res,_next)=>{ console.error(err); res.status(500).json({error:'Erro interno.'}); });
initDb().catch(e=>console.error('Falha ao inicializar banco:',e));
app.listen(port,'0.0.0.0',()=>console.log('AyBode API iniciada na porta '+port));
