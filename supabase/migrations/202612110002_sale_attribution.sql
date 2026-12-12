-- Optional first-touch UTM fields from storefront order webhooks/imports.
alter table public.orders add column if not exists utm_source text, add column if not exists utm_medium text, add column if not exists utm_campaign text;
create index if not exists orders_tenant_utm_source_idx on public.orders(tenant_id,utm_source) where utm_source is not null;
