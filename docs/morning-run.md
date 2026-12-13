# Morning Run

Morning Run reuses the existing seller workflows and stores one tenant-scoped report per local calendar day. Apply `supabase/migrations/202612120003_morning_run.sql` and `supabase/migrations/202612120004_repeat_buyer_outreach.sql` before enabling the scheduled endpoint.

## Schedule and environment

`vercel.json` invokes `/api/cron/morning-run` hourly. The route gates execution to 6:00 a.m. in `MORNING_RUN_TIMEZONE` (defaults to `America/New_York`) so daylight-saving changes do not shift the run. Configure Vercel's `CRON_SECRET` (or `MORNING_RUN_SECRET` for a non-Vercel caller), `PLATFORM_OWNER_TENANT_ID`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and a stable `REPEAT_BUYER_HASH_SECRET` (keep it unchanged to preserve opt-outs and weekly caps). The route rejects unauthenticated calls and the database enforces tenant-scoped reads for Buddy Live.

## Run order

1. Existing safe-auto inventory count sync
2. Profit leak finder (margin, confirmed zero views and possible duplicate listings)
3. Existing sourcing trend finder (never purchases)
4. Smart pricing and relist review
5. Missing-channel drafts for review
6. Draft Pinterest, Facebook, and Instagram content for newly listed items
7. Existing inbox read and reply-draft composer (never sends)
8. Shipping saver label plans (estimates only; never buys a label)
9. Bundle offers for eBay interested buyers (sends only on an explicit yes)
10. Repeat-buyer matching from real order history and newly listed stock (copy-only drafts)
11. Existing Connection Keeper snapshot and health check
12. [Ads](ads.md) planning, free promotions and prior-day lessons
13. Weekly profit (Mondays only)
14. Existing `morning_money` read/report

Before each configured step (including a retry), Morning Run reloads the recent Buddy lessons and applies recognized step-scoped fixes. For Sourcing Finder, a correction such as `Morning Run sourcing_finder fix: skip source Walmart; use fallback SearXNG` skips that source and ranks the named fallback first; the report records the applied fix. Lessons older than 30 days are ignored. Each step retries once. A final failure is recorded in the durable Morning Run report, saved with Buddy's lesson helper, and forwarded to Buddy Lounge when configured; later steps still run. Price changes and cross-posts remain explicit approval actions. Repeat-buyer drafts require two completed distinct orders and an exact category, brand, or size match on stock listed in the last seven days; they are capped at one queued draft per pseudonymous buyer per Monday-to-Sunday UTC week. Raw-order opt-outs, explicit STOP/unsubscribe inbox messages, and owner-marked opt-outs suppress drafts. Buyer identities are HMAC-pseudonymized with `REPEAT_BUYER_HASH_SECRET` plus the tenant ID. Buddy Live shows one combined report with approval/review links and direct confirmation buttons for supported actions.

## Listing health and Shelfline setup

Apply `supabase/migrations/202612120007_listing_health.sql` after 006. The existing authenticated hourly Vercel GET and manual POST share the same daily report claim. The new checks run after inventory sync and never post, revise, or end a listing during the scan.

* **Shelfline:** `GET /api/empire/overview` with `X-Read-Key` returns `connections.items[]` (`platform`, `label`, `status`, `lastChecked`, `reconnectUrl`) and `connections.counts` keyed by `OK`, `expiring`, `broken`, `missing`. The feed reads only `connection_keeper_status`. Configure `APP_URL` to the public BossListers HTTPS origin for absolute reconnect links. Open these in the signed-in browser, not with a feed key. The Edge schedule supplies app credential checks; owner Morning Run and Buddy health checks add marketplace snapshots. User-scoped social probes refresh when the owner opens Buddy Live. A missing setup key leads to settings rather than an OAuth redirect. A read failure yields `connections.error`, not a healthy status.
* **Margin:** listing price takes precedence over saved stock price. Estimates use `feeCalculator`, cost and net seller shipping. Use `marketplace_listings.seller_shipping_cost` for exact per-unit expense after buyer reimbursement. Otherwise use estimated postage less known flat buyer charges. A missing weight uses the estimator's one-pound assumption. Outpost uses `ADS_FEE_RATE` when set. Check estimates before approving. Only Outpost uses saved price directly; external revisions and duplicate removal require manual review. A single synchronized product across channels is not automatically a duplicate. The finder checks multiple live listings on one marketplace and separate stock records sharing a barcode or identical title and main image across channels.
* **Views:** reconnect eBay once for `sell.analytics.readonly`. The US traffic report checks complete 30-day windows. Other marketplace importers can set `marketplace_listings.views_30d` and `views_as_of` together for the 30 days ending at that timestamp. No inference from missing traffic or lack of sales. Coverage gaps appear in the report.
* **Cross-list gaps:** recommendations use active/posted listings, published Outpost stock, linked eBay IDs and saved approvals. Keep marketplace links and listing statuses current. Recent category sales (paginated 90-day order history) and channel-specific category/title matches explain the proposals. One yes covers one destination only. eBay and Facebook catalog approvals use the real poster when cost is known. Where additional details are required, approval saves a draft in Buddy Live for manual completion; it doesn't publish. `morning_listing_posts` blocks repeat attempts. After verifying a failed/uncertain attempt or recording an ended/manual listing, a service administrator can set its state to `closed` to release that destination for a future run. Never release an unverified attempt.


## Pricing and relists

Apply `supabase/migrations/202612120008_repricing.sql` after 007. In Buddy Live → **Pricing & relists**, set a minimum net profit as a percentage of the selling price (0–99.99). No default is assumed. The next run uses that floor. Price proposals require a cost, a configured margin and an achievable price. The floor includes re-estimated fees at the new price and net shipping. Check postage and fee estimates before saying yes.

For each live listing with available stock, the daily review uses matched Sourcing Finder sold comps, falling back to the seller’s eBay SoldList and then paid SKU sales. Known delivered sourcing asks get at most 20% weight, never count as sales, and are bounded relative to the anchor. Sell-through is 90-day paid SKU units divided by those units plus current quantity. Strong demand adds 5%; slow 30/60-day stock gets a 4/8% reduction. Ordinary moves are capped at 15% per run; the floor overrides this cap. Unchanged prices are omitted. Missing comps are identified rather than invented.

Keep `marketplace_listings` statuses current. `ended` and `expired` destinations with unreserved stock and no active or in-progress copy get a relist draft instead of a cross-list gap. Matched sales guide the order of existing title words; catalog details are the fallback. Missing cost or floor permits a title-only draft, not a price.

Shelfline: `GET /api/empire/overview` with `X-Read-Key` returns `repricing` with `date`, `marginPct`, `href` and `items[]` (including `id`, `state`, `kind`, `platform`, `sku`, `reason`, `manual`, price fields and, for relists, `newTitle`). After an explicit yes/no, POST `{"id":"<proposal UUID>"}` to `/api/empire/repricing/approve` or `/api/empire/repricing/decline` with a **distinct** `X-Edit-Key`. Keep that key server-side. Buddy Live uses owner confirmation. Decisions apply once to today's stored proposal, not caller-supplied amounts. A changed margin or stale stock requires a new review. Only an Outpost price approval changes the saved price (`applied`). External price edits and relists are approved drafts (`draft`), visible in the daily queue for manual completion, never an automatic marketplace write.

## Monday profit

The `weekly_profit` step stores `weeklyProfit` in Monday's Morning Run and displays it in Buddy Live. The period is the previous Monday through Sunday in `MORNING_RUN_TIMEZONE`, including daylight-saving weeks. It uses paid USD order lines, preferring the sold date, then recognized platform dates, then receipt time. `order_items.unit_cost` is per unit; `seller_fees` and `seller_shipping_cost` are **line totals**, net of buyer shipping. If not supplied, the report labels estimates using current product cost and the existing fee/postage calculator. Missing revenue/cost, currencies other than USD and missing lines are excluded and counted.

Channel, category and best/worst SKU contributions are before ads. Overall profit subtracts tracked spend once. Ads return uses Ads Brain’s attributed margin minus spend; ROI divides this by spend and is unavailable at zero spend. Matched sales use order dates, other ad events use recorded dates. This covers tracked events only, not an all-platform accounting statement.

## Photo listing in Buddy chat

Uploading one photo in the Buddy chat now drafts a complete listing instead of a bare item. The draft carries title, category, condition, the item specifics the model could actually see (brand, color, size, model — never guessed), a description, and per-channel drafts for every connected channel. The price comes from verified eBay sold comps for the recognized title; when pricing_settings has a saved margin, the price never drops below the margin floor computed with the seller’s own cost and the fee/postage calculator (a missing weight keeps the one-pound assumption). A missing cost leaves the floor unchecked and the card asks for it. No verified comps and no cost means no price — nothing is invented.

**One Approve** saves the product with the photo and posts it live to every connected API channel in one confirmation, re-fetching comps and re-checking the floor server-side first; the browser payload is never trusted. Manual channels (Mercari, Poshmark, Pinterest, …) get copy-ready drafts shown in the chat afterwards. The old “save to stock only” button is unchanged for listing-screen workflows. Comps come from the same sold-comps provider as Sourcing Finder; unavailable comps are reported, not simulated.

## Shipping saver

Apply `supabase/migrations/202612120009_shipping_bundles.sql` after 008. The daily step lists paid eBay orders that have not shipped yet and, for each, the cheapest label option among the carriers this account has actually bought labels from. Prices come only from the seller’s real eBay Finances `SHIPPING_LABEL` transactions (120-day lookback) joined to recorded carriers and catalog weights; no published rate tables, no invented rates. The plan shows the weight bucket, every carrier option on record, the buyer-paid shipping when every line ships at a flat catalog rate, the saving against it, and the saving against the most expensive carrier for that weight. Estimates are labeled; orders with unknown weights or no label history are skipped and counted.

Approving a plan only marks it reviewed (`acknowledged`); a decline suppresses re-proposals. **Buddy never buys, prints or uploads a label.** Buy labels in Seller Hub by hand. Reconnect eBay once so the token carries `sell.finance`. Shelfline: `GET /api/empire/overview` with `X-Read-Key` returns `shipping` (`date`, `href`, `items[]` with `id`, `state` and the plan), and `POST /api/empire/shipping/approve` or `/decline` with the distinct `X-Edit-Key` and `{"id":"…"}` decides a stored plan.

## Bundle offers

The daily step asks eBay’s Negotiation API which listings have interested buyers (watched, viewed or cart-abandoned — eBay’s own interest definition). Eligible listings map to stock through `marketplace_listings`, drop any whose cost cannot clear the margin floor even at eBay’s 5% minimum, and group 2+ survivors by category: one bundle per group, up to six per run. The discount is the largest whole percent in eBay’s 5–25% band that keeps every listing’s discounted price at or above the saved margin floor; without a configured margin nothing is drafted. A listing already approved, sent, failed or declined on an earlier day is never re-proposed, so a buyer cannot be offered twice.

Approval performs the real `send_offer_to_interested_buyers` call per listing — eBay sends it to every buyer interested in that listing (buyer names are masked by eBay) with the prepared plain-text message (titles only; no contact details or links, per eBay policy). An eBay failure stores the offer as `failed` with the prepared message and the Seller Hub **Send offers – eligible** page for a manual send. eBay does not expose which buyer watched which item, so per-buyer bundles are not possible; the bundle covers every interested buyer of each included listing. Reconnect eBay once so the token carries `sell.negotiation`. Shelfline: `GET /api/empire/overview` returns `bundles`, and `POST /api/empire/bundles/approve` or `/decline` with the distinct `X-Edit-Key` and `{"id":"…"}` decides a stored offer; approving sends.
