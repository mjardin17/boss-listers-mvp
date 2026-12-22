-- 202612170003_card_brain.sql
-- Additive-only tables for CARD BRAIN (correction memory, confidence calibration,
-- daily price watch list & history, offer/sale result memory, buying rule suggestions,
-- private holdout eval set & runs, and weekly new-set checks).
-- Intentionally written and NOT applied automatically.
-- Owner-only access enforced with Row Level Security (user_id = auth.uid()),
-- matching public.card_vault and public.card_intel_*.

begin;

-- 1. Owner-confirmed card checks and fixes (never stores AI guesses as lessons)
create table if not exists public.card_brain_corrections (
  id                  text primary key default ('cbr-' || gen_random_uuid()::text),
  user_id             uuid not null references auth.users (id) on delete cascade,
  card_id             text,
  catalog_id          text,
  source              text not null default 'owner_confirmed'
                      check (source = 'owner_confirmed'),
  was_right           boolean not null default false,
  reader_used         text,
  initial_confidence  text,
  set_age_bucket      text,
  finish              text,
  photo_quality       text,
  read_snapshot       jsonb not null default '{}'::jsonb,
  confirmed_snapshot  jsonb not null default '{}'::jsonb,
  wrong_fields        text[] not null default '{}'::text[],
  photo_fingerprint   double precision[],
  photo_sha256        text,
  split               text not null default 'train'
                      check (split in ('train', 'eval')),
  undone_at           timestamptz,
  created_at          timestamptz not null default now()
);

create index if not exists card_brain_corrections_user_created_idx
  on public.card_brain_corrections (user_id, created_at desc);

alter table public.card_brain_corrections enable row level security;
revoke all on public.card_brain_corrections from anon;
grant select, insert, update, delete on public.card_brain_corrections to authenticated;
grant all on public.card_brain_corrections to service_role;

drop policy if exists card_brain_corrections_select_own on public.card_brain_corrections;
create policy card_brain_corrections_select_own
  on public.card_brain_corrections for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_brain_corrections_insert_own on public.card_brain_corrections;
create policy card_brain_corrections_insert_own
  on public.card_brain_corrections for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_brain_corrections_update_own on public.card_brain_corrections;
create policy card_brain_corrections_update_own
  on public.card_brain_corrections for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_brain_corrections_delete_own on public.card_brain_corrections;
create policy card_brain_corrections_delete_own
  on public.card_brain_corrections for delete to authenticated
  using (user_id = auth.uid());

-- 2. Honest confidence policy (may auto-tighten; never loosens without owner yes)
create table if not exists public.card_brain_confidence_policy (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  policy              jsonb not null default '{}'::jsonb,
  pending_loosen      jsonb,
  updated_at          timestamptz not null default now()
);

alter table public.card_brain_confidence_policy enable row level security;
revoke all on public.card_brain_confidence_policy from anon;
grant select, insert, update, delete on public.card_brain_confidence_policy to authenticated;
grant all on public.card_brain_confidence_policy to service_role;

drop policy if exists card_brain_confidence_policy_select_own on public.card_brain_confidence_policy;
create policy card_brain_confidence_policy_select_own
  on public.card_brain_confidence_policy for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_brain_confidence_policy_insert_own on public.card_brain_confidence_policy;
create policy card_brain_confidence_policy_insert_own
  on public.card_brain_confidence_policy for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_brain_confidence_policy_update_own on public.card_brain_confidence_policy;
create policy card_brain_confidence_policy_update_own
  on public.card_brain_confidence_policy for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_brain_confidence_policy_delete_own on public.card_brain_confidence_policy;
create policy card_brain_confidence_policy_delete_own
  on public.card_brain_confidence_policy for delete to authenticated
  using (user_id = auth.uid());

-- 3. Watch list for daily price memory (alongside card_vault and open card_buy_offers)
create table if not exists public.card_brain_watchlist (
  id                  text primary key default ('cbw-' || gen_random_uuid()::text),
  user_id             uuid not null references auth.users (id) on delete cascade,
  card_key            text not null,
  product_id          bigint,
  sub_type_name       text,
  name                text not null,
  set_name            text,
  card_number         text,
  created_at          timestamptz not null default now(),
  unique (user_id, card_key)
);

alter table public.card_brain_watchlist enable row level security;
revoke all on public.card_brain_watchlist from anon;
grant select, insert, update, delete on public.card_brain_watchlist to authenticated;
grant all on public.card_brain_watchlist to service_role;

drop policy if exists card_brain_watchlist_select_own on public.card_brain_watchlist;
create policy card_brain_watchlist_select_own
  on public.card_brain_watchlist for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_brain_watchlist_insert_own on public.card_brain_watchlist;
create policy card_brain_watchlist_insert_own
  on public.card_brain_watchlist for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_brain_watchlist_update_own on public.card_brain_watchlist;
create policy card_brain_watchlist_update_own
  on public.card_brain_watchlist for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_brain_watchlist_delete_own on public.card_brain_watchlist;
create policy card_brain_watchlist_delete_own
  on public.card_brain_watchlist for delete to authenticated
  using (user_id = auth.uid());

-- 4. Observed daily price points for vault, open offers, watch list, and approved archive days.
-- Missing days are never filled in.
create table if not exists public.card_brain_price_history (
  user_id             uuid not null references auth.users (id) on delete cascade,
  card_key            text not null,
  snapshot_date       date not null,
  product_id          bigint,
  sub_type_name       text,
  market_price        numeric(12, 2) check (market_price is null or market_price >= 0),
  low_price           numeric(12, 2) check (low_price is null or low_price >= 0),
  source              text not null default 'tcgcsv',
  captured_at         timestamptz not null default now(),
  primary key (user_id, card_key, snapshot_date)
);

create index if not exists card_brain_price_history_user_date_idx
  on public.card_brain_price_history (user_id, snapshot_date desc);

alter table public.card_brain_price_history enable row level security;
revoke all on public.card_brain_price_history from anon;
grant select, insert, update, delete on public.card_brain_price_history to authenticated;
grant all on public.card_brain_price_history to service_role;

drop policy if exists card_brain_price_history_select_own on public.card_brain_price_history;
create policy card_brain_price_history_select_own
  on public.card_brain_price_history for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_brain_price_history_insert_own on public.card_brain_price_history;
create policy card_brain_price_history_insert_own
  on public.card_brain_price_history for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_brain_price_history_update_own on public.card_brain_price_history;
create policy card_brain_price_history_update_own
  on public.card_brain_price_history for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_brain_price_history_delete_own on public.card_brain_price_history;
create policy card_brain_price_history_delete_own
  on public.card_brain_price_history for delete to authenticated
  using (user_id = auth.uid());

-- 5. Offer outcomes & matched real eBay sales (from owner's own eBay SoldList)
create table if not exists public.card_brain_results (
  id                  text primary key default ('cbres-' || gen_random_uuid()::text),
  user_id             uuid not null references auth.users (id) on delete cascade,
  offer_id            text,
  card_key            text not null,
  card_title          text,
  condition           text,
  offer_status        text not null default 'offered'
                      check (offer_status in ('offered', 'bought', 'refused', 'sold')),
  offered_cents       integer check (offered_cents is null or offered_cents >= 0),
  actual_paid_cents   integer check (actual_paid_cents is null or actual_paid_cents >= 0),
  expected_sale_cents integer check (expected_sale_cents is null or expected_sale_cents >= 0),
  expected_net_cents  integer check (expected_net_cents is null or expected_net_cents >= 0),
  actual_sold_cents   integer check (actual_sold_cents is null or actual_sold_cents >= 0),
  actual_fees_cents   integer check (actual_fees_cents is null or actual_fees_cents >= 0),
  shipping_cents      integer check (shipping_cents is null or shipping_cents >= 0),
  days_to_sell        integer check (days_to_sell is null or days_to_sell >= 0),
  ebay_item_id        text,
  sold_at             timestamptz,
  bought_at           timestamptz,
  source              text not null default 'owner_real_sale'
                      check (source in ('owner_offer', 'owner_real_sale')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists card_brain_results_user_created_idx
  on public.card_brain_results (user_id, created_at desc);

alter table public.card_brain_results enable row level security;
revoke all on public.card_brain_results from anon;
grant select, insert, update, delete on public.card_brain_results to authenticated;
grant all on public.card_brain_results to service_role;

drop policy if exists card_brain_results_select_own on public.card_brain_results;
create policy card_brain_results_select_own
  on public.card_brain_results for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_brain_results_insert_own on public.card_brain_results;
create policy card_brain_results_insert_own
  on public.card_brain_results for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_brain_results_update_own on public.card_brain_results;
create policy card_brain_results_update_own
  on public.card_brain_results for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_brain_results_delete_own on public.card_brain_results;
create policy card_brain_results_delete_own
  on public.card_brain_results for delete to authenticated
  using (user_id = auth.uid());

-- 6. Suggested buying rule changes (requires >= 10 real sales; never applied until owner taps yes)
create table if not exists public.card_brain_rule_suggestions (
  id                  text primary key default ('cbsug-' || gen_random_uuid()::text),
  user_id             uuid not null references auth.users (id) on delete cascade,
  rule_key            text not null,
  summary             text not null,
  current_value       jsonb,
  suggested_value     jsonb,
  sale_count          integer not null check (sale_count >= 10),
  evidence_sales      jsonb not null default '[]'::jsonb,
  status              text not null default 'pending'
                      check (status in ('pending', 'approved', 'dismissed')),
  decided_at          timestamptz,
  created_at          timestamptz not null default now()
);

alter table public.card_brain_rule_suggestions enable row level security;
revoke all on public.card_brain_rule_suggestions from anon;
grant select, insert, update, delete on public.card_brain_rule_suggestions to authenticated;
grant all on public.card_brain_rule_suggestions to service_role;

drop policy if exists card_brain_rule_suggestions_select_own on public.card_brain_rule_suggestions;
create policy card_brain_rule_suggestions_select_own
  on public.card_brain_rule_suggestions for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_brain_rule_suggestions_insert_own on public.card_brain_rule_suggestions;
create policy card_brain_rule_suggestions_insert_own
  on public.card_brain_rule_suggestions for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_brain_rule_suggestions_update_own on public.card_brain_rule_suggestions;
create policy card_brain_rule_suggestions_update_own
  on public.card_brain_rule_suggestions for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_brain_rule_suggestions_delete_own on public.card_brain_rule_suggestions;
create policy card_brain_rule_suggestions_delete_own
  on public.card_brain_rule_suggestions for delete to authenticated
  using (user_id = auth.uid());

-- 7. Private holdout evaluation runs (keeps old version whenever new version scores worse)
create table if not exists public.card_brain_eval_runs (
  id                  text primary key default ('cbeval-' || gen_random_uuid()::text),
  user_id             uuid not null references auth.users (id) on delete cascade,
  baseline_version    text not null,
  candidate_version   text not null,
  eval_count          integer not null default 0,
  baseline_accuracy   double precision,
  candidate_accuracy  double precision,
  accepted            boolean not null default false,
  kept_version        text not null,
  reason              text not null,
  details             jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now()
);

alter table public.card_brain_eval_runs enable row level security;
revoke all on public.card_brain_eval_runs from anon;
grant select, insert, update, delete on public.card_brain_eval_runs to authenticated;
grant all on public.card_brain_eval_runs to service_role;

drop policy if exists card_brain_eval_runs_select_own on public.card_brain_eval_runs;
create policy card_brain_eval_runs_select_own
  on public.card_brain_eval_runs for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_brain_eval_runs_insert_own on public.card_brain_eval_runs;
create policy card_brain_eval_runs_insert_own
  on public.card_brain_eval_runs for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_brain_eval_runs_update_own on public.card_brain_eval_runs;
create policy card_brain_eval_runs_update_own
  on public.card_brain_eval_runs for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_brain_eval_runs_delete_own on public.card_brain_eval_runs;
create policy card_brain_eval_runs_delete_own
  on public.card_brain_eval_runs for delete to authenticated
  using (user_id = auth.uid());

-- 8. Weekly new-set checks (lists new sets & download sizes waiting for owner yes)
create table if not exists public.card_brain_set_checks (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  checked_at          timestamptz not null default now(),
  known_set_ids       text[] not null default '{}'::text[],
  new_sets            jsonb not null default '[]'::jsonb,
  approved_set_ids    text[] not null default '{}'::text[]
);

alter table public.card_brain_set_checks enable row level security;
revoke all on public.card_brain_set_checks from anon;
grant select, insert, update, delete on public.card_brain_set_checks to authenticated;
grant all on public.card_brain_set_checks to service_role;

drop policy if exists card_brain_set_checks_select_own on public.card_brain_set_checks;
create policy card_brain_set_checks_select_own
  on public.card_brain_set_checks for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_brain_set_checks_insert_own on public.card_brain_set_checks;
create policy card_brain_set_checks_insert_own
  on public.card_brain_set_checks for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_brain_set_checks_update_own on public.card_brain_set_checks;
create policy card_brain_set_checks_update_own
  on public.card_brain_set_checks for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_brain_set_checks_delete_own on public.card_brain_set_checks;
create policy card_brain_set_checks_delete_own
  on public.card_brain_set_checks for delete to authenticated
  using (user_id = auth.uid());

commit;
