-- Scheduled live checks and expiring-token rotation for social posting accounts.
-- Values in logs are limited to platform/outcome/reason; tokens are never logged.

ALTER TABLE public.store_connection_health
  DROP CONSTRAINT IF EXISTS store_connection_health_platform_check;
ALTER TABLE public.store_connection_health
  ADD CONSTRAINT store_connection_health_platform_check CHECK (platform IN (
    'ebay','etsy','amazon','tiktok','facebook','instagram','bonanza','pinterest','whatnot',
    'twitter','youtube','threads','linkedin',
    'social-tiktok','social-twitter','social-youtube','social-threads',
    'social-linkedin','social-pinterest','social-instagram','social-facebook'
  ));

CREATE TABLE IF NOT EXISTS public.token_refresh_log (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('tiktok','twitter','youtube','threads','linkedin','pinterest','instagram','facebook')),
  outcome text NOT NULL CHECK (outcome IN ('not_due','refreshed','failed','needs_reconnect')),
  reason_code text,
  refresh_token_rotated boolean NOT NULL DEFAULT false,
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS token_refresh_log_user_platform_checked_idx
  ON public.token_refresh_log(user_id, platform, checked_at DESC);
ALTER TABLE public.token_refresh_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.token_refresh_log FROM anon, authenticated;
GRANT SELECT, INSERT ON public.token_refresh_log TO service_role;

-- Run once an hour; refresh is performed only within the three-day expiry window.
-- Store these in Supabase Vault before applying (values are not in this file):
--   connection_health_url          = https://<app>/api/cron/social-connections
--   connection_health_cron_secret  = same value as SOCIAL_CONNECTION_CRON_SECRET
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'connection_health_url')
     AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'connection_health_cron_secret') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'social-connection-health-hourly') THEN
      PERFORM cron.unschedule('social-connection-health-hourly');
    END IF;
    PERFORM cron.schedule('social-connection-health-hourly', '0 * * * *', $cron$
      SELECT net.http_post(
        url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'connection_health_url'),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'connection_health_cron_secret')
        ),
        body := '{}'::jsonb
      );
    $cron$);
  ELSE
    RAISE NOTICE 'Social connection monitor not scheduled: add the documented Vault values and re-run this migration.';
  END IF;
END $$;
