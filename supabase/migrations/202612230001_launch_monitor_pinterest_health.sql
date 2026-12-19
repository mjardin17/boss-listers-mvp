-- Allow the scheduled launch-health monitor to record tenant Pinterest status.
-- Run after 202612200001_self_healing.sql, which creates this table/check.
ALTER TABLE public.store_connection_health
  DROP CONSTRAINT IF EXISTS store_connection_health_platform_check;
ALTER TABLE public.store_connection_health
  ADD CONSTRAINT store_connection_health_platform_check
  CHECK (platform IN ('ebay','etsy','amazon','tiktok','facebook','instagram','bonanza','pinterest'));
