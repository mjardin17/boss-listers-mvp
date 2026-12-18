-- Per-item Follower state. The row is created only by an owner-confirmed
-- live publish; scheduled work can then observe and complete approved steps.
create table if not exists public.item_followers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  sku text not null,
  approved_by uuid not null,
  approved_at timestamptz not null default now(),
  approval_scope text not null default 'all_connected',
  state text not null default 'active'
    check (state in ('active','complete','stopped')),
  stop_reason text,
  expected_price numeric(12,2) not null check (expected_price > 0),
  expected_quantity integer not null check (expected_quantity >= 0),
  steps jsonb not null default '[]'::jsonb,
  alert_sent_at timestamptz,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, product_id)
);

create index if not exists item_followers_tenant_updated_idx
  on public.item_followers (tenant_id, updated_at desc);
create index if not exists item_followers_active_idx
  on public.item_followers (state, updated_at) where state = 'active';

alter table public.item_followers enable row level security;
grant all on public.item_followers to service_role;
drop policy if exists item_followers_tenant_read on public.item_followers;
create policy item_followers_tenant_read on public.item_followers
  for select to authenticated using (tenant_id in (select public.my_tenant_ids()));

-- These channels were not in the first marketplace_accounts allow-list.
-- Whatnot is still only enabled for tenants with a verified connection row;
-- no shared Whatnot credential is treated as a tenant connection.
alter table public.marketplace_accounts
  drop constraint if exists marketplace_accounts_marketplace_check;
alter table public.marketplace_accounts
  add constraint marketplace_accounts_marketplace_check check (marketplace in (
    'ebay','amazon','walmart','etsy','shopify','woocommerce',
    'facebook','instagram','tiktok','pinterest','bonanza','whatnot',
    'poshmark','mercari','depop','vinted','offerup','craigslist'));
