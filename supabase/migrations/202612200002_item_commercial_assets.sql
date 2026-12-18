-- Durable per-item generated commercial metadata for the owner-approved follower.
-- The MP4 itself lives in the configured public Supabase Storage bucket; this
-- row ties its verified URL and source/license provenance to the inventory item.
CREATE TABLE IF NOT EXISTS public.item_commercial_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sku text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'generating', 'completed', 'failed')),
  video_url text,
  store_url text,
  duration_seconds numeric,
  width integer,
  height integer,
  fps numeric,
  source_photo_count integer,
  music_license text,
  music_provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  verification jsonb NOT NULL DEFAULT '{}'::jsonb,
  narration jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  generated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, product_id)
);

CREATE INDEX IF NOT EXISTS item_commercial_assets_sku_idx
  ON public.item_commercial_assets (tenant_id, sku);
CREATE INDEX IF NOT EXISTS item_commercial_assets_status_idx
  ON public.item_commercial_assets (status, updated_at DESC);

ALTER TABLE public.item_commercial_assets ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.item_commercial_assets TO service_role;
DROP POLICY IF EXISTS item_commercial_assets_service_all ON public.item_commercial_assets;
CREATE POLICY item_commercial_assets_service_all ON public.item_commercial_assets
  FOR ALL USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

CREATE OR REPLACE FUNCTION public.update_item_commercial_assets_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS item_commercial_assets_updated_at ON public.item_commercial_assets;
CREATE TRIGGER item_commercial_assets_updated_at
  BEFORE UPDATE ON public.item_commercial_assets
  FOR EACH ROW EXECUTE FUNCTION public.update_item_commercial_assets_updated_at();
