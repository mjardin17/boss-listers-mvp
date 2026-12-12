-- Store controls and Lovable change-request queue for /my-store.
-- `published` remains the store's canonical show/hide switch (same filter used by the website).
alter table public.products
  add column if not exists featured boolean not null default false,
  add column if not exists on_sale boolean not null default false;

create table if not exists public.store_change_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  request_text text not null check (char_length(request_text) between 3 and 2000),
  status text not null default 'pending' check (status in ('pending','in_progress','done','declined')),
  created_at timestamptz not null default now()
);
create index if not exists store_change_requests_tenant_created_idx
  on public.store_change_requests (tenant_id, created_at desc);
alter table public.store_change_requests enable row level security;
-- BossListers API uses the service role and always scopes reads/writes by session tenant_id.

create table if not exists public.store_promotion_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  run_date date not null default current_date,
  kind text not null check (kind in ('daily_social','tiktok_short','meta_catalog')),
  sku text,
  status text not null default 'processing' check (status in ('processing','success','partial','failed')),
  results jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (tenant_id, run_date, kind)
);
create index if not exists store_promotion_runs_tenant_date_idx
  on public.store_promotion_runs (tenant_id, run_date desc);
alter table public.store_promotion_runs enable row level security;
