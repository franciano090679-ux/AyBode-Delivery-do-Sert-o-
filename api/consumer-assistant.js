import { rateLimit } from 'express-rate-limit';

const normalize = value => String(value || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const ignored = new Set(['qual','quais','para','com','uma','dos','das','por','tem','ter','voce','aqui','mais','como','onde','quero','preciso','procuro','procura','bom','boa']);

export function findConsumerMatches(message, catalog, limit = 5) {
  const terms = normalize(message).split(/[^a-z0-9]+/).filter(term => term.length > 2 && !ignored.has(term));
  if (!terms.length) return [];
  return (catalog || []).filter(item => {
    const haystack = normalize([item.name, item.description, item.shop, item.category].join(' '));
    return terms.some(term => haystack.includes(term));
  }).slice(0, limit);
}

export function buildConsumerReply(message, catalog) {
  const matches = findConsumerMatches(message, catalog);
  if (!catalog?.length) {
    return { reply: 'Ainda não há lojas abertas com produtos publicados no catálogo de Tamboril. Volte em breve!', matches: [] };
  }
  if (!matches.length) {
    return { reply: 'Não encontrei esse produto no catálogo disponível agora. Tente informar o nome do produto ou a categoria, como mercado, lanche ou refeição.', matches: [] };
  }
  const lines = matches.map(item => '• ' + item.name + ' — ' +
    Number(item.price).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) +
    ' · ' + item.shop);
  return {
    reply: 'Encontrei estas opções no catálogo atual de Tamboril:\\n' + lines.join('\\n') +
      '\\n\\nOs preços e a disponibilidade são os informados pelas lojas no momento da consulta.',
    matches: matches.map(item => ({
      product_id: item.id,
      shop_id: item.shop_id,
      name: item.name,
      price: Number(item.price),
      shop: item.shop
    }))
  };
}

export function registerConsumerAssistant(app, { supabaseAnon }) {
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Muitas perguntas em pouco tempo. Aguarde um minuto.' }
  });

  app.post('/api/consumer/assistant', limiter, async (req, res) => {
    const message = String(req.body?.message || '').trim().slice(0, 500);
    if (!message) return res.status(400).json({ error: 'Digite o que você está procurando.' });
    if (!supabaseAnon) return res.status(503).json({ error: 'Catálogo temporariamente indisponível.' });

    const { data: shops, error: shopsError } = await supabaseAnon
      .from('shops')
      .select('id,business_name,category,is_open')
      .eq('is_open', true)
      .order('business_name')
      .limit(100);
    if (shopsError) return res.status(503).json({ error: 'Não foi possível consultar as lojas agora.' });
    const shopRows = shops || [];
    if (!shopRows.length) return res.json(buildConsumerReply(message, []));
    const ids = shopRows.map(shop => shop.id);

    const { data: products, error: productsError } = await supabaseAnon
      .from('products')
      .select('id,shop_id,name,description,price,is_available')
      .in('shop_id', ids)
      .eq('is_available', true)
      .order('name')
      .limit(1000);
    if (productsError) return res.status(503).json({ error: 'Não foi possível consultar os produtos agora.' });

    const shopById = new Map(shopRows.map(shop => [Number(shop.id), shop]));
    const catalog = (products || []).map(product => {
      const shop = shopById.get(Number(product.shop_id));
      return {
        id: product.id,
        shop_id: product.shop_id,
        name: product.name,
        description: product.description || '',
        price: product.price,
        shop: shop?.business_name || 'Loja',
        category: shop?.category || ''
      };
    });
    return res.json(buildConsumerReply(message, catalog));
  });
}
