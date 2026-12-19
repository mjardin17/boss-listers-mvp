-- Empire OS route persistence, live decision attempt history and decision
-- outcomes. Apply manually after reviewing against the target Supabase project.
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
  status text not null default 'pending' check (status in ('pending','applying','approved','declined','applied','failed')),
  payload jsonb not null default '{}'::jsonb,
  result jsonb,
  attempts jsonb not null default '[]'::jsonb,
  undo_status text check (undo_status is null or undo_status in ('undoing','undone','failed')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  primary key (tenant_id, id)
);
create index if not exists empire_decisions_tenant_status_idx on public.empire_decisions(tenant_id, status, created_at desc);

create table if not exists public.empire_decision_outcomes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  decision_id text not null,
  site text not null,
  sku text,
  listing_id text,
  changed_at timestamptz not null,
  new_price numeric(12,2),
  status text not null default 'waiting' check (status in ('waiting','recorded')),
  next_sale_id text,
  next_sale_at timestamptz,
  days_to_sale numeric(12,2),
  profit numeric(12,2),
  created_at timestamptz not null default now(),
  unique (tenant_id, decision_id),
  foreign key (tenant_id, decision_id) references public.empire_decisions(tenant_id, id) on delete cascade
);
create index if not exists empire_decision_outcomes_waiting_idx on public.empire_decision_outcomes(tenant_id, status, changed_at);

create table if not exists public.connection_monitor_runs (
  id uuid primary key default gen_random_uuid(),
  status text not null check (status in ('ok','failed')),
  checked integer not null default 0 check (checked >= 0),
  warnings integer not null default 0 check (warnings >= 0),
  finished_at timestamptz not null default now()
);
create index if not exists connection_monitor_runs_finished_idx on public.connection_monitor_runs(finished_at desc);

create table if not exists public.empire_route_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
);
insert into public.empire_route_migrations(version) values ('202612250001') on conflict (version) do nothing;

alter table public.empire_builders enable row level security;
alter table public.empire_decisions enable row level security;
alter table public.empire_decision_outcomes enable row level security;
alter table public.empire_route_migrations enable row level security;
alter table public.connection_monitor_runs enable row level security;
revoke all on public.empire_builders, public.empire_decisions, public.empire_decision_outcomes, public.empire_route_migrations, public.connection_monitor_runs from anon, authenticated;
grant select, insert, update on public.empire_builders, public.empire_decisions, public.empire_decision_outcomes to service_role;
grant select on public.empire_route_migrations to service_role;
grant select, insert on public.connection_monitor_runs to service_role;
