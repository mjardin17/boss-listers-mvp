-- 202612010001_group_listings.sql
-- Group listings: ONE eBay listing covering several products. Every member row points at the
-- same products.ebay_listing_id, so the 15-minute sync counts each member against that one
-- listing (its own choice, or the shared lot).
--
-- 0001 created the column UNIQUE and 0028 keeps relying on that ("the physical column stays
-- unique" — see 202611220002, line 258), so single-item listings are unaffected here: only
-- the UNIQUE constraint on the physical column goes. Membership of a group listing is
-- derived — products sharing one ebay_listing_id — no new column, no second way to count.
--
-- Before this runs: single-item listings and every count sync behave exactly as today; only
-- the final "link members to the new listing" step of posting a group listing is rejected,
-- and the post flow rolls that back and says to apply this file. NOT applied automatically.

alter table public.products
  drop constraint if exists products_ebay_listing_id_key;

-- Same access pattern as before, now with many rows per listing id.
create index if not exists products_ebay_listing_id_idx
  on public.products (ebay_listing_id)
  where ebay_listing_id is not null;
