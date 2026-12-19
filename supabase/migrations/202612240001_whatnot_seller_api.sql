-- Whatnot personal-access-token integration, draft mapping, show prep, and
-- idempotent order-to-inventory application. Apply only after deploying the
-- application code that introduces these tables and RPC callers.

ALTER TABLE public.store_connection_health
  DROP CONSTRAINT IF EXISTS store_connection_health_platform_check;
ALTER TABLE public.store_connection_health
  ADD CONSTRAINT store_connection_health_platform_check
  CHECK (platform IN ('ebay','etsy','amazon','tiktok','facebook','instagram','bonanza','pinterest','whatnot'));

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS shopify_variant_id text;

CREATE TABLE IF NOT EXISTS public.whatnot_product_links (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sku text NOT NULL,
  whatnot_product_id text NOT NULL,
  whatnot_variant_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sku),
  UNIQUE (tenant_id, whatnot_product_id, whatnot_variant_id)
);
ALTER TABLE public.whatnot_product_links ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatnot_product_links TO service_role;

CREATE TABLE IF NOT EXISTS public.whatnot_order_sync_state (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  baseline_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.whatnot_order_sync_state ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatnot_order_sync_state TO service_role;

CREATE OR REPLACE FUNCTION public.advance_whatnot_order_sync_state(
  p_tenant_id uuid,
  p_seen_at timestamptz
) RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_last_seen timestamptz;
BEGIN
  INSERT INTO public.whatnot_order_sync_state AS state(tenant_id, baseline_at, last_seen_at)
  VALUES (p_tenant_id, p_seen_at, p_seen_at)
  ON CONFLICT (tenant_id) DO UPDATE
    SET last_seen_at = GREATEST(state.last_seen_at, EXCLUDED.last_seen_at),
        updated_at = now()
  RETURNING last_seen_at INTO v_last_seen;
  RETURN v_last_seen;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.advance_whatnot_order_sync_state(uuid,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_whatnot_order_sync_state(uuid,timestamptz) TO service_role;

CREATE TABLE IF NOT EXISTS public.whatnot_show_prep_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  show_id text,
  show_title text NOT NULL DEFAULT '',
  show_date date NOT NULL,
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','reconciled')),
  run_order jsonb NOT NULL DEFAULT '[]'::jsonb,
  prepared_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  reconciled_at timestamptz,
  UNIQUE (tenant_id, show_date, show_id)
);
CREATE INDEX IF NOT EXISTS whatnot_show_prep_due_idx ON public.whatnot_show_prep_runs(tenant_id, state, show_date);
ALTER TABLE public.whatnot_show_prep_runs ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatnot_show_prep_runs TO service_role;

CREATE OR REPLACE FUNCTION public.apply_whatnot_order_inventory(
  p_tenant_id uuid,
  p_order jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id uuid;
  v_item jsonb;
  v_sku text;
  v_quantity integer;
  v_items_recorded integer := 0;
  v_products_updated integer := 0;
  v_total numeric;
  v_currency text;
  v_status text;
  v_external_id text;
BEGIN
  IF p_tenant_id IS NULL OR COALESCE(p_order->>'id','') = '' THEN
    RAISE EXCEPTION 'Whatnot order tenant and ID are required';
  END IF;
  v_status := lower(COALESCE(p_order->>'status','unknown'));
  IF v_status NOT IN ('paid','pending_fulfillment','completed','fulfilled','shipped','delivered','succeeded') OR p_order->>'cancelledAt' IS NOT NULL THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'not_a_paid_sale');
  END IF;
  v_total := COALESCE(NULLIF(p_order->>'total','')::numeric, 0);
  v_currency := COALESCE(NULLIF(p_order->>'currency',''), 'USD');
  INSERT INTO public.orders(tenant_id, marketplace_order_id, marketplace, order_status, total_price, currency, raw_data)
  VALUES (p_tenant_id, p_order->>'id', 'whatnot', v_status, v_total, v_currency, p_order - 'items')
  ON CONFLICT (tenant_id, marketplace, marketplace_order_id) DO NOTHING
  RETURNING id INTO v_order_id;
  IF v_order_id IS NULL THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'duplicate_order');
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(p_order->'items','[]'::jsonb)) LOOP
    v_sku := NULLIF(btrim(COALESCE(v_item->>'sku','')), '');
    v_quantity := GREATEST(1, COALESCE(NULLIF(v_item->>'quantity','')::integer, 1));
    v_external_id := COALESCE(NULLIF(v_item->>'variantId',''), NULLIF(v_item->>'productId',''));
    INSERT INTO public.order_items(order_id, tenant_id, sku, title, description, unit_price, quantity, subtotal, marketplace_item_id)
    VALUES (
      v_order_id,
      p_tenant_id,
      v_sku,
      COALESCE(NULLIF(v_item->>'title',''), 'Whatnot item'),
      NULLIF(v_item->>'description',''),
      COALESCE(NULLIF(v_item->>'unitPrice','')::numeric, 0),
      v_quantity,
      COALESCE(NULLIF(v_item->>'unitPrice','')::numeric, 0) * v_quantity,
      COALESCE(NULLIF(v_item->>'id',''), v_external_id)
    );
    v_items_recorded := v_items_recorded + 1;
    IF v_sku IS NOT NULL THEN
      UPDATE public.products
         SET quantity = GREATEST(0, COALESCE(quantity,0) - v_quantity),
             updated_at = now()
       WHERE tenant_id = p_tenant_id AND sku = v_sku;
      v_products_updated := v_products_updated + CASE WHEN FOUND THEN 1 ELSE 0 END;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('applied', true, 'orderId', v_order_id, 'itemsRecorded', v_items_recorded, 'productsUpdated', v_products_updated);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.apply_whatnot_order_inventory(uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_whatnot_order_inventory(uuid,jsonb) TO service_role;
