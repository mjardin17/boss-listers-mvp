-- Key Keeper Step 2: scheduled social checks keep a real history on the
-- EXISTING connection-health rows (public.store_connection_health) — the last
-- time each posting account actually worked, the plain-words reason Joshua sees,
-- and the one-tap fix link. No new table, no token is ever stored.
--
-- Safe to apply before or after deploying the code: until this migration is
-- applied the checks still run and the status still saves, just without the
-- three extra details (lib/channels/connectionHealthStore.js falls back).
--
-- Also allows 'social-bluesky' in the platform list so a Bluesky posting account
-- is picked up automatically the day Bluesky support is added.

ALTER TABLE public.store_connection_health
  ADD COLUMN IF NOT EXISTS last_ok_at timestamptz;

ALTER TABLE public.store_connection_health
  ADD COLUMN IF NOT EXISTS reason_text text;

ALTER TABLE public.store_connection_health
  ADD COLUMN IF NOT EXISTS fix_url text;

ALTER TABLE public.store_connection_health
  DROP CONSTRAINT IF EXISTS store_connection_health_platform_check;
ALTER TABLE public.store_connection_health
  ADD CONSTRAINT store_connection_health_platform_check CHECK (platform IN (
    'ebay','etsy','amazon','tiktok','facebook','instagram','bonanza','pinterest','whatnot',
    'twitter','youtube','threads','linkedin','bluesky',
    'social-tiktok','social-twitter','social-youtube','social-threads',
    'social-linkedin','social-pinterest','social-instagram','social-facebook','social-bluesky'
  ));

COMMENT ON COLUMN public.store_connection_health.last_ok_at IS
  'Last time this account passed a real read-only check (Key Keeper).';
COMMENT ON COLUMN public.store_connection_health.reason_text IS
  'Plain-words reason shown to the owner (never a token or upstream error body).';
COMMENT ON COLUMN public.store_connection_health.fix_url IS
  'One-tap fix link shown next to the reason.';
