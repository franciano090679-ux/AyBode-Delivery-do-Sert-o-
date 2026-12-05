-- AyBode Robô Vendedor: estrutura isolada e aditiva.
-- Não altera pedidos, pagamentos existentes ou contas atuais.
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check
  CHECK (role IN ('admin','lojista','entregador','cliente','celula','vendedor'));

CREATE TABLE IF NOT EXISTS public.salespeople (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  cell_id BIGINT NOT NULL REFERENCES public.city_cells(id) ON DELETE RESTRICT,
  collaborator_id BIGINT REFERENCES public.city_collaborators(id) ON DELETE SET NULL,
  referral_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','blocked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.sales_robot_leads (
  id BIGSERIAL PRIMARY KEY,
  seller_id BIGINT REFERENCES public.salespeople(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('platform','whatsapp')),
  full_name TEXT,
  phone_e164 TEXT,
  email TEXT,
  consent_to_contact BOOLEAN NOT NULL DEFAULT FALSE,
  stage TEXT NOT NULL DEFAULT 'new' CHECK (stage IN ('new','qualified','signup_started','converted','lost')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sales_robot_leads_seller_created
  ON public.sales_robot_leads(seller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_robot_leads_phone
  ON public.sales_robot_leads(phone_e164);

CREATE TABLE IF NOT EXISTS public.sales_commissions (
  id BIGSERIAL PRIMARY KEY,
  seller_id BIGINT NOT NULL REFERENCES public.salespeople(id) ON DELETE RESTRICT,
  collaborator_id BIGINT REFERENCES public.city_collaborators(id) ON DELETE SET NULL,
  lead_id BIGINT REFERENCES public.sales_robot_leads(id) ON DELETE SET NULL,
  external_payment_id TEXT NOT NULL UNIQUE,
  currency TEXT NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  net_received NUMERIC(12,2) NOT NULL CHECK (net_received >= 0),
  seller_amount NUMERIC(12,2) NOT NULL CHECK (seller_amount >= 0),
  collaborator_amount NUMERIC(12,2) NOT NULL CHECK (collaborator_amount >= 0),
  aybode_amount NUMERIC(12,2) NOT NULL CHECK (aybode_amount >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','paid','reversed')),
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (seller_amount + collaborator_amount + aybode_amount = net_received)
);
CREATE INDEX IF NOT EXISTS idx_sales_commissions_seller_created
  ON public.sales_commissions(seller_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.sales_robot_conversations (
  id BIGSERIAL PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('platform','whatsapp')),
  public_token UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  external_contact_id TEXT,
  phone_e164 TEXT,
  seller_id BIGINT REFERENCES public.salespeople(id) ON DELETE SET NULL,
  lead_id BIGINT REFERENCES public.sales_robot_leads(id) ON DELETE SET NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','waiting_human','closed')),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sales_robot_conversations_contact
  ON public.sales_robot_conversations(channel, external_contact_id);
CREATE INDEX IF NOT EXISTS idx_sales_robot_conversations_public_token
  ON public.sales_robot_conversations(public_token);
CREATE TABLE IF NOT EXISTS public.sales_robot_messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES public.sales_robot_conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  provider_message_id TEXT UNIQUE,
  body TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'received'
    CHECK (delivery_status IN ('received','queued','sent','delivered','read','failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sales_robot_messages_conversation
  ON public.sales_robot_messages(conversation_id, created_at);

ALTER TABLE public.salespeople ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_robot_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_commissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_robot_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_robot_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS salespeople_read_self_or_admin ON public.salespeople;
CREATE POLICY salespeople_read_self_or_admin ON public.salespeople
  FOR SELECT TO authenticated
  USING (
    user_id IN (SELECT u.id FROM public.users u WHERE u.auth_user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.users me WHERE me.auth_user_id = auth.uid() AND me.role = 'admin' AND me.status = 'approved')
  );

DROP POLICY IF EXISTS leads_read_owner_or_admin ON public.sales_robot_leads;
CREATE POLICY leads_read_owner_or_admin ON public.sales_robot_leads
  FOR SELECT TO authenticated
  USING (
    seller_id IN (SELECT s.id FROM public.salespeople s JOIN public.users u ON u.id=s.user_id WHERE u.auth_user_id=auth.uid())
    OR collaborator_id IN (SELECT c.id FROM public.city_collaborators c JOIN public.city_cells cc ON cc.id=c.cell_id JOIN public.users u ON u.id=cc.user_id WHERE u.auth_user_id=auth.uid() AND c.status='active')
    OR EXISTS (SELECT 1 FROM public.users me WHERE me.auth_user_id=auth.uid() AND me.role='admin' AND me.status='approved')
  );

DROP POLICY IF EXISTS commissions_read_owner_or_admin ON public.sales_commissions;
CREATE POLICY commissions_read_owner_or_admin ON public.sales_commissions
  FOR SELECT TO authenticated
  USING (
    seller_id IN (SELECT s.id FROM public.salespeople s JOIN public.users u ON u.id=s.user_id WHERE u.auth_user_id=auth.uid())
    OR collaborator_id IN (SELECT c.id FROM public.city_collaborators c JOIN public.city_cells cc ON cc.id=c.cell_id JOIN public.users u ON u.id=cc.user_id WHERE u.auth_user_id=auth.uid() AND c.status='active')
    OR EXISTS (SELECT 1 FROM public.users me WHERE me.auth_user_id=auth.uid() AND me.role='admin' AND me.status='approved')
  );

-- Conversas e mensagens são acessadas somente pelo servidor com service_role.
REVOKE ALL ON public.sales_robot_conversations FROM anon, authenticated;
REVOKE ALL ON public.sales_robot_messages FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.salespeople, public.sales_robot_leads, public.sales_commissions FROM anon, authenticated;
