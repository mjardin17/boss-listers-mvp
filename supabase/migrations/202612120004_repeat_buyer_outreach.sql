-- Repeat-buyer safeguards and durable copy-only draft records. Buyer identity
-- values are HMAC pseudonyms generated server-side; raw email/account IDs are
-- never stored in these tables.
create table if not exists public.repeat_buyer_preferences (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  buyer_key_hash text not null check (buyer_key_hash ~ '^[0-9a-f]{64}$'),
  opted_out boolean not null default true,
  reason text not null default 'owner_marked',
  updated_at timestamptz not null default now(),
  primary key (tenant_id, buyer_key_hash)
);

create table if not exists public.repeat_buyer_outreach (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  buyer_key_hash text not null check (buyer_key_hash ~ '^[0-9a-f]{64}$'),
  marketplace text not null,
  week_start date not null,
  product_sku text not null,
  product_title text not null,
  draft_text text not null,
  status text not null default 'drafted' check (status in ('drafted', 'copied', 'discarded')),
  created_at timestamptz not null default now(),
  unique (tenant_id, buyer_key_hash, week_start)
);

alter table public.repeat_buyer_preferences enable row level security;
alter table public.repeat_buyer_outreach enable row level security;
revoke all on public.repeat_buyer_preferences from anon, authenticated;
revoke all on public.repeat_buyer_outreach from anon, authenticated;
grant select, insert, update on public.repeat_buyer_preferences to service_role;
grant select, insert, update on public.repeat_buyer_outreach to service_role;
