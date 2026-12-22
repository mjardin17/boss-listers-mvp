-- 202612170002_card_intel.sql
-- Additive-only tables for Set Intelligence (Part A), Buy Offer (Part B),
-- and Multi-Source Price / Manual / Pull-Rate / Sealed History (Part C).
-- Intentionally written and NOT applied automatically.
-- Owner-only access enforced with Row Level Security (user_id = auth.uid()),
-- matching public.card_vault.

begin;

-- 1. Owner buying rules, condition percents, and grading fee defaults (blank until owner types them)
create table if not exists public.card_intel_rules (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  rules        jsonb not null default '{}'::jsonb,
  grading_fees jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now()
);

alter table public.card_intel_rules enable row level security;
revoke all on public.card_intel_rules from anon;
grant select, insert, update, delete on public.card_intel_rules to authenticated;
grant all on public.card_intel_rules to service_role;

drop policy if exists card_intel_rules_select_own on public.card_intel_rules;
create policy card_intel_rules_select_own
  on public.card_intel_rules for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_intel_rules_insert_own on public.card_intel_rules;
create policy card_intel_rules_insert_own
  on public.card_intel_rules for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_intel_rules_update_own on public.card_intel_rules;
create policy card_intel_rules_update_own
  on public.card_intel_rules for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_intel_rules_delete_own on public.card_intel_rules;
create policy card_intel_rules_delete_own
  on public.card_intel_rules for delete to authenticated
  using (user_id = auth.uid());

-- 2. Buy Offer collections (kept strictly separate from public.card_vault until owner taps "I bought it")
create table if not exists public.card_buy_offers (
  id                     text primary key default ('offer-' || gen_random_uuid()::text),
  user_id                uuid not null references auth.users (id) on delete cascade,
  title                  text not null default 'Untitled collection',
  status                 text not null default 'draft'
                         check (status in ('draft', 'offered', 'bought', 'passed')),
  seller_asking_cents    integer check (seller_asking_cents is null or seller_asking_cents >= 0),
  actual_paid_cents      integer check (actual_paid_cents is null or actual_paid_cents >= 0),
  valid_days             integer check (valid_days is null or (valid_days >= 1 and valid_days <= 90)),
  items                  jsonb not null default '[]'::jsonb,
  intake_batches         jsonb not null default '[]'::jsonb,
  rules_snapshot         jsonb not null default '{}'::jsonb,
  private_snapshot       jsonb,
  seller_sheet           jsonb,
  realized_sales         jsonb not null default '[]'::jsonb,
  bought_at              timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create index if not exists card_buy_offers_user_updated_idx
  on public.card_buy_offers (user_id, updated_at desc);

alter table public.card_buy_offers enable row level security;
revoke all on public.card_buy_offers from anon;
grant select, insert, update, delete on public.card_buy_offers to authenticated;
grant all on public.card_buy_offers to service_role;

drop policy if exists card_buy_offers_select_own on public.card_buy_offers;
create policy card_buy_offers_select_own
  on public.card_buy_offers for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_buy_offers_insert_own on public.card_buy_offers;
create policy card_buy_offers_insert_own
  on public.card_buy_offers for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_buy_offers_update_own on public.card_buy_offers;
create policy card_buy_offers_update_own
  on public.card_buy_offers for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_buy_offers_delete_own on public.card_buy_offers;
create policy card_buy_offers_delete_own
  on public.card_buy_offers for delete to authenticated
  using (user_id = auth.uid());

-- 3. Owner-entered community-tested pull rates per set (with source URL, packs counted, date)
create table if not exists public.card_intel_pull_rates (
  user_id       uuid not null references auth.users (id) on delete cascade,
  set_key       text not null,
  set_name      text not null,
  group_id      bigint,
  source_name   text not null,
  source_url    text not null,
  packs_counted integer not null check (packs_counted > 0),
  updated_date  date not null,
  slots         jsonb not null default '[]'::jsonb,
  notes         text,
  updated_at    timestamptz not null default now(),
  primary key (user_id, set_key)
);

alter table public.card_intel_pull_rates enable row level security;
revoke all on public.card_intel_pull_rates from anon;
grant select, insert, update, delete on public.card_intel_pull_rates to authenticated;
grant all on public.card_intel_pull_rates to service_role;

drop policy if exists card_intel_pull_rates_select_own on public.card_intel_pull_rates;
create policy card_intel_pull_rates_select_own
  on public.card_intel_pull_rates for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_intel_pull_rates_insert_own on public.card_intel_pull_rates;
create policy card_intel_pull_rates_insert_own
  on public.card_intel_pull_rates for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_intel_pull_rates_update_own on public.card_intel_pull_rates;
create policy card_intel_pull_rates_update_own
  on public.card_intel_pull_rates for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_intel_pull_rates_delete_own on public.card_intel_pull_rates;
create policy card_intel_pull_rates_delete_own
  on public.card_intel_pull_rates for delete to authenticated
  using (user_id = auth.uid());

-- 4. Owner-typed prices & graded/population entries (always carrying link and date)
create table if not exists public.card_intel_manual_prices (
  id           text primary key default ('mp-' || gen_random_uuid()::text),
  user_id      uuid not null references auth.users (id) on delete cascade,
  card_key     text not null,
  price_kind   text not null default 'typed' check (price_kind in ('typed', 'graded', 'population')),
  company      text,
  grade        text,
  label        text,
  cents        integer check (cents is null or cents >= 0),
  currency     text not null default 'USD',
  population   integer check (population is null or population >= 0),
  source_link  text not null,
  source_date  date not null,
  notes        text,
  created_at   timestamptz not null default now()
);

create index if not exists card_intel_manual_prices_user_card_idx
  on public.card_intel_manual_prices (user_id, card_key);

alter table public.card_intel_manual_prices enable row level security;
revoke all on public.card_intel_manual_prices from anon;
grant select, insert, update, delete on public.card_intel_manual_prices to authenticated;
grant all on public.card_intel_manual_prices to service_role;

drop policy if exists card_intel_manual_prices_select_own on public.card_intel_manual_prices;
create policy card_intel_manual_prices_select_own
  on public.card_intel_manual_prices for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_intel_manual_prices_insert_own on public.card_intel_manual_prices;
create policy card_intel_manual_prices_insert_own
  on public.card_intel_manual_prices for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_intel_manual_prices_update_own on public.card_intel_manual_prices;
create policy card_intel_manual_prices_update_own
  on public.card_intel_manual_prices for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_intel_manual_prices_delete_own on public.card_intel_manual_prices;
create policy card_intel_manual_prices_delete_own
  on public.card_intel_manual_prices for delete to authenticated
  using (user_id = auth.uid());

-- 5. Observed sealed-product market price history (real observations only, for KEEP SEALED)
create table if not exists public.card_sealed_history (
  user_id         uuid not null references auth.users (id) on delete cascade,
  product_id      bigint not null,
  observed_date   date not null,
  market_cents    integer check (market_cents is null or market_cents >= 0),
  low_cents       integer check (low_cents is null or low_cents >= 0),
  source          text not null,
  source_updated  text,
  captured_at     timestamptz not null default now(),
  primary key (user_id, product_id, observed_date)
);

alter table public.card_sealed_history enable row level security;
revoke all on public.card_sealed_history from anon;
grant select, insert, update, delete on public.card_sealed_history to authenticated;
grant all on public.card_sealed_history to service_role;

drop policy if exists card_sealed_history_select_own on public.card_sealed_history;
create policy card_sealed_history_select_own
  on public.card_sealed_history for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_sealed_history_insert_own on public.card_sealed_history;
create policy card_sealed_history_insert_own
  on public.card_sealed_history for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_sealed_history_update_own on public.card_sealed_history;
create policy card_sealed_history_update_own
  on public.card_sealed_history for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_sealed_history_delete_own on public.card_sealed_history;
create policy card_sealed_history_delete_own
  on public.card_sealed_history for delete to authenticated
  using (user_id = auth.uid());

commit;
