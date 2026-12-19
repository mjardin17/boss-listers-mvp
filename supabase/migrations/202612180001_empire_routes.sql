-- Empire OS route persistence. Apply manually after reviewing against the
-- target Supabase project; no seed rows or credentials are included.
create table if not exists public.empire_builders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  prompt text not null,
  status text not null default 'queued' check (status in ('queued','approval_required','running','complete','failed')),
  approval_required boolean not null default false,
  run_id text,
  result text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists empire_builders_tenant_created_idx on public.empire_builders(tenant_id, created_at desc);

create table if not exists public.empire_decisions (
  id text not null check (length(id) between 1 and 80),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  decision_type text not null check (decision_type in ('shipping','repricing','ads')),
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  primary key (tenant_id, id)
);
create index if not exists empire_decisions_tenant_status_idx on public.empire_decisions(tenant_id, status, created_at desc);

alter table public.empire_builders enable row level security;
alter table public.empire_decisions enable row level security;
revoke all on public.empire_builders, public.empire_decisions from anon, authenticated;
grant select, insert, update on public.empire_builders, public.empire_decisions to service_role;
