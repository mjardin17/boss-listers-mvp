-- 202612170001_setup_guide_and_trial.sql
-- Backing tables for the in-app Setup Guide and the free-trial action counter.
-- Additive and idempotent. Nothing existing is altered.
--
-- All three tables are read and written only by server routes using the
-- service role (lib/setupGuide/setupStore.js, lib/trial/trialStore.js), so RLS
-- is enabled with no policies: anon and authenticated clients get nothing.

-- ============================================================
-- tenant_settings: per-tenant switches. auto_sync_enabled is the
-- "Automatic stock sync" switch in the Setup Guide.
-- ============================================================
create table if not exists public.tenant_settings (
  tenant_id         uuid primary key references public.tenants (id) on delete cascade,
  auto_sync_enabled boolean not null default false,
  updated_at        timestamptz not null default now()
);

alter table public.tenant_settings enable row level security;
grant select, insert, update, delete on public.tenant_settings to service_role;

-- ============================================================
-- setup_progress: memory of the guide, per customer and per step.
-- first_done_at is written only after a real check passes. It is never
-- what decides the status shown; the checks do that every time.
-- viewed_at is set when the customer opens Orders from the guide.
-- ============================================================
create table if not exists public.setup_progress (
  tenant_id       uuid not null references public.tenants (id) on delete cascade,
  user_id         uuid not null,
  step_id         text not null check (step_id in (
                    'account', 'connect_sites', 'auto_sync',
                    'first_listing', 'approve_listing', 'see_sales')),
  first_done_at   timestamptz,
  last_checked_at timestamptz,
  viewed_at       timestamptz,
  primary key (tenant_id, user_id, step_id)
);

alter table public.setup_progress enable row level security;
grant select, insert, update, delete on public.setup_progress to service_role;

-- ============================================================
-- customer_actions: one row per real job done for a tenant. The free trial
-- counts these rows. The guide's "approved" check reads kind = 'publish',
-- which is written only after a live post really succeeded.
--   draft   - a listing made from a photo and saved as a draft
--   publish - a listing posted live after the customer's OK
--   sync    - a stock sync run
-- ============================================================
create table if not exists public.customer_actions (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants (id) on delete cascade,
  user_id    uuid,
  kind       text not null check (kind in ('draft', 'publish', 'sync')),
  ref        text,
  created_at timestamptz not null default now()
);

create index if not exists customer_actions_tenant_idx
  on public.customer_actions (tenant_id, kind, created_at desc);

alter table public.customer_actions enable row level security;
grant select, insert, update, delete on public.customer_actions to service_role;
