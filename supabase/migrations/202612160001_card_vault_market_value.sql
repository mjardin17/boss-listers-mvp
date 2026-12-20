-- User-owned TCGCSV match selections and one daily market-value row per vault card.
-- Additive only; intentionally not applied by this change. TCGCSV history archives are not used.
begin;

create table if not exists public.card_value_matches (
  user_id uuid not null references auth.users (id) on delete cascade,
  card_id text not null references public.card_vault (id) on delete cascade,
  card_fingerprint text not null default '',
  match_status text not null default 'not_synced'
    check (match_status in ('not_synced', 'matched', 'needs_pick', 'no_match', 'unsupported', 'source_error')),
  product_id bigint,
  sub_type_name text,
  selected_by text check (selected_by is null or selected_by in ('auto', 'user')),
  product_name text,
  group_id bigint,
  group_name text,
  choices jsonb not null default '[]'::jsonb,
  message text,
  source_updated_at text,
  updated_at timestamptz not null default now(),
  primary key (user_id, card_id),
  check (match_status <> 'matched' or (product_id is not null and sub_type_name is not null))
);

create index if not exists card_value_matches_user_status_idx
  on public.card_value_matches (user_id, match_status);

alter table public.card_value_matches enable row level security;
revoke all on public.card_value_matches from anon;
grant select, update on public.card_value_matches to authenticated;
grant all on public.card_value_matches to service_role;

drop policy if exists card_value_matches_select_own on public.card_value_matches;
create policy card_value_matches_select_own
  on public.card_value_matches for select to authenticated
  using (
    user_id = auth.uid()
    and exists (select 1 from public.card_vault c where c.id = card_id and c.user_id = auth.uid())
  );

drop policy if exists card_value_matches_update_own on public.card_value_matches;
create policy card_value_matches_update_own
  on public.card_value_matches for update to authenticated
  using (
    user_id = auth.uid()
    and exists (select 1 from public.card_vault c where c.id = card_id and c.user_id = auth.uid())
  )
  with check (
    user_id = auth.uid()
    and exists (select 1 from public.card_vault c where c.id = card_id and c.user_id = auth.uid())
  );

-- No FK to card_vault on purpose: historical rows survive a card being sold or removed,
-- so collection changes are not misreported as price movement on the remaining cards.
create table if not exists public.card_value_daily (
  user_id uuid not null references auth.users (id) on delete cascade,
  card_id text not null,
  snapshot_date date not null,
  captured_at timestamptz not null default now(),
  on_hand integer not null default 0 check (on_hand >= 0),
  market_price numeric(12, 2) check (market_price is null or market_price >= 0),
  counted boolean not null default false,
  status text not null check (status in ('priced', 'no_price', 'needs_pick', 'no_match', 'unsupported', 'source_error')),
  product_id bigint,
  sub_type_name text,
  source_updated_at text,
  inventory_fingerprint text,
  primary key (user_id, card_id, snapshot_date)
);

create index if not exists card_value_daily_user_date_idx
  on public.card_value_daily (user_id, snapshot_date desc);

alter table public.card_value_daily enable row level security;
revoke all on public.card_value_daily from anon;
grant select on public.card_value_daily to authenticated;
grant all on public.card_value_daily to service_role;

drop policy if exists card_value_daily_select_own on public.card_value_daily;
create policy card_value_daily_select_own
  on public.card_value_daily for select to authenticated
  using (user_id = auth.uid());

commit;
