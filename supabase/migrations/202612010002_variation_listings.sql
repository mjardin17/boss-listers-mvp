-- 202612010002_variation_listings.sql
-- Variation listings: ONE parent listing with buyer-selectable options (each option its own
-- SKU, price, quantity, photos, attributes). Additive only — every existing product,
-- listing, SKU, inventory count and connection keeps working exactly as before.
--
-- How it fits the existing schema (no second stock engine, no second listing system):
--   * A variation is a normal public.products row (so quantity, set_inventory_count,
--     inventory_events, the 15-minute sync and every count plan already cover it) with a
--     parent link and option fields.
--   * The PARENT is a shell products row (quantity 0, no eBay listing id — the sync skips
--     it) holding the builder config in listing_config: kind "variation", the buying
--     options, draft/published state.
--   * parent_sku points child -> parent. Publishing gives every child the SAME
--     ebay_listing_id — the group-listing machinery from 202612010001 counts each option
--     from its own variation quantity.
--   * status 'draft' (already in the 0001 check constraint) is the draft state; draft rows
--     never have an ebay_listing_id, so the sync ignores them until they are published.
--
-- NOT applied automatically (same convention as 0022 / 202612010001): run this before the
-- first variation draft is saved; everything else works before and after.

alter table public.products
  add column if not exists parent_sku          text,
  add column if not exists variation_name      text,
  add column if not exists variation_attributes jsonb,
  add column if not exists variation_position  integer,
  add column if not exists variation_active    boolean not null default true,
  add column if not exists listing_config      jsonb;

comment on column public.products.parent_sku is
  'For a variation option: the parent shell product''s SKU. Null on regular products and on parent shells.';
comment on column public.products.variation_name is
  'The option name the buyer picks (e.g. "Body Lotion", "Optimus").';
comment on column public.products.variation_attributes is
  'Optional per-option attributes: size, scent, color, style, …';
comment on column public.products.variation_position is
  'Display order of the option inside its parent listing.';
comment on column public.products.variation_active is
  'False = the option is switched off in the builder and is not published as a choice.';
comment on column public.products.listing_config is
  'Builder config on a parent shell: {kind: regular|group|variation, buying: {…}, published: {…}}.';

create index if not exists products_parent_sku_idx
  on public.products (parent_sku)
  where parent_sku is not null;

create index if not exists products_listing_config_gin
  on public.products using gin (listing_config);

-- Card Vault -> inventory link: "List this" on a vault card reuses one product row for the
-- listing, the stock engine and future vault visits.
alter table public.card_vault
  add column if not exists product_sku text;

comment on column public.card_vault.product_sku is
  'The inventory product row this vault card lists (created on first "List this").';
