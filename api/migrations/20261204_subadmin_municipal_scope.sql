-- Escopo municipal do subadministrador AyBode
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','subadmin','lojista','entregador','cliente'));
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_user_id UUID UNIQUE;
CREATE TABLE IF NOT EXISTS public.municipalities (
 id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, state CHAR(2) NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(name,state)
);
CREATE TABLE IF NOT EXISTS public.user_municipalities (
 user_id BIGINT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
 municipality_id BIGINT NOT NULL REFERENCES public.municipalities(id) ON DELETE RESTRICT,
 permissions JSONB NOT NULL DEFAULT '["registrations","stores","couriers","orders","reports"]'::jsonb,
 assigned_by BIGINT REFERENCES public.users(id),
 active BOOLEAN NOT NULL DEFAULT TRUE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_municipalities_municipality ON public.user_municipalities(municipality_id,active);
ALTER TABLE public.municipalities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_municipalities ENABLE ROW LEVEL SECURITY;
