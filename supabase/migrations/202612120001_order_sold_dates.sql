-- Preserve the marketplace's real sale time separately from row-ingestion time.
alter table public.orders add column if not exists sold_at timestamptz;
create index if not exists orders_tenant_sold_at_idx on public.orders(tenant_id, sold_at desc) where sold_at is not null;
