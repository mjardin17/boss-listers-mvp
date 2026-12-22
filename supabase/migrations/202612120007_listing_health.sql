-- Keep global app checks distinct from the owner account probes.
alter table public.connection_keeper_status drop constraint if exists connection_keeper_status_status_check;
alter table public.connection_keeper_status add constraint connection_keeper_status_status_check
  check (status in ('ok','missing_key','missing_scope','expired','expiring_soon','broken'));

-- Optional complete rolling windows from channel imports. Null means unknown.
alter table public.marketplace_listings
  add column if not exists views_30d integer check(views_30d >= 0),
  add column if not exists views_as_of timestamptz,
  add column if not exists seller_shipping_cost numeric(10,2) check(seller_shipping_cost >= 0);

-- Single use guard across daily reports; do not retry an ambiguous live post.
create table public.morning_listing_posts (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  marketplace text not null,
  run_date date not null,
  state text not null default 'posting' check(state in ('draft','posting','published','review','closed')),
  listing_id text,
  draft jsonb,
  created_at timestamptz not null default now(),
  primary key (tenant_id,product_id,marketplace,run_date)
);
create unique index morning_listing_open on public.morning_listing_posts(tenant_id,product_id,marketplace) where state <> 'closed';
alter table public.morning_listing_posts enable row level security;
revoke all on public.morning_listing_posts from anon,authenticated;
grant select,insert,update on public.morning_listing_posts to service_role;
