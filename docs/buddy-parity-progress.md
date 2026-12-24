# Buddy Parity Progress (`JOB-BUDDY-DOES-EVERYTHING`)

Branch: `feat/card-showcase-mode`

## DONE — Step 1: Parity Map & Enforcement Test

- Extended the single Buddy tool registry in `lib/buddy/tools.ts` (no second assistant built):
  - Exported `BUDDY_TOOL_NAMES` (all 31 registered Buddy tools in lockstep with `TOOL_HELP`).
  - Exported `BUDDY_TOOL_ROUTES` and `coveredActionRoutes()` mapping Buddy tools to the action routes they currently cover.
- Added `lib/buddy/parity.js`:
  - Scans every page in `pages/` (64) and `app/` (22) and every action route in `pages/api/` (190) and `app/api/` (26), normalizing Windows paths and detecting mutating HTTP methods.
  - Defines the small, explicit `PARITY_EXEMPTIONS` list (49 non-Buddy routes: external webhooks, browser OAuth callbacks, cron-secret triggers, server-to-server Empire OS / Outpost bridges, public buyer / Stripe checkout endpoints, and Buddy's own chat runtime), each with a concrete `reason`.
  - Tracks the frozen Step-1 `MISSING_ACTION_ROUTES` backlog (156 routes across Steps 2–6 and post-Step-6 backlog) with a hard ceiling (`MAX_MISSING_ACTION_ROUTES = 156`) so it can only shrink as tools land.
- Wrote `docs/buddy-parity.md` listing every page in `pages/` and `app/` (86 total) and every action route in `pages/api/` and `app/api/` (216 total: 11 covered, 49 exempt, 156 `MISSING`), plus read-only GET route counts and the planned burn-down by step.
- Added `scripts/test-buddy-parity.js` and wired it into `package.json` (`npm test`):
  - Enforces that every tool in `BUDDY_TOOL_NAMES` matches `TOOL_HELP` and every route mapping uses a real tool.
  - Enforces that every action route in `pages/api` and `app/api` is covered by a Buddy tool, has a reasoned exemption, or is in the frozen Step-1 backlog.
  - Proves with injected fake routes that any **new** action route lacking a Buddy tool or reasoned exemption **fails** the test, blank exemption reasons **fail**, unknown tool names **fail**, and growing the missing backlog **fails**.
  - Verifies `docs/buddy-parity.md` stays in sync with every page and action route on disk.
- Verified:
  - `node --test scripts/test-buddy-parity.js`: 5/5 passed.
  - `npm run typecheck`: passed with 0 errors.
  - `npm test`: 2135/2135 Node tests + 13/13 Python tests passed.
  - Live routes probed on local Next.js server: `/command` (HTTP 200), `/start` (HTTP 200), `/stock` (HTTP 200), `/buddy-live` (HTTP 200).
  - Secret/PII scan across all Step 1 added/modified files: clean.

## DONE — Lounge Draft to eBay Parity Fix (3 New Buddy Tools)

- Extended the single Buddy tool registry in `lib/buddy/tools.ts` (`BUDDY_TOOL_NAMES` now 34 tools, `BUDDY_TOOL_ROUTES`, `TOOL_HELP`, `runTool`) and wired tenant deps in `lib/buddy/server.ts`, calling the exact same `lib/intake` and `lib/ebaySettings` functions used by the UI routes:
  - `lounge_ebay_preview` -> `/api/intake/ebay-preview`: read-only preview of what eBay will show for one approved Lounge draft (`dryRunEbayDraft` + `previewOf`). Never posts or mutates anything.
  - `ebay_shipping_policy` -> `/api/intake/ebay-shipping`: reads the saved shipping policy choice + available eBay shipping policies (read-only), or validates (`/^[\w-]{1,64}$/`) and saves the chosen `policyId` locally via `saveShippingPolicyId` (eBay is not changed).
  - `propose_lounge_ebay_post` -> `/api/intake/ebay-post`: dry-runs the approved Lounge draft and prepares ONE Confirm card (`action.type === "lounge_ebay_post"`). Never auto-posts, never touches other sites, refuses unapproved/incomplete/already-listed drafts, and keeps Base Set 2 Charizard 4/130 blocked via `lib/listingGuards.js`.
- Added `lounge_ebay_post` confirmation handling in `pages/api/buddy/confirm.ts` calling `postDraftToEbay` with the same `check` verification, `lib/listingGuards.js` block, `commandMode` rejection, and trial gate/record path as `pages/api/intake/ebay-post.ts`. Updated `lib/buddy/brain.ts`, `lib/buddy/turnData.js`, and `components/BuddyBubble.js`.
- Updated `lib/buddy/parity.js` (added `COVERED_READ_ROUTES` and read-route support in `evaluateActionRouteParity`, keeping `MAX_MISSING_ACTION_ROUTES = 156` unchanged), `docs/buddy-parity.md` (218 action routes: 13 covered, 49 exempt, 156 missing; plus tracked read-only `/api/intake/ebay-preview`), and `scripts/test-buddy-parity.js`.
- Added fake-client tests in `tests/buddyLoungeEbay.test.js` covering all three tools, Confirm-card posting (eBay only, no double-post, stale check 409, phone `commandMode` 403), and Base Set 2 Charizard 4/130 blocking.
- Verified:
  - `npm run typecheck`: passed with 0 errors.
  - `npm test`: exit 0 (2145/2145 Node tests + 13/13 Python tests passed).
  - Live routes loaded on local Next.js server: `/command` (HTTP 200), `/start` (HTTP 200), `/stock` (HTTP 200).

## DONE — Step 2 (Items 1–4): Draft Photos, Edits, Hand-Grouped Variations & Draft Approvals

- Extended the single Buddy tool registry in `lib/buddy/tools.ts` (`BUDDY_TOOL_NAMES` now 41 tools, `BUDDY_TOOL_ROUTES`, `TOOL_HELP`, `runTool`), wired tenant deps in `lib/buddy/server.ts`, added Confirm-card execution in `pages/api/buddy/confirm.ts`, and updated `lib/buddy/brain.ts`, `lib/buddy/turnData.js`, `lib/buddy/chatStore.js`, `lib/assistant/phoneCommand.ts`, `components/BuddyBubble.js`, and `components/CommandDesk.js`. All mutating tools wait for the existing Confirm card and call the exact same underlying functions the UI buttons call:
  1. **Add photos to a draft** (`propose_add_draft_photos` -> `/api/intake`, `/api/intake/bulk`, `/api/uploads/image`, `/api/stock`):
     - Proposes adding/uploading photos (via `uploadPublicImage`, `stockActions.act`, `photoChanges`, `addItem`, `updateItem`, `scheduleWorker`, `drainAllQueues`) to a stock draft, an existing Lounge draft, a new Lounge intake item, or bulk Lounge `photoSets`. Enforces JPEG/PNG/WebP <= 8 MB, max 8/9 photos, refuses listed/sold items, and blocks forbidden items.
  2. **Edit title, price, and item specifics** (`draft_ebay_matches`, `propose_draft_edit` -> `/api/stock`, `/api/intake/matches`):
     - `draft_ebay_matches` (read-only): looks up live eBay matches via `ebayMatches`, returning asking prices strictly as suggestions (`askingPriceSuggestion`).
     - `propose_draft_edit`: edits stock drafts (`editableFields` + `stockActions.act`), edits Lounge drafts (title, condition, brand, category, specifics, description, or Joshua's explicitly given price), or copies setup only (title, category, condition, specifics — never photos, seller description, or price) from an eBay match via `ebayItemSetup`. Enforces suggest-never-set pricing (refuses comp/match/AI-sourced prices).
  3. **Group named items by hand into a variation listing** (`variation_drafts_list`, `propose_group_variation`, `propose_variation_draft_edit` -> `/api/intake/combine`, `/api/intake/group-drafts`, `/api/listings/variation-drafts`):
     - `variation_drafts_list` (read-only): lists/inspects Lounge group drafts (`listGroupDrafts`) and stock variation drafts (`listDrafts`, `loadDraft`).
     - `propose_group_variation`: **never auto-groups** (refuses `auto`/`autoGroup`/`all` and `< 2` distinct named items); combines explicitly named Lounge drafts via `combineItems` or saves a private stock variation draft via `saveDraft` (with unpriced options left `null` unless Joshua gave exact prices). Extracted shared `createDraftsDb` into `lib/variationDrafts.js`.
     - `propose_variation_draft_edit`: edits Lounge group drafts (`editGroupTitle`, `removeVariation`, `markSplitToSolo`, `editVariationPrice`, `editVariationLocation`) or deletes unpublished variation drafts (`deleteDraft`, blocked on phone Command).
  4. **Approve a draft** (`propose_approve_draft` -> `/api/stock`, `/api/intake/decide`, `/api/intake/group-drafts`):
     - Proposes approving (or unapproving/archiving/restoring) a stock draft (`stockActions.act`), approving a Lounge group draft (`approveGroupDraft`), or approving a Lounge solo draft (`proposeLoungeAction` / `applyLoungeAction`). Marks private ready/approved status only — never posts live.
- Preserved `lib/listingGuards.js` (Base Set 2 Charizard 4/130 blocked across photo adds, draft edits, variation grouping, and approvals in `tools.ts`, `lounge.ts`, `combine.ts`, `variationDrafts.js`, and `confirm.ts`).
- Burned down 8 `MISSING_ACTION_ROUTES` in `lib/buddy/parity.js` and lowered `MAX_MISSING_ACTION_ROUTES` from `156` to `148` (218 action routes: 21 covered, 49 exempt, 148 missing; Step 2 remaining: 18). Refreshed `docs/buddy-parity.md` and `scripts/test-buddy-parity.js`.
- Added fake-client tests in `tests/buddyDraftTools.test.js` covering all 4 workflows, Confirm-card gating, never auto-group, suggest-never-set pricing, and Base Set 2 Charizard 4/130 blocking.
- Verified:
  - `npm run typecheck`: passed with 0 errors.
  - `npm test`: exit 0 (2153/2153 Node tests + 13/13 Python tests passed).
  - Live routes loaded on local Next.js server: `/command` (HTTP 200), `/start` (HTTP 200), `/stock` (HTTP 200).

## NEXT — Step 2 (Items 5–6): Remaining Lounge and Listing Tools

Extend `lib/buddy/tools.ts` (and `/api/buddy/confirm` where actions go live) for the remaining Step 2 items (preserving `lib/listingGuards.js`, suggest-never-set pricing unless Joshua gives the number, and a single Confirm card for actions changing data or going live):

5. Preview "What eBay will show" for card drafts (`/api/channels/ebay/card-draft-preview`; `/api/intake/ebay-preview` already covered by `lounge_ebay_preview`).
6. Post approved drafts and variation drafts to eBay (aligned with `JOB-DRAFT-TO-EBAY` and `JOB-VARIATIONS-TO-EBAY`, plus remaining Step 2 routes), updating `BUDDY_TOOL_ROUTES`, shrinking `MISSING_ACTION_ROUTES` + `MAX_MISSING_ACTION_ROUTES`, and refreshing `docs/buddy-parity.md`.

### Remaining Steps After Step 2
- **Step 3:** Video and Commercial tools (item video, stock commercial with category/style/banner, roundup of ticked items, approve/decline/schedule video draft, attach video to eBay listing).
- **Step 4:** Photo tools (remove background, pick background, crop & brighten).
- **Step 5:** Account and Key tools (connection status, reconnect a site, add a YouTube channel, open Key Station; Buddy never types or sees passwords).
- **Step 6:** Money and Sync tools (run sync now, sold & stock counts per site, shipping plan, repricing review, weekly mission approve in chat).
- **Step 7 + Upgrade:** Voice read-aloud friendly replies (no code blocks) across all tools, plus a `"What can you do?"` answer generated directly from `lib/buddy/tools.ts`.
