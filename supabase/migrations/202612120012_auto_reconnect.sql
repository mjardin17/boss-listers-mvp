-- Auto-reconnect: the plain-words audit trail of scheduled token refreshes.
-- Tokens themselves stay where they already live (encrypted credential tables
-- and the connectors' server-side caches); this table records only what
-- happened and why, one row per attempt outcome.
create table public.token_refresh_log (
  tenant_id uuid not null references public.tenants on delete cascade,
  id uuid primary key default gen_random_uuid(),
  platform text not null,
  outcome text not null check(outcome in ('refreshed','transient_failure','needs_consent','skipped')),
  reason text not null,
  created_at timestamptz not null default now()
);
create index if not exists token_refresh_log_recent on public.token_refresh_log (tenant_id, platform, created_at desc);
alter table public.token_refresh_log enable row level security;
revoke all on public.token_refresh_log from public,anon,authenticated;
grant select,insert on public.token_refresh_log to service_role;
