# Morning Run

Morning Run reuses the existing seller workflows and stores one tenant-scoped report per local calendar day. Apply `supabase/migrations/202612120003_morning_run.sql` and `supabase/migrations/202612120004_repeat_buyer_outreach.sql` before enabling the scheduled endpoint.

## Schedule and environment

`vercel.json` invokes `/api/cron/morning-run` hourly. The route gates execution to 6:00 a.m. in `MORNING_RUN_TIMEZONE` (defaults to `America/New_York`) so daylight-saving changes do not shift the run. Configure Vercel's `CRON_SECRET` (or `MORNING_RUN_SECRET` for a non-Vercel caller), `PLATFORM_OWNER_TENANT_ID`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and a stable `REPEAT_BUYER_HASH_SECRET` (keep it unchanged to preserve opt-outs and weekly caps). The route rejects unauthenticated calls and the database enforces tenant-scoped reads for Buddy Live.

## Run order

1. Existing safe-auto inventory count sync
2. Profit leak finder (margin, confirmed zero views and possible duplicate listings)
3. Existing stale-inventory price-drop proposals, excluding unsafe cuts
4. Missing-channel drafts for review
5. Draft Pinterest, Facebook, and Instagram content for newly listed items
6. Existing inbox read and reply-draft composer (never sends)
7. Repeat-buyer matching from real order history and newly listed stock (copy-only drafts)
8. Existing sourcing trend finder (never purchases)
9. Existing Connection Keeper snapshot and health check
10. [Ads](ads.md) planning, free promotions and prior-day lessons
11. Existing `morning_money` read/report

Before each configured step (including a retry), Morning Run reloads the recent Buddy lessons and applies recognized step-scoped fixes. For Sourcing Finder, a correction such as `Morning Run sourcing_finder fix: skip source Walmart; use fallback SearXNG` skips that source and ranks the named fallback first; the report records the applied fix. Lessons older than 30 days are ignored. Each step retries once. A final failure is recorded in the durable Morning Run report, saved with Buddy's lesson helper, and forwarded to Buddy Lounge when configured; later steps still run. Price changes and cross-posts remain explicit approval actions. Repeat-buyer drafts require two completed distinct orders and an exact category, brand, or size match on stock listed in the last seven days; they are capped at one queued draft per pseudonymous buyer per Monday-to-Sunday UTC week. Raw-order opt-outs, explicit STOP/unsubscribe inbox messages, and owner-marked opt-outs suppress drafts. Buyer identities are HMAC-pseudonymized with `REPEAT_BUYER_HASH_SECRET` plus the tenant ID. Buddy Live shows one combined report with approval/review links and direct confirmation buttons for supported actions.

## Listing health and Shelfline setup

Apply `supabase/migrations/202612120007_listing_health.sql` after 006. The existing authenticated hourly Vercel GET and manual POST share the same daily report claim. The new checks run after inventory sync and never post, revise, or end a listing during the scan.

* **Shelfline:** `GET /api/empire/overview` with `X-Read-Key` returns `connections.items[]` (`platform`, `label`, `status`, `lastChecked`, `reconnectUrl`) and `connections.counts` keyed by `OK`, `expiring`, `broken`, `missing`. The feed reads only `connection_keeper_status`. Configure `APP_URL` to the public BossListers HTTPS origin for absolute reconnect links. Open these in the signed-in browser, not with a feed key. The Edge schedule supplies app credential checks; owner Morning Run and Buddy health checks add marketplace snapshots. User-scoped social probes refresh when the owner opens Buddy Live. A missing setup key leads to settings rather than an OAuth redirect. A read failure yields `connections.error`, not a healthy status.
* **Margin:** listing price takes precedence over saved stock price. Estimates use `feeCalculator`, cost and net seller shipping. Use `marketplace_listings.seller_shipping_cost` for exact per-unit expense after buyer reimbursement. Otherwise use estimated postage less known flat buyer charges. A missing weight uses the estimator's one-pound assumption. Outpost uses `ADS_FEE_RATE` when set. Check estimates before approving. Only Outpost uses saved price directly; external revisions and duplicate removal require manual review. A single synchronized product across channels is not automatically a duplicate. The finder checks multiple live listings on one marketplace and separate stock records sharing a barcode or identical title and main image across channels.
* **Views:** reconnect eBay once for `sell.analytics.readonly`. The US traffic report checks complete 30-day windows. Other marketplace importers can set `marketplace_listings.views_30d` and `views_as_of` together for the 30 days ending at that timestamp. No inference from missing traffic or lack of sales. Coverage gaps appear in the report.
* **Cross-list gaps:** recommendations use active/posted listings, published Outpost stock, linked eBay IDs and saved approvals. Keep marketplace links and listing statuses current. Recent category sales (Buddy's latest 200 orders within 90 days) and channel-specific category/title matches explain the proposals. One yes covers one destination only. eBay and Facebook catalog approvals use the real poster when cost is known. Where additional details are required, approval saves a draft in Buddy Live for manual completion; it doesn't publish. `morning_listing_posts` blocks repeat attempts. After verifying a failed/uncertain attempt or recording an ended/manual listing, a service administrator can set its state to `closed` to release that destination for a future run. Never release an unverified attempt.
