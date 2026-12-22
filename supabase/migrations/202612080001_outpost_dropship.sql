-- Outpost Dropship (Phase 1). Joshua applies this in the Supabase SQL editor
-- or with `supabase db push`. It is not applied by the app deploy.
--
-- Drafts stay in public.products (status draft, quantity 0, sell price 0).
-- These columns record the supplier. suggested_price is a suggestion only.
-- The sell price column (products.price) is not updated by the monitor.
--
-- Before the pg_cron job can succeed, store two Vault secrets:
--   dropship_monitor_url    https://<your Boss Listers host>/api/dropship/cron
--   dropship_cron_secret    same random string as the app env DROPSHIP_CRON_SECRET
--
-- Pause the job without dropping tables:
--   select cron.unschedule('outpost-dropship-monitor-6h');

alter table public.products
  add column if not exists dropship boolean not null default false,
  add column if not exists supplier_name text,
  add column if not exists supplier_url text,
  add column if not exists supplier_item_id text,
  add column if not exists supplier_price numeric(10, 2),
  add column if not exists supplier_stock_state text,
  add column if not exists supplier_checked_at timestamptz,
  add column if not exists suggested_price numeric(10, 2),
  add column if not exists supplier_variants jsonb;

create index if not exists products_dropship_idx
  on public.products (tenant_id, updated_at desc)
  where dropship;

-- One row each time a supplier page is checked. History only.
create table if not exists public.dropship_monitor_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  product_sku text not null,
  supplier_url text,
  observed_at timestamptz not null default now(),
  price numeric(10, 2),
  stock_state text,
  previous_price numeric(10, 2),
  previous_stock_state text,
  price_changed boolean not null default false,
  stock_changed boolean not null default false,
  suggested_price numeric(10, 2),
  note text
);

create index if not exists dropship_monitor_events_tenant_idx
  on public.dropship_monitor_events (tenant_id, observed_at desc);

-- Supplier orders are drafts until a later phase. 'placed' is not a
-- permitted status, so the database itself refuses a placed order.
create table if not exists public.dropship_supplier_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_id uuid references public.orders (id) on delete cascade,
  product_sku text,
  supplier_name text,
  supplier_item_id text,
  supplier_url text,
  item_title text,
  quantity integer not null check (quantity >= 1),
  ship_to jsonb not null default '{}'::jsonb,
  cost numeric(10, 2),
  status text not null default 'draft' check (status in ('draft')),
  placed_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists dropship_supplier_orders_once
  on public.dropship_supplier_orders (tenant_id, order_id, product_sku);

create index if not exists dropship_supplier_orders_tenant_idx
  on public.dropship_supplier_orders (tenant_id, created_at desc);

alter table public.dropship_monitor_events enable row level security;
alter table public.dropship_supplier_orders enable row level security;

drop policy if exists "dropship_events_tenant_read" on public.dropship_monitor_events;
create policy "dropship_events_tenant_read"
  on public.dropship_monitor_events for select
  using (tenant_id in (select public.my_tenant_ids()));

drop policy if exists "dropship_orders_tenant_read" on public.dropship_supplier_orders;
create policy "dropship_orders_tenant_read"
  on public.dropship_supplier_orders for select
  using (tenant_id in (select public.my_tenant_ids()));

grant all on public.dropship_monitor_events, public.dropship_supplier_orders to service_role;

do $dropship_cron$
begin
  if exists (select 1 from cron.job where jobname = 'outpost-dropship-monitor-6h') then
    perform cron.unschedule('outpost-dropship-monitor-6h');
  end if;
end
$dropship_cron$;

select cron.schedule(
  'outpost-dropship-monitor-6h',
  '15 */6 * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'dropship_monitor_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-dropship-cron-secret', (
        select decrypted_secret from vault.decrypted_secrets where name = 'dropship_cron_secret'
      )
    ),
    body := '{"source":"pg_cron"}'::jsonb
  );
  $$
);
