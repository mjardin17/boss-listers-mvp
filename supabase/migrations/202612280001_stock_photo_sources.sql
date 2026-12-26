-- 202612280001_stock_photo_sources.sql
-- Stock Photo Finder provenance: when Josh picks a free stock photo it
-- becomes photo 1, and its source + licence are stored here as JSONB
-- entries keyed by photo URL ({ url, title, source, licence, licenceUrl,
-- pageUrl, chosenAt }). His own tag/condition photos are never removed.
-- Additive only; the stock queries in lib/supabaseInventory.js fall back
-- to the older column lists until this is applied.

alter table public.products
  add column if not exists photo_sources jsonb not null default '[]'::jsonb;

comment on column public.products.photo_sources is
  'Provenance for stock photos chosen via Find stock photo: source + licence per photo URL.';
