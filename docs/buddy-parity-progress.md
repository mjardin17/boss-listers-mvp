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

## NEXT — Step 2: Remaining Lounge and Listing Tools

Extend `lib/buddy/tools.ts` (and `/api/buddy/confirm` where actions go live) so Buddy can perform the Lounge & Listing workflows using the exact same functions/routes the UI buttons call (preserving `lib/listingGuards.js`, suggest-never-set pricing unless Joshua gives the number, and a single Confirm card only for actions going live on a public site or spending money):

1. Capture or add photos to a draft (`/api/intake`, `/api/intake/bulk`, `/api/uploads/image`, `/api/stock` photo action).
2. Edit title, price, and item specifics on a draft (`/api/stock`, `/api/intake/matches`).
3. Group named items into a variation listing by hand — only when Joshua names the items (`/api/intake/combine`, `/api/intake/group-drafts`, `/api/listings/variation-drafts`).
4. Approve a draft (`/api/stock`, `/api/intake/decide`, `/api/intake/group-drafts`).
5. Preview "What eBay will show" (`/api/intake/ebay-preview`, `/api/channels/ebay/card-draft-preview`).
6. Post approved drafts and variation drafts to eBay (aligned with `JOB-DRAFT-TO-EBAY` and `JOB-VARIATIONS-TO-EBAY`), updating `BUDDY_TOOL_ROUTES`, shrinking `MISSING_ACTION_ROUTES` + `MAX_MISSING_ACTION_ROUTES`, and refreshing `docs/buddy-parity.md`.

### Remaining Steps After Step 2
- **Step 3:** Video and Commercial tools (item video, stock commercial with category/style/banner, roundup of ticked items, approve/decline/schedule video draft, attach video to eBay listing).
- **Step 4:** Photo tools (remove background, pick background, crop & brighten).
- **Step 5:** Account and Key tools (connection status, reconnect a site, add a YouTube channel, open Key Station; Buddy never types or sees passwords).
- **Step 6:** Money and Sync tools (run sync now, sold & stock counts per site, shipping plan, repricing review, weekly mission approve in chat).
- **Step 7 + Upgrade:** Voice read-aloud friendly replies (no code blocks) across all tools, plus a `"What can you do?"` answer generated directly from `lib/buddy/tools.ts`.
