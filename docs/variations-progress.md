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

## NEXT

**Part 2: post as one eBay item group with per-option quantities.**

- Post only after Joshua's Confirm; never post to another site.
- Refuse drafts already carrying `ebayListing` and reuse the preview checks.
- Tie each option's own stock row to the shared eBay listing ID, with that option's own `last_ebay_quantity`.
