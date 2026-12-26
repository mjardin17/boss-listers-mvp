# EBAY FIRST — progress

Josh builds listings on eBay itself. BossListers picks up every NEW eBay
listing on the existing scheduled inventory sync and does everything after:
show it, carry it to the other connected sites, make one waiting commercial
video draft, and — only when Josh approves — put that video on the eBay
listing through the existing eBay Media API code. Nothing posts on its own.

## DONE

### Steps 1–2 — detect + carry-over report (this commit)

- `lib/newEbayListings.js` — the first-seen memory:
  - `recordNewEbayListing` records a first-seen listing ONCE per tenant+sku
    (SELECT-then-INSERT, same pattern as the product upsert; the blocked
    Base Set 2 Charizard 4/130 is never recorded).
  - `assessCarryOver` reports, per other site, `got_it` (a
    `marketplace_listings` row exists) / `not_carried` (connected, but no
    automatic copy exists — Outbound sync or Buddy puts it there) /
    `not_connected` / `not_used` (Amazon, Etsy, TikTok Shop), with a plain
    summary sentence.
  - `listNewEbayListings`, `saveCarryOverReport`, `markVideoDraftCreated`
    (the last is used by step 3).
- `lib/inventorySyncService.js` — `syncEbayProducts` now records each
  product row it CREATES via `lib/newEbayListings.js` (best-effort: a
  recording failure warns and never breaks the sync; skipped in dry runs),
  and `runEbayInventorySync` assesses + saves the carry-over report for
  each new listing and returns `newListings` / `newListingsCount`. The
  scheduled path (`lib/stockSyncScheduler.js`, trigger `"scheduled"`) is
  unchanged and picks this up automatically.
- `supabase/migrations/202612290001_new_ebay_listings.sql` — the
  `new_ebay_listings` table (unique tenant+sku). Additive; recording is
  best-effort until it is applied in Supabase.
- `pages/api/inventory/new-ebay-listings.js` — read-only list for the app.
- `pages/command.js` — new section 3 "New from eBay": photo, title, price,
  carry-over summary, and (from step 3) the waiting-draft link.
- Buddy tool `new_ebay_listings` (status, optional exact sku) in
  `lib/buddy/tools.ts`, route covered so parity stays at the cap.
- `scripts/test-ebay-first.js` — fake eBay fetcher/rest only.

## NEXT

### Step 3 — one waiting commercial draft per new listing

- After the carry-over check in `runEbayInventorySync`, for each new
  listing create ONE waiting video draft through the existing
  `lib/videoDraft.js` `createDraft` (real eBay photos + price, tracked
  link via `registerVideoLink`): a stock commercial when a saved style
  matches the item's category (`lib/stockStyleSettings.js` `listStyles` +
  `detectCategory`), otherwise the plain item video. Draft waits in
  `/video-drafts` (status `drafting`, Approve there) — nothing posts.
  Recorded via `markVideoDraftCreated`; skipped when the listing has no
  photo or the item is blocked.

### Step 4 — "Put on eBay listing" on Approve

- The button already exists on approved drafts (`app/video-drafts/page.tsx`
  `ebayListingForApprovedDraft` + `components/EbayListingVideoPanel.js`,
  backed by `lib/ebayListingVideo.js`). Step 3 drafts are single-item eBay
  drafts, so they are eligible the moment Josh approves — verify end to
  end with a fake eBay client, and confirm nothing is ever automatic.

### After implementation

- `npm test` green, `/command`, `/start`, `/stock`, `/video-drafts` load,
  Buddy parity still passes without raising `MAX_MISSING_ACTION_ROUTES`.
