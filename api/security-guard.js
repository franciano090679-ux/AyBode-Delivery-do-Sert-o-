import { createClient } from '@supabase/supabase-js';

const WINDOW_MS = 60_000;
const BLOCK_MS = 15 * 60_000;
const MAX_REQUESTS_PER_WINDOW = 240;
const MAX_EVENTS = 200;

const signatures = [
  ['path_traversal', /(?:\.\.\/|%2e%2e(?:%2f|\/)|%2e%2e\\)/i],
  ['null_byte', /%00|\u0000/i],
  ['sql_injection_probe', /(?:union\s+select|information_schema|sleep\s*\(|benchmark\s*\(|or\s+1\s*=\s*1)/i],
  ['script_injection_probe', /<\s*script\b|javascript\s*:/i],
  ['common_scanner_path', /(?:\/\.env(?:\b|\/)|\/\.git(?:\/|$)|phpmyadmin|\/wp-admin)/i]
];

function collectStrings(value, output, depth = 0) {
  if (depth > 4 || output.length >= 30 || value == null) return;
  if (typeof value === 'string') output.push(value.slice(0, 1200));
  else if (Array.isArray(value)) value.slice(0, 20).forEach(item => collectStrings(item, output, depth + 1));
  else if (typeof value === 'object') Object.entries(value).slice(0, 30).forEach(([key, item]) => {
    output.push(String(key).slice(0, 100));
    collectStrings(item, output, depth + 1);
  });
}

export function detectSecuritySignals(req) {
  const values = [String(req.originalUrl || req.url || ''), String(req.headers?.['user-agent'] || '').slice(0, 300)];
  collectStrings(req.body, values);
  const found = new Set();
  for (const value of values) {
    for (const [name, pattern] of signatures) if (pattern.test(value)) found.add(name);
  }
  return [...found];
}

export function registerSecurityGuard(app, { auth, supabaseUrl }) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const admin = supabaseUrl && serviceKey
    ? createClient(supabaseUrl, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;
  const activity = new Map();
  const blocked = new Map();
  const recentEvents = [];

  async function record(event) {
    recentEvents.unshift(event);
    if (recentEvents.length > MAX_EVENTS) recentEvents.length = MAX_EVENTS;
    if (!admin) {
      console.warn('AYBODE_SECURITY_EVENT', JSON.stringify(event));
      return;
    }
    const { error } = await admin.from('security_events').insert({
      event_type: event.event_type,
      severity: event.severity,
      source_ip: event.source_ip,
      route: event.route,
      method: event.method,
      user_agent: event.user_agent,
      details: event.details
    });
    if (error) console.error('AyBode security event persistence failed:', error.message);
  }

  function strike(ip) {
    const now = Date.now();
    const old = activity.get(ip) || { start: now, requests: 0, strikes: 0, strikeStart: now };
    if (now - old.start > WINDOW_MS) { old.start = now; old.requests = 0; }
    if (now - old.strikeStart > 10 * 60_000) { old.strikeStart = now; old.strikes = 0; }
    old.requests += 1;
    activity.set(ip, old);
    if (activity.size > 5000) {
      for (const [key, entry] of activity) {
        if (now - entry.start > 10 * 60_000) activity.delete(key);
        if (activity.size <= 4000) break;
      }
    }
    if (blocked.size > 5000) {
      for (const [key, until] of blocked) {
        if (until <= now) blocked.delete(key);
        if (blocked.size <= 4000) break;
      }
    }
    return old;
  }

  app.use((req, res, next) => {
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 80);
    const now = Date.now();
    const until = blocked.get(ip) || 0;
    if (until > now) return res.status(429).json({ error: 'Acesso temporariamente limitado por proteção automática do AyBode.' });
    if (until) blocked.delete(ip);

    const state = strike(ip);
    if (state.requests > MAX_REQUESTS_PER_WINDOW) {
      blocked.set(ip, now + BLOCK_MS);
      void record({
        event_type: 'request_rate_limit', severity: 'high', source_ip: ip,
        route: String(req.path || '').slice(0, 180), method: req.method,
        user_agent: String(req.headers['user-agent'] || '').slice(0, 300),
        details: { requests_in_60_seconds: state.requests, block_minutes: 15 }
      });
      return res.status(429).json({ error: 'Muitas solicitações. Tente novamente em alguns minutos.' });
    }

    const signals = detectSecuritySignals(req);
    if (signals.length) {
      state.strikes += signals.length;
      void record({
        event_type: 'suspicious_request', severity: 'medium', source_ip: ip,
        route: String(req.path || '').slice(0, 180), method: req.method,
        user_agent: String(req.headers['user-agent'] || '').slice(0, 300),
        details: { signals }
      });
      if (state.strikes >= 5) {
        blocked.set(ip, now + BLOCK_MS);
        void record({
          event_type: 'automatic_temporary_block', severity: 'high', source_ip: ip,
          route: String(req.path || '').slice(0, 180), method: req.method,
          user_agent: String(req.headers['user-agent'] || '').slice(0, 300),
          details: { strikes_in_10_minutes: state.strikes, block_minutes: 15 }
        });
        return res.status(429).json({ error: 'Solicitação bloqueada pela proteção automática do AyBode.' });
      }
    }

    res.on('finish', () => {
      if (res.statusCode === 401 || res.statusCode === 403 || res.statusCode === 429) {
        const protectedRoute = /auth|login|register|orders|admin/i.test(req.path || '');
        if (!protectedRoute) return;
        state.strikes += 1;
        void record({
          event_type: res.statusCode === 429 ? 'rate_limit_response' : 'authorization_failure',
          severity: res.statusCode === 429 ? 'medium' : 'low',
          source_ip: ip, route: String(req.path || '').slice(0, 180),
          method: req.method, user_agent: String(req.headers['user-agent'] || '').slice(0, 300),
          details: { status_code: res.statusCode }
        });
        if (state.strikes >= 8) blocked.set(ip, Date.now() + BLOCK_MS);
      }
    });
    next();
  });

  app.get('/api/admin/security/events', auth(['admin']), async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    if (!admin) return res.json({ persistent_logging: false, events: recentEvents.slice(0, limit) });
    const { data, error } = await admin.from('security_events')
      .select('id,event_type,severity,source_ip,route,method,user_agent,details,created_at')
      .gte('created_at', new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString())
      .order('created_at', { ascending: false }).limit(limit);
    if (error) return res.status(503).json({ error: 'Registro de segurança ainda não está disponível.' });
    return res.json({ persistent_logging: true, events: data || [] });
  });

  app.get('/api/admin/security/status', auth(['admin']), (_req, res) => {
    return res.json({
      enabled: true,
      persistent_logging: Boolean(admin),
      protections: ['request anomaly signatures', 'request rate limiting', 'temporary IP blocks', 'admin-only security event feed'],
      limitations: ['not an antivirus', 'does not scan uploaded files', 'does not guarantee detection of every attack']
    });
  });
}
