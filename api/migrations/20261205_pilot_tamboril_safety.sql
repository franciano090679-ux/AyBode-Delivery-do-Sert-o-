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


-- Public catalog checkout may read the single delivery-fee value; writes remain owner-only.
CREATE OR REPLACE FUNCTION app_private.read_delivery_fee_internal()
RETURNS numeric
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    (SELECT numeric_value FROM public.platform_settings WHERE setting_key = 'delivery_fee'),
    0.00
  );
$function$;
REVOKE ALL ON FUNCTION app_private.read_delivery_fee_internal() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.read_delivery_fee_internal() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_delivery_fee()
RETURNS numeric
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT app_private.read_delivery_fee_internal();
$function$;
REVOKE ALL ON FUNCTION public.get_delivery_fee() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_delivery_fee() TO anon, authenticated;

-- Keep privileged business logic in the non-exposed app_private schema.
CREATE OR REPLACE FUNCTION app_private.admin_list_couriers_internal()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL
     OR (SELECT app_private.current_user_role()) IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Somente o administrador pode consultar entregadores' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'courier_id', c.id,
      'user_id', u.id,
      'full_name', u.full_name,
      'email', u.email,
      'phone', u.phone,
      'vehicle_type', c.vehicle_type,
      'availability', c.availability
    ) ORDER BY u.full_name)
    FROM public.couriers c
    JOIN public.users u ON u.id = c.user_id
    WHERE u.role = 'entregador' AND u.status = 'approved'
  ), '[]'::jsonb);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.admin_list_couriers_internal() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.admin_list_couriers_internal() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_couriers()
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT app_private.admin_list_couriers_internal();
$function$;
REVOKE ALL ON FUNCTION public.admin_list_couriers() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_couriers() TO authenticated;

CREATE OR REPLACE FUNCTION app_private.admin_assign_delivery_internal(
  p_order_id bigint,
  p_courier_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin_id bigint;
  v_order record;
  v_courier record;
BEGIN
  IF (SELECT auth.uid()) IS NULL
     OR (SELECT app_private.current_user_role()) IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Somente o administrador pode escolher o entregador' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_admin_id
  FROM public.users
  WHERE auth_user_id = (SELECT auth.uid())
    AND role = 'admin' AND status = 'approved';

  SELECT id, status, courier_id INTO v_order
  FROM public.orders WHERE id = p_order_id FOR UPDATE;

  IF v_order.id IS NULL THEN
    RAISE EXCEPTION 'Pedido não encontrado' USING ERRCODE = 'P0002';
  END IF;
  IF v_order.status <> 'ready_for_pickup' OR v_order.courier_id IS NOT NULL THEN
    RAISE EXCEPTION 'Este pedido não está aguardando entregador' USING ERRCODE = '42501';
  END IF;

  SELECT c.id, c.user_id, u.full_name, c.availability INTO v_courier
  FROM public.couriers c
  JOIN public.users u ON u.id = c.user_id
  WHERE c.id = p_courier_id AND u.role = 'entregador' AND u.status = 'approved'
  FOR UPDATE OF c;

  IF v_courier.id IS NULL THEN
    RAISE EXCEPTION 'Entregador não encontrado ou não aprovado' USING ERRCODE = '42501';
  END IF;
  IF v_courier.availability IS DISTINCT FROM 'available' THEN
    RAISE EXCEPTION 'O entregador precisa estar disponível para receber uma entrega.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.orders
     SET courier_id = v_courier.id, status = 'out_for_delivery', updated_at = now()
   WHERE id = p_order_id;
  UPDATE public.couriers SET availability = 'busy' WHERE id = v_courier.id;

  INSERT INTO public.order_events(order_id, actor_user_id, old_status, new_status, note)
  VALUES (p_order_id, v_admin_id, 'ready_for_pickup', 'out_for_delivery', 'Entregador escolhido pelo administrador');
  INSERT INTO public.audit_log(actor_user_id, action, entity, entity_id)
  VALUES (v_admin_id, 'delivery_assigned', 'order', p_order_id);

  RETURN jsonb_build_object('order_id', p_order_id, 'courier_id', v_courier.id,
                            'courier_name', v_courier.full_name, 'status', 'out_for_delivery');
END;
$function$;
REVOKE ALL ON FUNCTION app_private.admin_assign_delivery_internal(bigint, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.admin_assign_delivery_internal(bigint, bigint) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_assign_delivery(p_order_id bigint, p_courier_id bigint)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT app_private.admin_assign_delivery_internal(p_order_id, p_courier_id);
$function$;
REVOKE ALL ON FUNCTION public.admin_assign_delivery(bigint, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_assign_delivery(bigint, bigint) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_create_city_cell(p_user_id bigint, p_city text, p_state text DEFAULT 'PI')
RETURNS bigint
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT app_private.admin_create_city_cell(p_user_id, p_city, p_state);
$function$;
REVOKE ALL ON FUNCTION public.admin_create_city_cell(bigint, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_city_cell(bigint, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION app_private.set_order_payment_status_internal(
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
  VALUES (v_user.id, 'payment_status:' || p_payment_status, 'order', p_order_id,
          jsonb_build_object('previous_status', v_previous_status, 'new_status', p_payment_status));
  RETURN v_order;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.set_order_payment_status_internal(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.set_order_payment_status_internal(bigint, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_order_payment_status(p_order_id bigint, p_payment_status text)
RETURNS public.orders
LANGUAGE sql
SECURITY INVOKER
SET search_path TO ''
AS $function$
  SELECT app_private.set_order_payment_status_internal(p_order_id, p_payment_status);
$function$;
REVOKE ALL ON FUNCTION public.set_order_payment_status(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_order_payment_status(bigint, text) TO authenticated;


-- Return the fee and total actually written by the BEFORE INSERT trigger to the checkout response.
CREATE OR REPLACE FUNCTION app_private.create_order_internal(
  p_shop_id bigint,
  p_items jsonb,
  p_delivery_address text,
  p_customer_note text DEFAULT NULL,
  p_payment_method text DEFAULT 'cash'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user_id bigint;
  v_customer_id bigint;
  v_role text;
  v_status text;
  v_shop_ok boolean;
  v_item jsonb;
  v_product_id bigint;
  v_quantity integer;
  v_product record;
  v_subtotal numeric(12,2) := 0;
  v_delivery_fee numeric(12,2) := 0;
  v_total numeric(12,2) := 0;
  v_order_id bigint;
  v_lines jsonb := '[]'::jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária' USING ERRCODE = '28000';
  END IF;

  SELECT u.id, u.role, u.status
    INTO v_user_id, v_role, v_status
  FROM public.users AS u
  WHERE u.auth_user_id = (SELECT auth.uid());

  IF v_user_id IS NULL OR v_role <> 'cliente' OR v_status <> 'approved' THEN
    RAISE EXCEPTION 'Somente clientes ativos podem fazer pedidos' USING ERRCODE = '42501';
  END IF;
  IF NULLIF(btrim(p_delivery_address), '') IS NULL THEN
    RAISE EXCEPTION 'Endereço de entrega obrigatório' USING ERRCODE = '22023';
  END IF;
  IF p_payment_method NOT IN ('cash', 'pix', 'card_on_delivery') THEN
    RAISE EXCEPTION 'Forma de pagamento inválida' USING ERRCODE = '22023';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Informe pelo menos um produto' USING ERRCODE = '22023';
  END IF;

  SELECT c.id INTO v_customer_id
  FROM public.customers AS c
  WHERE c.user_id = v_user_id;
  IF v_customer_id IS NULL THEN
    RAISE EXCEPTION 'Perfil de cliente não encontrado' USING ERRCODE = 'P0002';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.shops AS s
    JOIN public.users AS owner ON owner.id = s.user_id
    WHERE s.id = p_shop_id
      AND s.is_open = true
      AND owner.role = 'lojista'
      AND owner.status = 'approved'
  ) INTO v_shop_ok;
  IF NOT v_shop_ok THEN
    RAISE EXCEPTION 'Loja indisponível ou fechada' USING ERRCODE = 'P0002';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) AS items(value)
  LOOP
    BEGIN
      v_product_id := (v_item ->> 'productId')::bigint;
      v_quantity := (v_item ->> 'quantity')::integer;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'Produto ou quantidade inválida' USING ERRCODE = '22023';
    END;

    IF v_quantity IS NULL OR v_quantity < 1 OR v_quantity > 50 THEN
      RAISE EXCEPTION 'Quantidade deve estar entre 1 e 50' USING ERRCODE = '22023';
    END IF;

    SELECT p.id, p.name, p.price, p.stock_quantity
      INTO v_product
    FROM public.products AS p
    WHERE p.id = v_product_id
      AND p.shop_id = p_shop_id
      AND p.is_available = true
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produto não encontrado ou indisponível' USING ERRCODE = 'P0002';
    END IF;

    IF v_product.stock_quantity IS NOT NULL AND v_product.stock_quantity < v_quantity THEN
      RAISE EXCEPTION 'Estoque insuficiente para %', v_product.name USING ERRCODE = '22023';
    END IF;

    v_subtotal := v_subtotal + (v_product.price * v_quantity);
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'product_id', v_product.id,
      'product_name', v_product.name,
      'unit_price', v_product.price,
      'quantity', v_quantity,
      'line_total', round(v_product.price * v_quantity, 2)
    ));

    IF v_product.stock_quantity IS NOT NULL THEN
      UPDATE public.products
         SET stock_quantity = stock_quantity - v_quantity,
             updated_at = now()
       WHERE id = v_product.id;
    END IF;
  END LOOP;

  INSERT INTO public.orders (
    customer_id, shop_id, status, subtotal, delivery_fee, total,
    delivery_address, customer_note, payment_method
  )
  VALUES (
    v_customer_id, p_shop_id, 'pending', round(v_subtotal,2),
    0.00, round(v_subtotal,2),
    btrim(p_delivery_address),
    NULLIF(btrim(COALESCE(p_customer_note,'')), ''),
    p_payment_method
  )
  RETURNING id INTO v_order_id;

  SELECT o.delivery_fee, o.total
    INTO v_delivery_fee, v_total
  FROM public.orders AS o
  WHERE o.id = v_order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_lines) AS lines(value)
  LOOP
    INSERT INTO public.order_items (
      order_id, product_id, product_name, unit_price, quantity, line_total
    )
    VALUES (
      v_order_id,
      (v_item ->> 'product_id')::bigint,
      v_item ->> 'product_name',
      (v_item ->> 'unit_price')::numeric,
      (v_item ->> 'quantity')::integer,
      (v_item ->> 'line_total')::numeric
    );
  END LOOP;

  INSERT INTO public.order_events(order_id, actor_user_id, new_status, note)
  VALUES (v_order_id, v_user_id, 'pending', 'Pedido criado pelo cliente');

  RETURN jsonb_build_object(
    'order_id', v_order_id,
    'status', 'pending',
    'subtotal', round(v_subtotal,2),
    'delivery_fee', v_delivery_fee,
    'total', v_total,
    'payment_method', p_payment_method
  );
END;
$function$;


-- A municipal cell can only be assigned to an account whose email has been verified.
CREATE OR REPLACE FUNCTION app_private.admin_create_city_cell(
  p_user_id bigint,
  p_city text,
  p_state text DEFAULT 'PI'
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_cell_id bigint;
BEGIN
  IF (SELECT app_private.current_user_role()) IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Somente o administrador central pode criar Células.' USING ERRCODE = '42501';
  END IF;
  IF p_city IS NULL OR length(trim(p_city)) < 2
     OR p_state IS NULL OR length(trim(p_state)) <> 2 THEN
    RAISE EXCEPTION 'Informe cidade e UF válidas.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN auth.users au ON au.id = u.auth_user_id
    WHERE u.id = p_user_id
      AND u.status = 'approved'
      AND u.role IN ('cliente','celula')
      AND au.email_confirmed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A responsável precisa ter conta aprovada e e-mail confirmado antes de receber a Célula.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.users
     SET role = 'celula', updated_at = now()
   WHERE id = p_user_id;
  INSERT INTO public.city_cells(user_id, city, state)
  VALUES (p_user_id, trim(p_city), upper(trim(p_state)))
  RETURNING id INTO v_cell_id;
  RETURN v_cell_id;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.admin_create_city_cell(bigint, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.admin_create_city_cell(bigint, text, text) TO authenticated;
