import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const { Pool } = pg;
const port = process.env.PORT || 10000;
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
function tokenFor(user) {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET ausente ou muito curto.');
  return jwt.sign({ sub: String(user.id), role: user.role }, process.env.JWT_SECRET, { expiresIn: '12h' });
}
function auth(roles = []) {
  return async (req, res, next) => {
    try {
      if (!process.env.JWT_SECRET) return res.status(503).json({ error: 'Autenticação ainda não configurada.' });
      const raw = req.headers.authorization || '';
      const decoded = jwt.verify(raw.replace(/^Bearer\s+/i, ''), process.env.JWT_SECRET);
      const result = await pool.query('SELECT id,email,role,full_name,status FROM users WHERE id=$1', [decoded.sub]);
      if (!result.rowCount || result.rows[0].status !== 'approved') return res.status(403).json({ error: 'Conta pendente ou bloqueada.' });
      req.user = result.rows[0];
      if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: 'Acesso não permitido.' });
      next();
    } catch {
      return res.status(401).json({ error: 'Autenticação necessária.' });
    }
  };
}
async function ownsShop(userId, shopId) {
  const q = await pool.query('SELECT id FROM shops WHERE id=$1 AND user_id=$2', [shopId, userId]);
  return q.rowCount > 0;
}
app.get('/api/public-config', (_req,res) => {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return res.status(503).json({error:'Configuração pública do Supabase indisponível.'});
  res.set('Cache-Control','no-store').json({supabaseUrl:process.env.SUPABASE_URL,supabaseAnonKey:process.env.SUPABASE_ANON_KEY});
});
app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'AyBode API', database: 'connected' });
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

// Shop and courier applications are held for administrator approval.
app.post('/api/register/shop', async (req, res) => {
  const { email, password, fullName, phone, businessName, category, address, documentNumber, openingHours } = req.body || {};
  if (![email,password,fullName,phone,businessName,category,address].every(v => clean(v)) || String(password).length < 10) {
    return res.status(400).json({ error: 'Preencha os campos obrigatórios. A senha deve ter pelo menos 10 caracteres.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const hash = await bcrypt.hash(password, 12);
    const u = await client.query('INSERT INTO users(email,password_hash,role,full_name,phone) VALUES(lower($1),$2,$3,$4,$5) RETURNING id,email,role,status',
      [email,hash,'lojista',clean(fullName),clean(phone)]);
    const s = await client.query('INSERT INTO shops(user_id,business_name,category,document_number,address,opening_hours) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
      [u.rows[0].id,clean(businessName),clean(category),clean(documentNumber)||null,clean(address),clean(openingHours)||null]);
    await client.query('COMMIT');
    res.status(201).json({ message: 'Cadastro recebido. Aguarde aprovação do administrador.', user: u.rows[0], shopId: s.rows[0].id });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(e.code === '23505' ? 409 : 500).json({ error: e.code === '23505' ? 'Este e-mail já está cadastrado.' : 'Não foi possível concluir o cadastro.' });
  } finally { client.release(); }
});
app.post('/api/register/courier', async (req, res) => {
  const { email,password,fullName,phone,vehicleType,address,documentNumber } = req.body || {};
  if (![email,password,fullName,phone,vehicleType,address].every(v => clean(v)) || String(password).length < 10) {
    return res.status(400).json({ error: 'Preencha os campos obrigatórios. A senha deve ter pelo menos 10 caracteres.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const hash = await bcrypt.hash(password, 12);
    const u = await client.query('INSERT INTO users(email,password_hash,role,full_name,phone) VALUES(lower($1),$2,$3,$4,$5) RETURNING id,email,role,status',
      [email,hash,'entregador',clean(fullName),clean(phone)]);
    const c = await client.query('INSERT INTO couriers(user_id,vehicle_type,document_number,address) VALUES($1,$2,$3,$4) RETURNING id',
      [u.rows[0].id,clean(vehicleType),clean(documentNumber)||null,clean(address)]);
    await client.query('COMMIT');
    res.status(201).json({ message: 'Cadastro recebido. Aguarde aprovação do administrador.', user: u.rows[0], courierId: c.rows[0].id });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(e.code === '23505' ? 409 : 500).json({ error: e.code === '23505' ? 'Este e-mail já está cadastrado.' : 'Não foi possível concluir o cadastro.' });
  } finally { client.release(); }
});
app.post('/api/register/customer', async (req, res) => {
  const { email,password,fullName,phone,address } = req.body || {};
  if (![email,password,fullName,phone].every(v => clean(v)) || String(password).length < 10) {
    return res.status(400).json({ error: 'Informe nome, e-mail, telefone e senha com pelo menos 10 caracteres.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const hash = await bcrypt.hash(password, 12);
    const u = await client.query(`INSERT INTO users(email,password_hash,role,full_name,phone,status)
      VALUES(lower($1),$2,'cliente',$3,$4,'approved') RETURNING id,email,role,status`,
      [email,hash,clean(fullName),clean(phone)]);
    await client.query('INSERT INTO customers(user_id,default_address) VALUES($1,$2)', [u.rows[0].id,clean(address)||null]);
    await client.query('COMMIT');
    res.status(201).json({ message: 'Conta de cliente criada. Você já pode entrar.', user: u.rows[0] });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(e.code === '23505' ? 409 : 500).json({ error: e.code === '23505' ? 'Este e-mail já está cadastrado.' : 'Não foi possível criar a conta.' });
  } finally { client.release(); }
});

app.post('/api/admin/first-access', async (req, res) => {
  const { setupToken,password,fullName } = req.body || {};
  if (!process.env.ADMIN_SETUP_TOKEN || setupToken !== process.env.ADMIN_SETUP_TOKEN) return res.status(403).json({ error: 'Token de configuração inválido.' });
  if (!process.env.ADMIN_EMAIL || !password || String(password).length < 12) return res.status(400).json({ error: 'Configure o e-mail administrador e use senha com pelo menos 12 caracteres.' });
  try {
    const hash = await bcrypt.hash(password, 12);
    const q = await pool.query(`INSERT INTO users(email,password_hash,role,full_name,phone,status)
      VALUES(lower($1),$2,'admin',$3,'não informado','approved')
      ON CONFLICT(email) DO NOTHING RETURNING id,email,role,status`,
      [process.env.ADMIN_EMAIL,hash,clean(fullName)||'Administrador AyBode']);
    if (!q.rowCount) return res.status(409).json({ error: 'O administrador já foi inicializado.' });
    res.status(201).json({ message: 'Administrador criado. Faça login.', user: q.rows[0] });
  } catch { res.status(500).json({ error: 'Falha ao criar administrador.' }); }
});
app.post('/api/login', async (req, res) => {
  const { email,password } = req.body || {};
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) return res.status(503).json({ error: 'Autenticação ainda não configurada.' });
  const q = await pool.query('SELECT id,email,password_hash,role,full_name,status FROM users WHERE email=lower($1)', [clean(email)]);
  if (!q.rowCount || !(await bcrypt.compare(String(password||''), q.rows[0].password_hash))) return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
  const u = q.rows[0];
  if (u.status !== 'approved') return res.status(403).json({ error: 'Cadastro aguardando aprovação ou bloqueado.' });
  res.json({ token: tokenFor(u), user: { id:u.id,email:u.email,role:u.role,fullName:u.full_name } });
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

app.patch('/api/orders/:id/payment-status', auth(['admin','lojista']), async (req, res) => {
  const next = clean(req.body?.paymentStatus);
  if (!['paid','pending'].includes(next)) return res.status(400).json({ error:'Situação de recebimento inválida.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const q = await client.query(`SELECT o.*,s.user_id AS shop_owner
      FROM orders o JOIN shops s ON s.id=o.shop_id
      WHERE o.id=$1 FOR UPDATE OF o`, [req.params.id]);
    if (!q.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error:'Pedido não encontrado.' });
    }
    const order = q.rows[0];
    const isShopOwner = req.user.role === 'lojista' && String(order.shop_owner) === String(req.user.id);
    if (req.user.role === 'lojista' && !isShopOwner) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error:'Você não pode atualizar o recebimento deste pedido.' });
    }
    const updated = await client.query(
      'UPDATE orders SET payment_status=$1,updated_at=NOW() WHERE id=$2 RETURNING *',
      [next, req.params.id]
    );
    await client.query(
      'INSERT INTO audit_log(actor_user_id,action,entity,entity_id) VALUES($1,$2,$3,$4)',
      [req.user.id, 'payment_status:' + next, 'order', req.params.id]
    );
    await client.query('COMMIT');
    res.json(updated.rows[0]);
  } catch {
    await client.query('ROLLBACK');
    res.status(500).json({ error:'Falha ao atualizar o recebimento.' });
  } finally {
    client.release();
  }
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
    if (isCourier && next==='delivered') await client.query("UPDATE couriers SET availability='available' WHERE user_id=$1",[req.user.id]);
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
app.get('/api/courier/orders', auth(['entregador']), async (req,res) => {
  try {
    const courierQ = await pool.query('SELECT id,availability FROM couriers WHERE user_id=$1',[req.user.id]);
    if (!courierQ.rowCount) return res.status(404).json({error:'Perfil de entregador não encontrado.'});
    const courier = courierQ.rows[0];
    const ordersQ = await pool.query(`
      SELECT o.id,o.status,o.total,o.delivery_fee,o.delivery_address,o.customer_note,o.created_at,
        jsonb_build_object('name',s.business_name,'address',s.address,'phone',su.phone) AS shop,
        jsonb_build_object('name',cu.full_name,'phone',cu.phone) AS customer,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('name',oi.product_name,'quantity',oi.quantity) ORDER BY oi.id)
          FROM order_items oi WHERE oi.order_id=o.id),'[]'::jsonb) AS items
      FROM orders o
      JOIN shops s ON s.id=o.shop_id
      JOIN users su ON su.id=s.user_id
      JOIN customers c ON c.id=o.customer_id
      JOIN users cu ON cu.id=c.user_id
      WHERE o.courier_id=$1 OR (o.courier_id IS NULL AND o.status='ready_for_pickup' AND $2='available')
      ORDER BY CASE WHEN o.courier_id=$1 THEN 0 ELSE 1 END,o.created_at DESC
      LIMIT 100
    `,[courier.id,courier.availability]);
    res.set('Cache-Control','no-store').json({availability:courier.availability,orders:ordersQ.rows});
  } catch {
    res.status(500).json({error:'Não foi possível carregar suas entregas.'});
  }
});

app.post('/api/courier/orders/:id/accept', auth(['entregador']), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const courier = await client.query('SELECT id FROM couriers WHERE user_id=$1 AND availability=\'available\'', [req.user.id]);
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

// Exchange the owner's verified Supabase email session for the API's own short-lived admin token.
app.post('/api/auth/owner-session', async (req,res) => {
  try {
    const accessToken=clean(req.body?.accessToken);
    if (!accessToken || !process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return res.status(400).json({error:'Sessão de proprietário inválida.'});
    const verified=await fetch(process.env.SUPABASE_URL.replace(/\/$/, '')+'/auth/v1/user',{headers:{apikey:process.env.SUPABASE_ANON_KEY,Authorization:'Bearer '+accessToken}});
    const identity=await verified.json().catch(()=>({}));
    const ownerEmail=clean(process.env.ADMIN_EMAIL).toLowerCase();
    if(!verified.ok || !identity.email || identity.email.toLowerCase()!==ownerEmail) return res.status(403).json({error:'Acesso exclusivo do proprietário geral.'});
    const q=await pool.query("SELECT id,email,role,full_name,status FROM users WHERE lower(email)=lower($1) AND role='admin' AND status='approved'",[ownerEmail]);
    if(!q.rowCount) return res.status(403).json({error:'Conta administrativa do proprietário não está aprovada na base do Bode.'});
    res.json({token:tokenFor(q.rows[0]),user:{email:q.rows[0].email,role:q.rows[0].role,fullName:q.rows[0].full_name}});
  } catch { res.status(401).json({error:'Não foi possível validar a sessão do proprietário.'}); }
});
app.get('/api/admin/cells', auth(['admin']), async (_req,res) => {
  const q=await pool.query(`SELECT c.id,c.city,c.state,c.status,c.created_at,
    CASE WHEN u.id IS NULL THEN NULL ELSE json_build_object('full_name',u.full_name,'email',u.email,'status',u.status) END AS users
    FROM city_cells c LEFT JOIN users u ON u.id=c.manager_user_id ORDER BY c.city,c.state`);
  res.json(q.rows);
});
app.get('/api/admin/dashboard', auth(['admin']), async (_req,res) => {
  const count=async(sql)=>Number((await pool.query(sql)).rows[0].n||0);
  const [users,shops,products,customers,couriers,orders,cityCells,pendingApprovals,openOrders,completedOrders]=await Promise.all([
    count("SELECT count(*)::int n FROM users"),count("SELECT count(*)::int n FROM shops"),count("SELECT count(*)::int n FROM products"),
    count("SELECT count(*)::int n FROM customers"),count("SELECT count(*)::int n FROM couriers"),count("SELECT count(*)::int n FROM orders"),
    count("SELECT count(*)::int n FROM city_cells"),count("SELECT count(*)::int n FROM users WHERE status='pending'"),
    count("SELECT count(*)::int n FROM orders WHERE status IN ('pending','confirmed','preparing','ready_for_pickup','out_for_delivery')"),
    count("SELECT count(*)::int n FROM orders WHERE status='delivered'")
  ]);
  res.json({users,shops,products,customers,couriers,orders,cityCells,pendingApprovals,openOrders,completedOrders,generatedAt:new Date().toISOString()});
});
app.get('/api/admin/couriers', auth(['admin']), async (_req,res) => {
  const q=await pool.query(`SELECT c.id,c.vehicle_type,c.availability,c.city,c.state,c.address,c.created_at,
    u.full_name,u.email,u.phone,u.status AS account_status,
    count(o.id) FILTER (WHERE o.status='out_for_delivery')::int AS active_deliveries,
    count(o.id) FILTER (WHERE o.status='delivered')::int AS completed_deliveries
    FROM couriers c JOIN users u ON u.id=c.user_id LEFT JOIN orders o ON o.courier_id=c.id
    GROUP BY c.id,u.id ORDER BY u.full_name`);
  res.json(q.rows);
});
app.use((err,_req,res,_next)=>{ console.error(err); res.status(500).json({error:'Erro interno.'}); });
initDb().catch(e=>console.error('Falha ao inicializar banco:',e));
app.listen(port,'0.0.0.0',()=>console.log('AyBode API iniciada na porta '+port));
