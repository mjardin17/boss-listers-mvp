-- Stock sync on a schedule, for every connected site that has one (eBay and
-- Shopify today). Replaces the 15-minute Edge Function job from 0002.
-- Additive and idempotent: safe to re-run.
--
-- What it does:
--   1. sync_logs gets the columns the sync engine already writes: the site,
--      what started the run, and the created/updated counts.
--   2. stock_sync_schedule holds the one schedule row. The dashboard reads the
--      interval from here, so it is never a fixed promise in the UI.
--   3. pg_cron calls the app every 5 minutes at POST /api/cron/stock-sync. The
--      app decides which tenants and sites are due, using interval_minutes.
--
-- BEFORE the schedule can run, store two secrets in Supabase Vault (Dashboard
-- -> Project Settings -> Vault). Their values never go in this file:
--   1. name: stock_sync_url          value: the full URL of your app's
--                                     /api/cron/stock-sync route
--   2. name: stock_sync_cron_secret  value: a random string you generate
-- Set the same stock_sync_cron_secret value as STOCK_SYNC_CRON_SECRET in the
-- app's server environment. If the secrets are missing, this migration still
-- applies, but it prints a notice and schedules nothing.

-- ---------------------------------------------------------------------------
-- 1. sync_logs: the columns the sync engine writes
-- ---------------------------------------------------------------------------
alter table public.sync_logs add column if not exists marketplace text;
alter table public.sync_logs add column if not exists trigger_source text not null default 'manual';
alter table public.sync_logs add column if not exists items_created integer not null default 0;
alter table public.sync_logs add column if not exists items_updated integer not null default 0;
alter table public.sync_logs add column if not exists items_skipped integer not null default 0;

create index if not exists sync_logs_tenant_marketplace_idx
  on public.sync_logs (tenant_id, marketplace, started_at desc);

-- ---------------------------------------------------------------------------
-- 2. The schedule: one row, owner-set, read by the server only
-- ---------------------------------------------------------------------------
create table if not exists public.stock_sync_schedule (
  id               boolean primary key default true check (id),
  enabled          boolean not null default true,
  interval_minutes integer not null default 15 check (interval_minutes between 5 and 1440),
  updated_at       timestamptz not null default now()
);

insert into public.stock_sync_schedule (id) values (true)
  on conflict (id) do nothing;

alter table public.stock_sync_schedule enable row level security;
revoke all on public.stock_sync_schedule from anon, authenticated;
grant select, update on public.stock_sync_schedule to service_role;

-- ---------------------------------------------------------------------------
-- 3. The scheduler: pg_cron every 5 minutes, replacing the old 15-minute job
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Remove the job from 0002 if it is still scheduled. Its Edge Function is
-- no longer called (see supabase/functions/ebay-sync/index.ts).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'ebay-sync-every-15-min') then
    perform cron.unschedule('ebay-sync-every-15-min');
  end if;
end $$;

do $$
begin
  if exists (select 1 from vault.decrypted_secrets where name = 'stock_sync_url')
     and exists (select 1 from vault.decrypted_secrets where name = 'stock_sync_cron_secret') then
    if exists (select 1 from cron.job where jobname = 'stock-sync-tick') then
      perform cron.unschedule('stock-sync-tick');
    end if;
    perform cron.schedule(
      'stock-sync-tick',
      '*/5 * * * *',
      $cron$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'stock_sync_url'),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'stock_sync_cron_secret')
        ),
        body := '{}'::jsonb
      );
      $cron$
    );
  else
    raise notice 'Stock sync not scheduled: store Vault secrets stock_sync_url and stock_sync_cron_secret, then re-run this migration.';
  end if;
end $$;

-- To pause or change the schedule without redeploying:
--   update public.stock_sync_schedule set enabled = false where id = true;
--   update public.stock_sync_schedule set interval_minutes = 30 where id = true;
-- To stop the tick entirely:  select cron.unschedule('stock-sync-tick');
