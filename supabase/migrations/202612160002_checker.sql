-- Checker owner-visible status history only. No credentials or provider payloads.
create table if not exists public.checker_results (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  id text not null,
  name text not null,
  group_name text not null,
  status text not null check (status in ('working','broken','checking_again','not_connected','cannot_check')),
  detail text not null,
  checked_at timestamptz not null,
  duration_ms integer not null default 0 check (duration_ms >= 0),
  last_successful_at timestamptz,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  action_url text not null default '/connected-accounts',
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
alter table public.checker_results enable row level security;
revoke all on public.checker_results from anon, authenticated;
grant select, insert, update on public.checker_results to service_role;
