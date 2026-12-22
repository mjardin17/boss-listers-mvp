-- 0012_card_vault.sql
-- Per-customer trading-card vault, private card photos, and reel outputs.
-- Intentionally written but NOT applied by this change.

begin;

create table if not exists public.card_vault (
  id                  text primary key default ('card-' || gen_random_uuid()::text),
  user_id             uuid not null references auth.users (id) on delete cascade,
  front_image_path    text,
  back_image_path     text,
  front_cutout_path   text,
  fields              jsonb not null default '{}'::jsonb,
  location            text not null default 'Unassigned',
  on_hand             integer not null default 1 check (on_hand >= 0),
  listed              integer not null default 0 check (listed >= 0 and listed <= on_hand),
  needs_review        boolean not null default true,
  created_at          timestamptz not null default now(),
  price               numeric(12, 2) check (price is null or price >= 0),
  showcase_reel_path  text
);

create index if not exists card_vault_user_created_idx
  on public.card_vault (user_id, created_at desc);

alter table public.card_vault enable row level security;

revoke all on public.card_vault from anon;
grant select, insert, update, delete on public.card_vault to authenticated;
grant all on public.card_vault to service_role;

drop policy if exists card_vault_select_own on public.card_vault;
create policy card_vault_select_own
  on public.card_vault for select to authenticated
  using (user_id = auth.uid());

drop policy if exists card_vault_insert_own on public.card_vault;
create policy card_vault_insert_own
  on public.card_vault for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists card_vault_update_own on public.card_vault;
create policy card_vault_update_own
  on public.card_vault for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists card_vault_delete_own on public.card_vault;
create policy card_vault_delete_own
  on public.card_vault for delete to authenticated
  using (user_id = auth.uid());

-- Store each customer's originals, cutouts, and generated reels in a private
-- bucket whose object names begin with the authenticated user's UUID.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'card-vault',
  'card-vault',
  false,
  52428800,
  array['image/jpeg', 'image/png', 'image/webp', 'video/mp4']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- RLS is enforced even when the app uses the customer's JWT for Storage.
drop policy if exists card_vault_storage_select_own on storage.objects;
create policy card_vault_storage_select_own
  on storage.objects for select to authenticated
  using (
    bucket_id = 'card-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists card_vault_storage_insert_own on storage.objects;
create policy card_vault_storage_insert_own
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'card-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists card_vault_storage_update_own on storage.objects;
create policy card_vault_storage_update_own
  on storage.objects for update to authenticated
  using (
    bucket_id = 'card-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'card-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists card_vault_storage_delete_own on storage.objects;
create policy card_vault_storage_delete_own
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'card-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

commit;
