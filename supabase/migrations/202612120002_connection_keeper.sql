-- Connection Keeper's scheduled snapshots contain statuses and safe setup
-- guidance only. Never store a credential value here.
create table if not exists public.connection_keeper_status (
  id text primary key,
  label text not null,
  status text not null check (status in ('ok', 'missing_key')),
  detail text not null,
  checked_at timestamptz not null default now()
);

alter table public.connection_keeper_status enable row level security;
revoke all on public.connection_keeper_status from anon, authenticated;
grant select, insert, update on public.connection_keeper_status to service_role;

-- Recheck global integration-key configuration every six hours. Uses the
-- existing Supabase Vault secret shared with the scheduled eBay job.
select cron.schedule(
  'connection-keeper-every-6-hours',
  '15 */6 * * *',
  $$
  select net.http_post(
    url := 'https://irslzufsqjveyibkfjtz.supabase.co/functions/v1/connection-keeper',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret from vault.decrypted_secrets
        where name = 'sync_service_role_key'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);
