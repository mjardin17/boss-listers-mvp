# Variation listings: progress

## DONE — Step 5, part 1: read-only eBay preview

- Added **See what eBay will show** to `/stock` for approved, hand-grouped Lounge drafts (`ready` is Joshua's approval) and approved, hand-grouped saved stock variation drafts. Stock parent shells can be approved without pretending they hold stock: their quantity remains 0, while each option keeps its own quantity. The same existing `GET /api/intake/ebay-preview` route supports `groupId` and `parentSku`; solo `id` behavior is unchanged.
- Extended Buddy's existing `lounge_ebay_preview` tool and `TOOL_HELP` for the same previews; Buddy shows the options and plain problems without posting. The Buddy parity ceiling remains `113`.
- The preview shows each active option's name, photo, price and quantity, plus the listing title/brand/category/condition, shipping/returns and plain problems. It shows eBay's one varying aspect (such as Type or Style), 2–250 options and at least one photo per option. Split or switched-off options are identified as not shown to buyers.
- Refuses unapproved groups, automatic groups, already-listed drafts (`ebayListing` or a stock eBay listing ID), mixed brands, and Base Set 2 Charizard 4/130. Hand grouping is explicit; no automatic grouping is introduced. The preview performs no writes and never calls a posting connector.
- Reused `lib/intake/combine.ts`, `lib/intake/groupDrafts.ts`, `lib/intake/ebayDraft.ts`, `lib/variationDrafts.js` and `components/EbayDraftPreview.js`. The solo preview and solo posting flow remain intact.
- Added `tests/variationPreview.test.js` with fake eBay reads only, covering approval/manual gates, option data/rules/problems, same-brand and forbidden-item checks, stock draft round-trip and shell approval, tenant scoping, Buddy, and read-only rendering.

## Verification

- `npm test`: exit 0; 2,188 Node tests and 13 Python tests passed (0 failures; 0 skipped).
- `npm run typecheck`: exit 0. `scripts/test-buddy-parity.js`: 5/5 passed; `MAX_MISSING_ACTION_ROUTES` remains 113.
- `/command`, `/start` and `/stock`: HTTP 200 and rendered in Chromium; `/stock` opened the read-only variation preview and option table without a posting button or browser page errors. Browser API responses were faked; no live eBay call was made.
- Added-line scan: no keys, emails or phone numbers; `git diff --check` clean.

## DONE — Step 5, part 2: one eBay Inventory API group, with per-option stock

- Stock and Buddy can post an approved, hand-grouped Lounge or saved stock draft as **one eBay US Inventory API item group**. The exact preview fingerprint and an explicit Confirm are rechecked before posting; no other site is called. A draft already carrying `ebayListing` is refused; overlapping taps are coalesced, and eBay offer/group lookups recover an already-published group without publishing it again.
- Every active option keeps its own SKU, photos, price and quantity in its Inventory item and offer. All option stock rows share the eBay listing ID and keep their own `last_ebay_quantity`; an existing stock count is never raised, and an option with insufficient stock stops the post. A saved stock parent remains a zero-quantity shell with no eBay listing ID. The existing shared-ID and variation-column migrations remain prerequisites (`202612010001_group_listings.sql` and `202612010002_variation_listings.sql`).
- Stock and Buddy expose read-only live status, whole-group pull-back and one-option price/quantity editing. Pull-back withdraws the whole eBay group; option editing calls eBay before local saves. The stock retry is a separate confirmed local action: it never reposts and can recover a failed option link without resetting the others. Live group split/remove/title and ordinary option price/quantity edits are guarded; Command remains private-only.
- Added `lib/channels/ebayInventoryGroup.js`, `lib/intake/ebayVariationPost.ts`, `pages/api/intake/ebay-variation.ts` and `tests/variationPost.test.js`. The existing solo eBay route still works and also dispatches variation selectors. The Buddy parity and Checker inventories include the new route.

## Part 2 verification

- `npm test`: exit 0; **2,200 Node tests and 13 Python tests passed**, 0 failures or skipped. `npm run typecheck`: exit 0. Buddy parity: 5/5; missing-route ceiling remains **113**. The focused preview/action/parity run passed **27/27**.
- Chromium: `/stock` confirmed preview → post, one-option edit, stock-link retry and whole-group pull-back with faked API responses; `/command` and `/start` rendered with HTTP 200. No browser page errors. No live eBay call was made.
- `git diff --check` passed; added-line scan found no credentials, email addresses or phone numbers.
