-- ============================================================
-- Post checker: check results on each recorded post, the commercial
-- video the poster sent, and an hourly scheduled check.
--
-- NOT APPLIED BY THE REPO. Apply it in Supabase, then store two Vault secrets
-- (names only; never put values in the repo):
--   post_check_url          full URL of this app's /api/cron/post-check
--   post_check_cron_secret  same value as env POST_CHECK_CRON_SECRET
-- The scheduled check only READS each store. It never reposts.
-- ============================================================

alter table public.marketplace_listings
  add column if not exists video_url    text,
  add column if not exists post_error   text,
  add column if not exists check_state  text,
  add column if not exists check_detail text,
  add column if not exists video_state  text,
  add column if not exists checked_at   timestamptz;

alter table public.marketplace_listings
  drop constraint if exists marketplace_listings_check_state_check;
alter table public.marketplace_listings
  add constraint marketplace_listings_check_state_check check (
    check_state is null or check_state in ('landed','draft','missing','failed','unverified','not_checkable'));

alter table public.marketplace_listings
  drop constraint if exists marketplace_listings_video_state_check;
alter table public.marketplace_listings
  add constraint marketplace_listings_video_state_check check (
    video_state is null or video_state in ('attached','not_attached','not_verifiable','none_sent'));

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'post-check-tick') then
    perform cron.unschedule('post-check-tick');
  end if;
end $$;

do $$
begin
  if exists (select 1 from vault.decrypted_secrets where name = 'post_check_url')
     and exists (select 1 from vault.decrypted_secrets where name = 'post_check_cron_secret') then
    perform cron.schedule(
      'post-check-tick',
      '0 * * * *',
      $cron$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'post_check_url'),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'post_check_cron_secret')
        ),
        body := '{}'::jsonb
      );
      $cron$
    );
  else
    raise notice 'post-check-tick not scheduled: store Vault secrets post_check_url and post_check_cron_secret first';
  end if;
end $$;
