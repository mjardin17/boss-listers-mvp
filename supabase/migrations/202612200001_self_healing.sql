-- ============================================================
-- Self-healing: per-store connection health, and retry bookkeeping on
-- recorded posts.
--
-- APPLIED to Boss listers prod 2026-12-20 (Josh approved). Until applied the
-- app works and reports the health table as unavailable.
-- ============================================================

create table if not exists public.store_connection_health (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants (id) on delete cascade,
  platform    text not null check (platform in ('ebay','etsy','amazon','tiktok','facebook','instagram','bonanza','whatnot','pinterest','youtube','shopify','x','threads','mercari','poshmark','walmart','google_merchant','woocommerce')),
  status      text not null check (status in ('ok','needs_reconnect','down','not_connected','unknown')),
  reason_code text,
  checked_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, platform)
);

alter table public.store_connection_health enable row level security;

-- Customers read their own rows; writes come from the server (service role).
drop policy if exists "store_health_tenant_read" on public.store_connection_health;
create policy "store_health_tenant_read"
  on public.store_connection_health for select
  using (
    exists (
      select 1 from public.tenant_members m
      where m.tenant_id = store_connection_health.tenant_id
        and m.user_id = auth.uid()
    )
  );

alter table public.marketplace_listings
  add column if not exists check_attempts integer not null default 0;

grant select, insert, update, delete on public.store_connection_health to service_role;
grant select on public.store_connection_health to authenticated;
