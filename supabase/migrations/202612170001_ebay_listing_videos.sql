-- Additive-only migration for eBay listing video jobs.
-- Tracks idempotent Media API uploads, eBay review polling, and before/after
-- listing verification so timeouts or restarts never upload twice or leave
-- two active jobs running for the same listing.
-- Do NOT alter or drop any existing tables.

create table if not exists public.ebay_listing_video_jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  listing_key text not null,
  listing_id text,
  sku text,
  offer_id text,
  listing_api text check (listing_api in ('inventory', 'trading')),
  idempotency_key text not null,
  source_video_name text not null,
  source_video_path text not null,
  source_video_sha256 text not null,
  prepared_video_path text,
  prepared_video_bytes bigint,
  converted_with_ffmpeg boolean not null default false,
  ebay_video_id text,
  ebay_video_status text,
  ebay_status_message text,
  status text not null check (
    status in (
      'preparing',
      'uploading',
      'checking',
      'attaching',
      'live',
      'failed',
      'failed_permission'
    )
  ),
  retryable boolean not null default true,
  missing_permission text,
  error_message text,
  approved_by text not null,
  approved_at timestamptz not null,
  approved_listing_key text not null,
  approved_video_sha256 text not null,
  before_snapshot jsonb,
  after_snapshot jsonb,
  diff_verified boolean,
  unexpected_changes jsonb,
  uploaded_at timestamptz,
  attached_at timestamptz,
  runner_id text,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists ebay_listing_video_jobs_tenant_idempotency_uidx
  on public.ebay_listing_video_jobs (tenant_id, idempotency_key);

create unique index if not exists ebay_listing_video_jobs_one_active_per_listing_uidx
  on public.ebay_listing_video_jobs (tenant_id, listing_key)
  where status in ('preparing', 'uploading', 'checking', 'attaching');

create index if not exists ebay_listing_video_jobs_tenant_listing_idx
  on public.ebay_listing_video_jobs (tenant_id, listing_key, updated_at desc);

alter table public.ebay_listing_video_jobs enable row level security;
revoke all on public.ebay_listing_video_jobs from anon, authenticated;
grant select, insert, update on public.ebay_listing_video_jobs to service_role;
