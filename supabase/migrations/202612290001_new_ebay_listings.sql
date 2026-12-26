-- 202612290001_new_ebay_listings.sql
-- EBAY FIRST steps 1-2: each NEW eBay listing the scheduled inventory sync
-- sees for the first time is recorded here exactly once (unique per tenant
-- + sku), so /command can show a plain "New from eBay" list (photo, title,
-- price) and the carry-over report to the other connected sites.
-- Additive only. The sync writes best-effort and keeps working until this
-- is applied; lib/newEbayListings.js falls back to "not recorded yet".

create table if not exists public.new_ebay_listings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  product_id uuid references public.products(id) on delete set null,
  sku text not null,
  ebay_listing_id text,
  title text,
  price numeric,
  image_url text,
  status text not null default 'new',
  video_draft_id text,
  carry_over jsonb not null default '{}'::jsonb,
  first_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists new_ebay_listings_tenant_sku_uidx
  on public.new_ebay_listings (tenant_id, sku);

create index if not exists new_ebay_listings_tenant_seen_idx
  on public.new_ebay_listings (tenant_id, first_seen_at desc);

alter table public.new_ebay_listings enable row level security;

drop policy if exists "new_ebay_listings_owner_all" on public.new_ebay_listings;
create policy "new_ebay_listings_owner_all" on public.new_ebay_listings
  for all
  using (tenant_id = (select auth.uid()::text::uuid))
  with check (tenant_id = (select auth.uid()::text::uuid));

comment on table public.new_ebay_listings is
  'EBAY FIRST: first-seen eBay listings picked up by the scheduled inventory sync (one row per tenant+sku). status: new | draft_created | seen. carry_over: per-site report of what reached the other connected sites.';
