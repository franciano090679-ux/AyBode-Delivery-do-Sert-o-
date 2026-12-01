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
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL?.includes('render.com') ? { rejectUnauthorized: false } : undefined });
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(helmet());
app.use(cors({ origin: process.env.APP_ORIGIN ? process.env.APP_ORIGIN.split(',') : true }));
app.use(express.json({ limit: '32kb' }));

async function initDb() {
  if (!process.env.DATABASE_URL) { console.warn('DATABASE_URL ainda não configurada; API aguardando conexão.'); return; }
  const sql = await fs.readFile(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
}
function tokenFor(user) {
  return jwt.sign({ sub: String(user.id), role: user.role }, process.env.JWT_SECRET, { expiresIn: '12h' });
}
function auth(roles=[]) {
  return async (req,res,next) => {
    try {
      const raw = req.headers.authorization || '';
      const decoded = jwt.verify(raw.replace(/^Bearer\s+/i,''), process.env.JWT_SECRET);
      const result = await pool.query('SELECT id,email,role,full_name,status FROM users WHERE id=$1',[decoded.sub]);
      if (!result.rowCount || result.rows[0].status !== 'approved') return res.status(403).json({error:'Conta pendente ou bloqueada.'});
      req.user = result.rows[0];
      if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({error:'Acesso não permitido.'});
      next();
    } catch { return res.status(401).json({error:'Autenticação necessária.'}); }
  };
}
const clean = v => String(v ?? '').trim();
app.get('/health', async (_req,res) => {
  try { await pool.query('SELECT 1'); res.json({ok:true,service:'AyBode API',database:'connected'}); }
  catch { res.status(503).json({ok:false,database:'unavailable'}); }
});
app.use('/api', (req,res,next) => { if (!process.env.DATABASE_URL) return res.status(503).json({error:'Banco de dados ainda não conectado.'}); next(); });
app.post('/api/register/shop', async (req,res) => {
  const {email,password,fullName,phone,businessName,category,address,documentNumber,openingHours}=req.body||{};
  if (![email,password,fullName,phone,businessName,category,address].every(v=>clean(v)) || String(password).length<10) return res.status(400).json({error:'Preencha os campos obrigatórios. A senha deve ter pelo menos 10 caracteres.'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const hash=await bcrypt.hash(password,12);
    const u=await client.query('INSERT INTO users(email,password_hash,role,full_name,phone) VALUES(lower($1),$2,$3,$4,$5) RETURNING id,email,role,status',[email,hash,'lojista',clean(fullName),clean(phone)]);
    const s=await client.query('INSERT INTO shops(user_id,business_name,category,document_number,address,opening_hours) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[u.rows[0].id,clean(businessName),clean(category),clean(documentNumber)||null,clean(address),clean(openingHours)||null]);
    await client.query('COMMIT');
    res.status(201).json({message:'Cadastro recebido. Aguarde aprovação do administrador.',user:u.rows[0],shopId:s.rows[0].id});
  } catch(e) { await client.query('ROLLBACK'); res.status(e.code==='23505'?409:500).json({error:e.code==='23505'?'Este e-mail já está cadastrado.':'Não foi possível concluir o cadastro.'}); }
  finally { client.release(); }
});
app.post('/api/register/courier', async (req,res) => {
  const {email,password,fullName,phone,vehicleType,address,documentNumber}=req.body||{};
  if (![email,password,fullName,phone,vehicleType,address].every(v=>clean(v)) || String(password).length<10) return res.status(400).json({error:'Preencha os campos obrigatórios. A senha deve ter pelo menos 10 caracteres.'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const hash=await bcrypt.hash(password,12);
    const u=await client.query('INSERT INTO users(email,password_hash,role,full_name,phone) VALUES(lower($1),$2,$3,$4,$5) RETURNING id,email,role,status',[email,hash,'entregador',clean(fullName),clean(phone)]);
    const c=await client.query('INSERT INTO couriers(user_id,vehicle_type,document_number,address) VALUES($1,$2,$3,$4) RETURNING id',[u.rows[0].id,clean(vehicleType),clean(documentNumber)||null,clean(address)]);
    await client.query('COMMIT');
    res.status(201).json({message:'Cadastro recebido. Aguarde aprovação do administrador.',user:u.rows[0],courierId:c.rows[0].id});
  } catch(e) { await client.query('ROLLBACK'); res.status(e.code==='23505'?409:500).json({error:e.code==='23505'?'Este e-mail já está cadastrado.':'Não foi possível concluir o cadastro.'}); }
  finally { client.release(); }
});
app.post('/api/admin/first-access', async (req,res) => {
  const {setupToken,password,fullName}=req.body||{};
  if (!process.env.ADMIN_SETUP_TOKEN || setupToken!==process.env.ADMIN_SETUP_TOKEN) return res.status(403).json({error:'Token de configuração inválido.'});
  if (!process.env.ADMIN_EMAIL || !password || String(password).length<12) return res.status(400).json({error:'Configure o e-mail administrador e use senha com pelo menos 12 caracteres.'});
  try {
    const hash=await bcrypt.hash(password,12);
    const q=await pool.query(`INSERT INTO users(email,password_hash,role,full_name,phone,status)
      VALUES(lower($1),$2,'admin',$3,'não informado','approved')
      ON CONFLICT(email) DO NOTHING RETURNING id,email,role,status`,
      [process.env.ADMIN_EMAIL,hash,clean(fullName)||'Administrador AyBode']);
    if (!q.rowCount) return res.status(409).json({error:'O administrador já foi inicializado.'});
    res.status(201).json({message:'Administrador criado. Faça login.',user:q.rows[0]});
  } catch { res.status(500).json({error:'Falha ao criar administrador.'}); }
});
app.post('/api/login', async (req,res) => {
  const {email,password}=req.body||{};
  const q=await pool.query('SELECT id,email,password_hash,role,full_name,status FROM users WHERE email=lower($1)',[clean(email)]);
  if (!q.rowCount || !(await bcrypt.compare(String(password||''),q.rows[0].password_hash))) return res.status(401).json({error:'E-mail ou senha inválidos.'});
  const u=q.rows[0];
  if (u.status!=='approved') return res.status(403).json({error:'Cadastro aguardando aprovação ou bloqueado.'});
  res.json({token:tokenFor(u),user:{id:u.id,email:u.email,role:u.role,fullName:u.full_name}});
});
app.get('/api/admin/registrations',auth(['admin']),async(_req,res)=>{
  const q=await pool.query(`SELECT u.id,u.email,u.role,u.full_name,u.phone,u.status,u.created_at,
    s.business_name,s.category,s.address,c.vehicle_type,c.address AS courier_address
    FROM users u LEFT JOIN shops s ON s.user_id=u.id LEFT JOIN couriers c ON c.user_id=u.id
    WHERE u.role IN ('lojista','entregador') ORDER BY u.created_at DESC`);
  res.json(q.rows);
});
app.patch('/api/admin/users/:id/status',auth(['admin']),async(req,res)=>{
  const status=clean(req.body?.status);
  if(!['approved','blocked','pending'].includes(status)) return res.status(400).json({error:'Status inválido.'});
  const q=await pool.query("UPDATE users SET status=$1 WHERE id=$2 AND role IN ('lojista','entregador') RETURNING id,email,role,status",[status,req.params.id]);
  if(!q.rowCount) return res.status(404).json({error:'Cadastro não encontrado.'});
  await pool.query('INSERT INTO audit_log(actor_user_id,action,entity,entity_id) VALUES($1,$2,$3,$4)',[req.user.id,'status:'+status,'user',req.params.id]);
  res.json(q.rows[0]);
});
app.use((err,_req,res,_next)=>{console.error(err);res.status(500).json({error:'Erro interno.'});});
initDb().catch(e=>console.error('Falha ao inicializar banco:',e));
app.listen(port,'0.0.0.0',()=>console.log('AyBode API iniciada na porta '+port));
