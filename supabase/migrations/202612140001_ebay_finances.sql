-- eBay Finances cache, sync status, and sold-row matches for true profit.
-- Additive only: three new tables, nothing existing is altered or dropped.
--
-- ebay_finance_transactions: one row per eBay Finances transaction (sale, refund,
--   shipping label, non-sale fee) for the owner's tenant. Fees and label costs come
--   from the Finances getTransactions API with the existing eBay token (sell.finance).
--   Shippo label costs already live in label_purchases and are not copied here.
-- ebay_finance_sync: one row per tenant saying whether the last read worked. A missing
--   Finances permission is stored as needs_reconnect so the needs-you list can show
--   a one-tap reconnect instead of failing.
-- inventory_sale_matches: links a sold inventory row (a stock decrement with no order ID)
--   to the eBay order it most likely was. 'confident' matches are automatic; 'unsure'
--   ones wait for Josh on the costs page.
--
-- To undo: drop table public.inventory_sale_matches, public.ebay_finance_sync,
--   public.ebay_finance_transactions;

create table if not exists public.ebay_finance_transactions (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  transaction_id text not null,
  order_id text,
  transaction_type text not null,
  booking_entry text,
  transaction_date timestamptz,
  amount numeric(12,2) not null default 0,
  currency text not null default 'USD',
  total_fee numeric(12,2),
  fee_basis numeric(12,2),
  tax numeric(12,2),
  final_value_fee numeric(12,2) not null default 0,
  other_fee numeric(12,2) not null default 0,
  fee_lines jsonb not null default '[]'::jsonb,
  fetched_at timestamptz not null default now(),
  primary key (tenant_id, transaction_id)
);
create index if not exists ebay_finance_transactions_order_idx
  on public.ebay_finance_transactions (tenant_id, order_id) where order_id is not null;
create index if not exists ebay_finance_transactions_date_idx
  on public.ebay_finance_transactions (tenant_id, transaction_date desc);
alter table public.ebay_finance_transactions enable row level security;
revoke all on public.ebay_finance_transactions from public, anon, authenticated;
grant select, insert, update, delete on public.ebay_finance_transactions to service_role;

create table if not exists public.ebay_finance_sync (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  status text not null default 'never'
    check (status in ('never', 'ok', 'needs_reconnect', 'unavailable')),
  detail text,
  last_attempt_at timestamptz,
  last_synced_at timestamptz,
  rows_read integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.ebay_finance_sync enable row level security;
revoke all on public.ebay_finance_sync from public, anon, authenticated;
grant select, insert, update, delete on public.ebay_finance_sync to service_role;

-- No foreign key to inventory_events on purpose: that ledger is applied separately,
-- and a match row must not block or break on a ledger that is not there yet.
create table if not exists public.inventory_sale_matches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  inventory_event_id bigint not null,
  sku text not null,
  marketplace text not null default 'ebay',
  marketplace_order_id text,
  confidence text not null check (confidence in ('confident', 'unsure', 'confirmed', 'rejected')),
  score numeric(5,2),
  reasons jsonb not null default '[]'::jsonb,
  decided_by text check (decided_by in ('auto', 'josh')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, inventory_event_id)
);
create index if not exists inventory_sale_matches_confidence_idx
  on public.inventory_sale_matches (tenant_id, confidence);
alter table public.inventory_sale_matches enable row level security;
revoke all on public.inventory_sale_matches from public, anon, authenticated;
grant select, insert, update, delete on public.inventory_sale_matches to service_role;
