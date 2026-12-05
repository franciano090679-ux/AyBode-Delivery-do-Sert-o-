-- AyBode pilot hardening: central delivery fee, cancellation stock restoration and security telemetry.
-- Apply only after reviewing this migration and testing it in a Supabase development branch.

CREATE TABLE IF NOT EXISTS public.platform_settings (
  setting_key text PRIMARY KEY,
  numeric_value numeric(12,2) NOT NULL CHECK (numeric_value >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by bigint REFERENCES public.users(id)
);
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_settings FROM PUBLIC, anon, authenticated;
INSERT INTO public.platform_settings(setting_key, numeric_value)
VALUES ('delivery_fee', 0.00)
ON CONFLICT (setting_key) DO NOTHING;

CREATE OR REPLACE FUNCTION app_private.admin_get_delivery_fee_internal()
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL
     OR (SELECT app_private.current_user_role()) IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Somente o Administrador Central pode consultar a taxa.' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((SELECT numeric_value FROM public.platform_settings WHERE setting_key = 'delivery_fee'), 0.00);
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.admin_set_delivery_fee_internal(p_fee numeric)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user_id bigint;
BEGIN
  IF (SELECT auth.uid()) IS NULL
     OR (SELECT app_private.current_user_role()) IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Somente o Administrador Central pode alterar a taxa.' USING ERRCODE = '42501';
  END IF;
  IF p_fee IS NULL OR p_fee < 0 OR p_fee > 500 THEN
    RAISE EXCEPTION 'A taxa deve estar entre R$ 0,00 e R$ 500,00.' USING ERRCODE = '22023';
  END IF;
  SELECT id INTO v_user_id
  FROM public.users
  WHERE auth_user_id = (SELECT auth.uid())
    AND role = 'admin' AND status = 'approved';
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Administrador ativo não encontrado.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.platform_settings(setting_key, numeric_value, updated_at, updated_by)
  VALUES ('delivery_fee', round(p_fee, 2), now(), v_user_id)
  ON CONFLICT (setting_key) DO UPDATE
    SET numeric_value = EXCLUDED.numeric_value,
        updated_at = now(),
        updated_by = v_user_id;
  INSERT INTO public.audit_log(actor_user_id, action, entity, details)
  VALUES (v_user_id, 'delivery_fee_updated', 'platform_settings',
          jsonb_build_object('delivery_fee', round(p_fee, 2)));
  RETURN round(p_fee, 2);
END;
$function$;

REVOKE ALL ON FUNCTION app_private.admin_get_delivery_fee_internal() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION app_private.admin_set_delivery_fee_internal(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.admin_get_delivery_fee_internal() TO authenticated;
GRANT EXECUTE ON FUNCTION app_private.admin_set_delivery_fee_internal(numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_get_delivery_fee()
RETURNS numeric
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT app_private.admin_get_delivery_fee_internal();
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_delivery_fee(p_fee numeric)
RETURNS numeric
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT app_private.admin_set_delivery_fee_internal(p_fee);
$function$;

REVOKE ALL ON FUNCTION public.admin_get_delivery_fee() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_set_delivery_fee(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_delivery_fee() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_delivery_fee(numeric) TO authenticated;

CREATE OR REPLACE FUNCTION app_private.apply_central_delivery_fee()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  NEW.delivery_fee := COALESCE(
    (SELECT numeric_value FROM public.platform_settings WHERE setting_key = 'delivery_fee'),
    0.00
  );
  NEW.total := round(NEW.subtotal + NEW.delivery_fee, 2);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS orders_apply_central_delivery_fee ON public.orders;
CREATE TRIGGER orders_apply_central_delivery_fee
BEFORE INSERT ON public.orders
FOR EACH ROW EXECUTE FUNCTION app_private.apply_central_delivery_fee();

CREATE TABLE IF NOT EXISTS public.security_events (
  id bigserial PRIMARY KEY,
  event_type text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  source_ip inet,
  route text NOT NULL,
  method text NOT NULL,
  user_agent text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_security_events_created_at ON public.security_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_events_source_ip_created ON public.security_events(source_ip, created_at DESC);
ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.security_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.security_events_id_seq TO service_role;

-- Cancellation restores tracked inventory exactly once and disallows cancellation after dispatch.
CREATE OR REPLACE FUNCTION app_private.set_order_status_internal(
  p_order_id bigint,
  p_status text,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user_id bigint;
  v_role text;
  v_user_status text;
  v_order record;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária' USING ERRCODE = '28000';
  END IF;

  SELECT u.id, u.role, u.status
    INTO v_user_id, v_role, v_user_status
  FROM public.users AS u
  WHERE u.auth_user_id = (SELECT auth.uid());

  IF v_user_id IS NULL OR v_user_status <> 'approved' THEN
    RAISE EXCEPTION 'Conta não ativa' USING ERRCODE = '42501';
  END IF;

  SELECT o.id, o.status, o.shop_id, o.courier_id,
         s.user_id AS shop_owner_id, c.user_id AS courier_owner_id
    INTO v_order
  FROM public.orders AS o
  JOIN public.shops AS s ON s.id = o.shop_id
  LEFT JOIN public.couriers AS c ON c.id = o.courier_id
  WHERE o.id = p_order_id
  FOR UPDATE OF o;

  IF v_order.id IS NULL THEN
    RAISE EXCEPTION 'Pedido não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF p_status NOT IN ('confirmed','preparing','ready_for_pickup','out_for_delivery','delivered','cancelled') THEN
    RAISE EXCEPTION 'Status inválido' USING ERRCODE = '22023';
  END IF;

  IF p_status = 'cancelled' AND v_order.status NOT IN ('pending','confirmed','preparing','ready_for_pickup') THEN
    RAISE EXCEPTION 'O pedido não pode mais ser cancelado nesta etapa.' USING ERRCODE = '42501';
  END IF;

  IF v_role = 'admin' THEN
    NULL;
  ELSIF v_role = 'lojista' AND v_order.shop_owner_id = v_user_id THEN
    IF NOT (
      (v_order.status = 'pending' AND p_status IN ('confirmed','cancelled'))
      OR (v_order.status = 'confirmed' AND p_status IN ('preparing','cancelled'))
      OR (v_order.status = 'preparing' AND p_status IN ('ready_for_pickup','cancelled'))
    ) THEN
      RAISE EXCEPTION 'Transição não permitida para a loja' USING ERRCODE = '42501';
    END IF;
  ELSIF v_role = 'entregador' AND v_order.courier_owner_id = v_user_id THEN
    IF NOT (v_order.status = 'out_for_delivery' AND p_status = 'delivered') THEN
      RAISE EXCEPTION 'Transição não permitida para o entregador' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Você não participa deste pedido' USING ERRCODE = '42501';
  END IF;

  UPDATE public.orders
     SET status = p_status, updated_at = now()
   WHERE id = p_order_id;

  IF p_status = 'cancelled' AND v_order.status <> 'cancelled' THEN
    UPDATE public.products AS p
       SET stock_quantity = p.stock_quantity + item_totals.quantity,
           updated_at = now()
      FROM (
        SELECT oi.product_id, sum(oi.quantity)::integer AS quantity
        FROM public.order_items AS oi
        WHERE oi.order_id = p_order_id
          AND oi.product_id IS NOT NULL
        GROUP BY oi.product_id
      ) AS item_totals
     WHERE p.id = item_totals.product_id
       AND p.stock_quantity IS NOT NULL;
  END IF;

  INSERT INTO public.order_events(order_id, actor_user_id, old_status, new_status, note)
  VALUES (p_order_id, v_user_id, v_order.status, p_status, NULLIF(btrim(COALESCE(p_note,'')), ''));

  INSERT INTO public.audit_log(actor_user_id, action, entity, entity_id)
  VALUES (v_user_id, 'order_status:' || p_status, 'order', p_order_id);

  IF v_role = 'entregador' AND p_status = 'delivered' THEN
    UPDATE public.couriers SET availability = 'available'
    WHERE user_id = v_user_id;
  END IF;

  RETURN jsonb_build_object('order_id', p_order_id, 'old_status', v_order.status, 'status', p_status);
END;
$function$;

-- Only the central administrator can manually change payment status until a verified gateway webhook exists.
CREATE OR REPLACE FUNCTION public.set_order_payment_status(
  p_order_id bigint,
  p_payment_status text
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user public.users%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_previous_status text;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.' USING ERRCODE = '28000';
  END IF;
  IF p_payment_status NOT IN ('paid', 'pending') THEN
    RAISE EXCEPTION 'Situação de recebimento inválida.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_user
  FROM public.users
  WHERE auth_user_id = (SELECT auth.uid())
    AND status = 'approved'
    AND role = 'admin'
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Somente o Administrador Central pode confirmar pagamentos manualmente.' USING ERRCODE = '42501';
  END IF;

  SELECT o.* INTO v_order
  FROM public.orders o
  WHERE o.id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.' USING ERRCODE = 'P0002';
  END IF;

  v_previous_status := v_order.payment_status;
  UPDATE public.orders
     SET payment_status = p_payment_status, updated_at = now()
   WHERE id = p_order_id
   RETURNING * INTO v_order;

  INSERT INTO public.audit_log(actor_user_id, action, entity, entity_id, details)
  VALUES (
    v_user.id, 'payment_status:' || p_payment_status, 'order', p_order_id,
    jsonb_build_object('previous_status', v_previous_status, 'new_status', p_payment_status)
  );
  RETURN v_order;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_order_payment_status(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_order_payment_status(bigint, text) TO authenticated;
