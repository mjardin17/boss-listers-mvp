# BossListers Buddy Parity Map

> **Single assistant rule:** Every Buddy tool lives in `lib/buddy/tools.ts` (`BUDDY_TOOL_NAMES`, `BUDDY_TOOL_ROUTES`, `TOOL_HELP`, `runTool`) and calls the **same** function or API route the app's button calls, with identical guards (`lib/listingGuards.js`, suggest-never-set pricing unless Joshua gave the number, one Confirm card only for actions that go live on a public site or spend money).

Enforced automatically by `scripts/test-buddy-parity.js` (wired into `npm test`). Any **new** action route added to `pages/api` or `app/api` that has neither a Buddy tool in `lib/buddy/tools.ts` nor an explicit reasoned entry in `PARITY_EXEMPTIONS` (`lib/buddy/parity.js`) will **fail** the test.

## Summary

| Surface | Total | Covered by Buddy tool(s) | `open_page` only | Exempt | MISSING |
| --- | ---: | ---: | ---: | ---: | ---: |
| Pages in `pages/` | 64 | 18 | 16 | 10 | 20 |
| Pages in `app/` | 22 | 3 | 0 | 0 | 19 |
| Action routes in `pages/api/` | 199 | 80 | — | 47 | 72 |
| Action routes in `app/api/` | 26 | 5 | — | 3 | 18 |
| **Total action routes** | **225** | **85** | — | **50** | **90** |

- Registered Buddy tools in `lib/buddy/tools.ts` today: **122** (`BUDDY_TOOL_NAMES`; includes round-2 `propose_styleframe_render`, `photo_listing_draft`, `variation_photos_preview`, `analyze_product_photo`, `extract_product_from_photo`, `omni_analyze`, `omni_copywrite`, `reseller_scan`, `omni_ingest_url`, `omni_save_product`, `post_everything_preview`, `propose_post_everything`, `propose_storefront_action`, `manual_listing_package`, `propose_manual_status`, `propose_intake_run`, `propose_inventory_save`, `listings_list`, `propose_listing_save`, `propose_listing_delete`, `card_reel_url`, `propose_card_reel`, `channel_videos_list`, `propose_channel_video_save`, `propose_channel_category_mapping`, `propose_channel_connection_update`, `propose_channel_video_delete`, `commercial_job_status`, `propose_commercial_job`, `lot_create`, `lot_edit`, `lot_preview`, `lot_video_draft`)
- Read-only `GET` API routes (not counted as action routes): **86** in `pages/api/` (including `/api/intake/ebay-preview` -> `lounge_ebay_preview`, `/api/buddy/connection-health` -> `connected_accounts_status`, `/api/signin/sites` -> `signin_checklist`, `/api/orders` -> `orders_list`, `/api/inventory/ebay-sync-status` -> `stock_counts_and_sync_status`, `/api/video-drafts/youtube-channels` -> `video_draft_channel`), **12** in `app/api/` (including `/api/market/shipping` -> `shipping_plan`)
- App Router Empire OS contract rewrites (`app/empire/*/route.js`, outside `app/api/`): **8** mutating bridge endpoints mirroring `/api/empire/*` (`X-Empire-Key` server-to-server only).

### MISSING Action Routes by Planned Step

| Target Step | Missing Action Routes | Focus |
| --- | ---: | --- |
| Step 2 | 0 | Done — Lounge & Listing routes covered except variation posting (excluded while Arena builds it) |
| Step 3 | 9 | Remaining Video Studio, Creator routing/analytics/queue, and commercial routes |
| Step 4 | 0 | Done — remove background / background picker / crop & brighten via `photo_background_remove`; StyleFrame render via `propose_styleframe_render` |
| Step 5 | 10 | Remaining Account/Key/Setup routes (secret-accepting, browser-launch, and setup-guide routes) |
| Step 6 | 8 | Remaining Best Offers, Sell-API eBay sync, CSV cost import, Meta catalog refresh & Post Checker routes |
| Backlog (post-Step 6) | 63 | Card Brain / Vault / Intel, Assistant Inbox, Sourcing, Research, Dropship, Store Return, KDP Exports, Where-to-Post |

---

## 1. Pages in `pages/` (64)

| Page URL | File | Buddy Tool(s) | Coverage Status |
| --- | --- | --- | --- |
| `/ai-settings` | `pages/ai-settings.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/app-customizer` | `pages/app-customizer.js` | MISSING | MISSING |
| `/app-customizer-sales` | `pages/app-customizer-sales.js` | MISSING | MISSING |
| `/assistant` | `pages/assistant.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/bible` | `pages/bible.js` | MISSING | MISSING |
| `/buddy-live` | `pages/buddy-live.js` | `open_page`, `morning_money`, `set_label_cap`, `repricing_suggestions`, `shipping_plan`, `propose_shipping_label` | COVERED (partial — see action routes) |
| `/buddy-memory` | `pages/buddy-memory.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/buy-offer` | `pages/buy-offer.js` | MISSING | MISSING |
| `/capture` | `pages/capture.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/card-scan` | `pages/card-scan.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/card-scanner` | `pages/card-scanner.js` | MISSING | MISSING |
| `/card-vault` | `pages/card-vault.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/cards` | `pages/cards.js` | `open_page`, `card_draft_preview` | COVERED (partial — see action routes) |
| `/channels` | `pages/channels.js` | `open_page`, `connected_accounts_status`, `propose_disconnect_account` | COVERED (partial — see action routes) |
| `/channels/amazon-callback` | `pages/channels/amazon-callback.js` | — | EXEMPT (OAuth browser redirect callback) |
| `/channels/create-listing` | `pages/channels/create-listing.js` | `open_page`, `propose_post`, `crosspost_draft`, `price_check`, `variation_drafts_list`, `propose_group_variation`, `propose_variation_draft_edit` | COVERED (partial — see action routes) |
| `/channels/ebay-callback` | `pages/channels/ebay-callback.js` | — | EXEMPT (OAuth browser redirect callback) |
| `/channels/etsy-callback` | `pages/channels/etsy-callback.js` | — | EXEMPT (OAuth browser redirect callback) |
| `/channels/shopify-callback` | `pages/channels/shopify-callback.js` | — | EXEMPT (OAuth browser redirect callback) |
| `/channels/tiktok-shop-callback` | `pages/channels/tiktok-shop-callback.js` | — | EXEMPT (OAuth browser redirect callback) |
| `/checker` | `pages/checker.js` | `open_page`, `key_keeper_alerts` | COVERED |
| `/command` | `pages/command.js` | `open_page`, `lounge_summary`, `lounge_search`, `lounge_activity`, `propose_lounge_action`, `lounge_ebay_preview`, `ebay_shipping_policy`, `propose_lounge_ebay_post`, `propose_add_draft_photos`, `draft_ebay_matches`, `propose_draft_edit`, `variation_drafts_list`, `propose_group_variation`, `propose_variation_draft_edit`, `propose_approve_draft`, `send_to_lounge` | COVERED (partial — see action routes) |
| `/connected-accounts` | `pages/connected-accounts.js` | `open_page`, `connected_accounts_status`, `signin_checklist`, `reconnect_account`, `pinterest_connect`, `pinterest_boards`, `key_keeper_alerts`, `posting_phone_alerts`, `propose_disconnect_account` | COVERED (partial — passwords/tokens stay in browser) |
| `/costs` | `pages/costs.js` | `open_page`, `sales_profit_summary`, `set_item_cost` | COVERED (partial — CSV import MISSING) |
| `/creator` | `pages/creator.js` | MISSING | MISSING |
| `/demand-factory` | `pages/demand-factory.js` | MISSING | MISSING |
| `/dropship` | `pages/dropship.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/gift-cards` | `pages/gift-cards.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/google-visibility` | `pages/google-visibility.js` | MISSING | MISSING |
| `/history` | `pages/history.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/home` | `pages/home.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/inbox` | `pages/inbox.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/inventory` | `pages/inventory/index.js` | `open_page`, `inventory_summary`, `inventory_search`, `propose_price`, `broken_listings`, `stock_counts_and_sync_status`, `run_stock_sync`, `propose_outbound_stock_sync`, `stock_alerts` | COVERED (partial — see action routes) |
| `/inventory/add-product` | `pages/inventory/add-product.js` | MISSING | MISSING |
| `/item-timeline` | `pages/item-timeline.js` | MISSING | MISSING |
| `/kdp-book-engine` | `pages/kdp-book-engine.js` | `start_book_draft` | PARTIAL (no `open_page`) |
| `/listofa` | `pages/listofa.js` | MISSING | MISSING |
| `/login` | `pages/login.js` | — | EXEMPT (Authentication sign-in screen; Buddy never sees passwords) |
| `/mission` | `pages/mission.js` | `open_page`, `weekly_mission` | COVERED |
| `/my-store` | `pages/my-store.js` | `open_page`, `propose_store_edit`, `propose_store_request`, `propose_daily_photo`, `propose_daily_short`, `make_manual_promo_draft`, `promotion_capabilities` | COVERED (partial — see action routes) |
| `/my-store-attribution` | `pages/my-store-attribution.js` | MISSING | MISSING |
| `/my-store/attribution` | `pages/my-store/attribution.js` | MISSING | MISSING |
| `/omni-lister` | `pages/omni-lister.js` | MISSING | MISSING |
| `/orders` | `pages/orders.js` | `open_page`, `sales_recent`, `morning_money`, `orders_list`, `propose_order_update`, `shipping_status`, `shipping_plan`, `propose_shipping_label` | COVERED |
| `/post` | `pages/post.js` | `open_page`, `propose_post`, `crosspost_draft` | COVERED (partial — see action routes) |
| `/post-checker` | `pages/post-checker.js` | MISSING | MISSING |
| `/privacy` | `pages/privacy.js` | — | EXEMPT (Public static legal document) |
| `/research` | `pages/research.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/set-intelligence` | `pages/set-intelligence.js` | MISSING | MISSING |
| `/setup-guide` | `pages/setup-guide.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/signin` | `pages/signin.js` | `open_page`, `signin_checklist` | COVERED (partial — browser login stays human) |
| `/social` | `pages/social.js` | `open_page`, `propose_daily_photo`, `propose_daily_short`, `short_suggestion`, `promotion_capabilities`, `make_video_draft` | COVERED (partial — see action routes) |
| `/sourcing` | `pages/sourcing.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/start` | `pages/start.js` | MISSING | MISSING |
| `/stock` | `pages/stock.js` | `open_page`, `inventory_summary`, `inventory_search`, `stock_counts_and_sync_status`, `run_stock_sync`, `propose_outbound_stock_sync`, `stock_alerts`, `propose_price`, `set_parcel`, `propose_add_draft_photos`, `propose_draft_edit`, `propose_approve_draft`, `variation_drafts_list`, `propose_group_variation`, `propose_variation_draft_edit`, `lounge_ebay_preview`, `variation_ebay_status`, `propose_variation_ebay_post`, `propose_variation_ebay_pullback`, `propose_variation_ebay_edit`, `propose_variation_ebay_stock_link`, `stock_commercial_options`, `stock_commercial_banner`, `stock_commercial_styles`, `make_video_draft`, `ebay_listing_video`, `propose_ebay_listing_video`, `stale_inventory`, `broken_listings`, `bundle_suggestions`, `price_check`, `ebay_sold_link` | COVERED (partial — see action routes) |
| `/key-station` | `pages/key-station.js` | `open_page`, `key_station` | COVERED (partial — see action routes) |
| `/store-return` | `pages/store-return.js` | MISSING | MISSING |
| `/store-signup` | `pages/store-signup.js` | — | EXEMPT (Public buyer loyalty signup page) |
| `/storefronts` | `pages/storefronts.js` | `open_page`, `propose_post`, `crosspost_draft` | COVERED (partial — see action routes) |
| `/storefronts-all` | `pages/storefronts-all.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/styleframe` | `pages/styleframe.js` | `open_page`, `propose_styleframe_render` | COVERED (partial — see action routes) |
| `/tcgplayer-upload` | `pages/tcgplayer-upload.js` | `open_page` | `open_page` only (action tools MISSING) |
| `/terms` | `pages/terms.js` | — | EXEMPT (Public static legal document) |
| `/tiktok-demo` | `pages/tiktok-demo.js` | — | EXEMPT (Static OAuth app review demo page) |
| `/whatnot/show-prep` | `pages/whatnot/show-prep.js` | MISSING | MISSING |

---

## 2. Pages in `app/` (22)

| Page URL | File | Buddy Tool(s) | Coverage Status |
| --- | --- | --- | --- |
| `/` | `app/page.tsx` | MISSING | MISSING |
| `/aurafit` | `app/aurafit/page.tsx` | MISSING | MISSING |
| `/card-brain` | `app/card-brain/page.tsx` | MISSING | MISSING |
| `/dashboard` | `app/dashboard/page.tsx` | MISSING | MISSING |
| `/dashboard/analytics` | `app/dashboard/analytics/page.tsx` | MISSING | MISSING |
| `/dashboard/command-center` | `app/dashboard/command-center/page.tsx` | MISSING | MISSING |
| `/dashboard/execution` | `app/dashboard/execution/page.tsx` | MISSING | MISSING |
| `/dashboard/inventory` | `app/dashboard/inventory/page.tsx` | MISSING | MISSING |
| `/dashboard/listings` | `app/dashboard/listings/page.tsx` | MISSING | MISSING |
| `/dashboard/opportunities` | `app/dashboard/opportunities/page.tsx` | MISSING | MISSING |
| `/dashboard/publishing` | `app/dashboard/publishing/page.tsx` | MISSING | MISSING |
| `/dashboard/risks` | `app/dashboard/risks/page.tsx` | MISSING | MISSING |
| `/dashboard/sourcing` | `app/dashboard/sourcing/page.tsx` | MISSING | MISSING |
| `/keyword-research` | `app/keyword-research/page.tsx` | MISSING | MISSING |
| `/keyword-research/council` | `app/keyword-research/council/page.tsx` | MISSING | MISSING |
| `/keyword-research/niches` | `app/keyword-research/niches/page.tsx` | MISSING | MISSING |
| `/keyword-research/saved` | `app/keyword-research/saved/page.tsx` | MISSING | MISSING |
| `/upload` | `app/upload/page.tsx` | MISSING | MISSING |
| `/video-calendar` | `app/video-calendar/page.tsx` | `open_page`, `video_calendar`, `video_draft_manage` | COVERED |
| `/video-drafts` | `app/video-drafts/page.tsx` | `open_page`, `video_drafts_list`, `video_draft_manage`, `video_draft_channel`, `make_video_draft`, `lot_video_draft`, `propose_send_video_to_shelfline`, `propose_video_draft_to_ebay` | COVERED |
| `/video-scoreboard` | `app/video-scoreboard/page.tsx` | `open_page`, `video_suggestions` | COVERED (partial — see action routes) |
| `/video-studio` | `app/video-studio/page.tsx` | MISSING | MISSING |

---

## 3. Action Routes in `pages/api/` (193)

| Action Route | Methods | File | Buddy Tool / Status |
| --- | --- | --- | --- |
| `/api/ads-webhook` | POST | `pages/api/ads-webhook.js` | EXEMPT (webhook): Signed external store attribution webhook; machine-to-machine only. |
| `/api/app-customizer/build` | POST | `pages/api/app-customizer/build.js` | MISSING (Backlog) — Build a customized app copy. |
| `/api/app-customizer/checkout` | POST | `pages/api/app-customizer/checkout.js` | EXEMPT (checkout-public): Stripe subscription checkout; Buddy never enters payment or card details. |
| `/api/app-customizer/report-error` | POST | `pages/api/app-customizer/report-error.js` | EXEMPT (s2s-bridge): Machine-to-machine error telemetry from deployed copies (x-copy-report-token). |
| `/api/app-customizer/styles` | GET, POST | `pages/api/app-customizer/styles.js` | MISSING (Backlog) — Save App Customizer style preset. |
| `/api/app-customizer/webhook` | POST | `pages/api/app-customizer/webhook.js` | EXEMPT (webhook): External Stripe webhook for App Customizer; machine-to-machine only. |
| `/api/assistant/conversation` | POST | `pages/api/assistant/conversation.ts` | MISSING (Backlog) — Update Jardins Assistant buyer conversation state. |
| `/api/assistant/decision` | POST | `pages/api/assistant/decision.ts` | MISSING (Backlog) — Approve/decline a Jardins Assistant buyer reply draft. |
| `/api/assistant/draft` | POST | `pages/api/assistant/draft.ts` | MISSING (Backlog) — Generate a Jardins Assistant buyer reply draft. |
| `/api/assistant/promises` | GET, POST | `pages/api/assistant/promises.ts` | MISSING (Backlog) — Create or resolve a buyer promise. |
| `/api/assistant/settings` | GET, POST | `pages/api/assistant/settings.ts` | MISSING (Backlog) — Update Jardins Assistant voice/reply settings. |
| `/api/buddy/ads` | GET, POST | `pages/api/buddy/ads.js` | `propose_daily_photo` |
| `/api/buddy/browser` | GET, POST | `pages/api/buddy/browser.js` | MISSING (Backlog) — Run/manage Buddy saved browser skills. |
| `/api/buddy/builders` | GET, POST | `pages/api/buddy/builders.js` | MISSING (Backlog) — Partial: open/send works in chat.ts; create/delete saved builder chats missing. |
| `/api/buddy/chat` | POST | `pages/api/buddy/chat.ts` | EXEMPT (buddy-runtime): Buddy chat runtime entry point itself (dispatches lib/buddy/tools.ts). |
| `/api/buddy/confirm` | POST | `pages/api/buddy/confirm.ts` | EXEMPT (buddy-runtime): Buddy Confirm-card execution runtime itself. |
| `/api/buddy/history` | GET, POST, DELETE | `pages/api/buddy/history.ts` | EXEMPT (buddy-runtime): Internal Buddy chat history persistence used by the chat UI. |
| `/api/buddy/lessons` | GET, POST | `pages/api/buddy/lessons.ts` | EXEMPT (buddy-runtime): Internal Buddy correction-lesson store written automatically by chat. |
| `/api/buddy/memory` | GET, POST, DELETE | `pages/api/buddy/memory.js` | EXEMPT (buddy-runtime): Internal Buddy memory store read and written automatically by chat. |
| `/api/buddy/offers` | GET, POST | `pages/api/buddy/offers.js` | MISSING (Step 6) — Create or toggle Best Offer auto-responder rules. |
| `/api/buddy/photo` | POST | `pages/api/buddy/photo.ts` | `photo_listing_draft` — same free-first read (paid only when Buddy paid buddies are enabled) with a comps-backed listing preview; nothing saved or posted. |
| `/api/buddy/social-check` | GET, POST | `pages/api/buddy/social-check.js` | `social_account_checks`, `posting_phone_alerts` |
| `/api/buddy/connection-keys` | GET, POST | `pages/api/buddy/connection-keys.js` | `connection_keys` |
| `/api/buddy/repeat-buyer-preference` | POST | `pages/api/buddy/repeat-buyer-preference.ts` | MISSING (Backlog) — Mark a repeat buyer as opted out. |
| `/api/buddy/repricing` | GET, POST | `pages/api/buddy/repricing.js` | `repricing_suggestions` |
| `/api/buddy/variation` | POST | `pages/api/buddy/variation.ts` | `variation_photos_preview` — free-providers-only chunk analysis, grouping and edits into a private preview; nothing saved or posted. |
| `/api/card-batch` | GET, POST | `pages/api/card-batch/index.ts` | MISSING (Backlog) — Upload a batch of scanned trading cards. |
| `/api/card-batch/[id]` | PATCH | `pages/api/card-batch/[id].ts` | MISSING (Backlog) — Edit a scanned card review row. |
| `/api/card-batch/identify` | POST | `pages/api/card-batch/identify.ts` | MISSING (Backlog) — Identify scanned card crops via catalogs. |
| `/api/card-brain/actions` | POST | `pages/api/card-brain/actions.ts` | MISSING (Backlog) — Execute a Card Brain batch action. |
| `/api/card-brain/corrections` | POST, PATCH, DELETE | `pages/api/card-brain/corrections.ts` | MISSING (Backlog) — Add, edit, or delete Card Brain identification corrections. |
| `/api/card-brain/graded-finder` | GET, POST, PUT | `pages/api/card-brain/graded-finder.js` | MISSING (Backlog) — Run or configure Card Brain 'Worth grading?' finder. |
| `/api/card-intel/buy-offer-intake` | POST | `pages/api/card-intel/buy-offer-intake.ts` | MISSING (Backlog) — Ingest cards into buy-offer calculator. |
| `/api/card-intel/buy-offers` | GET, POST, PATCH, DELETE | `pages/api/card-intel/buy-offers.ts` | MISSING (Backlog) — Create, update, or delete card buy offers. |
| `/api/card-intel/manual-prices` | GET, POST | `pages/api/card-intel/manual-prices.ts` | MISSING (Backlog) — Save manual card price overrides. |
| `/api/card-intel/price-check` | POST | `pages/api/card-intel/price-check.ts` | MISSING (Backlog) — Run card-specific comps price check. |
| `/api/card-intel/pull-rates` | GET, POST | `pages/api/card-intel/pull-rates.ts` | MISSING (Backlog) — Add or look up set pull rates. |
| `/api/card-intel/rules` | GET, PUT | `pages/api/card-intel/rules.ts` | MISSING (Backlog) — Update card intel buying/pricing rules. |
| `/api/card-intel/set-lookup` | POST | `pages/api/card-intel/set-lookup.ts` | MISSING (Backlog) — Look up trading card set intelligence. |
| `/api/card-vault` | GET, POST | `pages/api/card-vault/index.js` | MISSING (Backlog) — Add a card to Card Vault. |
| `/api/card-vault/[id]/list-this` | POST | `pages/api/card-vault/[id]/list-this.js` | MISSING (Backlog) — Create a listing draft from a vaulted card. |
| `/api/card-vault/[id]/reel` | GET, POST | `pages/api/card-vault/[id]/reel.js` | `card_reel_url` (signed 1h download URL; read-only) and `propose_card_reel` (Confirm card; 3 renders per hour; previous reel untouched) — shared `lib/cardReel.js`. |
| `/api/card-vault/value` | GET, POST | `pages/api/card-vault/value.js` | MISSING (Backlog) — Refresh Card Vault valuation. |
| `/api/channel-videos` | GET, PUT | `pages/api/channel-videos/index.js` | `channel_videos_list` (read-only), `propose_channel_video_save`, `propose_channel_category_mapping`, `propose_channel_connection_update`, `propose_channel_video_delete` — Confirm cards required; owner-only (platform-wide settings, stricter than the page); previous config/mapping returned for undo. |
| `/api/channels/amazon/callback` | POST | `pages/api/channels/amazon/callback.js` | EXEMPT (oauth-callback): Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/amazon/disconnect` | POST | `pages/api/channels/amazon/disconnect.js` | `propose_disconnect_account` |
| `/api/channels/bonanza/create-listing` | POST | `pages/api/channels/bonanza/create-listing.js` | `propose_post` |
| `/api/channels/bonanza/fetch-token` | POST | `pages/api/channels/bonanza/fetch-token.js` | MISSING (Step 5) — Start Bonanza account connection (returns auth URL, never exposes token). |
| `/api/channels/ebay/account-deletion` | GET, POST | `pages/api/channels/ebay/account-deletion.js` | EXEMPT (webhook): eBay Marketplace Account Deletion compliance webhook; external callback only. |
| `/api/channels/ebay/best-offers` | GET, POST | `pages/api/channels/ebay/best-offers.js` | MISSING (Step 6) — Respond to pending eBay Best Offers. |
| `/api/channels/ebay/callback` | POST | `pages/api/channels/ebay/callback.js` | EXEMPT (oauth-callback): Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/ebay/card-draft-preview` | POST | `pages/api/channels/ebay/card-draft-preview.js` | `card_draft_preview` |
| `/api/channels/ebay/create-listing` | POST | `pages/api/channels/ebay/create-listing.js` | `propose_post` |
| `/api/channels/ebay/disconnect` | POST | `pages/api/channels/ebay/disconnect.js` | `propose_disconnect_account` |
| `/api/channels/ebay/listing-video` | GET, POST | `pages/api/channels/ebay/listing-video.js` | `ebay_listing_video`, `propose_ebay_listing_video`, `propose_video_draft_to_ebay` |
| `/api/channels/ebay/listing-video-upload` | POST | `pages/api/channels/ebay/listing-video-upload.js` | EXEMPT (local-file-multipart): owner-only multipart upload of a local video file (up to 350 MB); a chat tool cannot receive the file and the route posts nothing — use the eBay listing video page. |
| `/api/channels/ebay/sync` | GET, POST | `pages/api/channels/ebay/sync.js` | MISSING (Step 6) — Run eBay inventory/order sync now. |
| `/api/channels/etsy/callback` | POST | `pages/api/channels/etsy/callback.js` | EXEMPT (oauth-callback): Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/etsy/create-listing` | POST | `pages/api/channels/etsy/create-listing.js` | `propose_post`, `crosspost_draft` |
| `/api/channels/etsy/disconnect` | POST | `pages/api/channels/etsy/disconnect.js` | `propose_disconnect_account` |
| `/api/channels/facebook/create-listing` | POST | `pages/api/channels/facebook/create-listing.js` | `propose_post`, `crosspost_draft` |
| `/api/channels/facebook/test` | POST | `pages/api/channels/facebook/test.js` | `connected_accounts_status` |
| `/api/channels/manual-package` | POST | `pages/api/channels/manual-package.js` | `manual_listing_package` — shared `lib/channels/manualPackage.js` builder with the same blocked-item guard; copy-paste packages for manual marketplaces; nothing posted or saved; CSV download stays on the page. |
| `/api/channels/manual-status` | POST | `pages/api/channels/manual-status.js` | `propose_manual_status` — Confirm card required; upserts the marketplace_listings tracking row only (nothing posted); previous status/URL returned in the reply for a one-card undo. |
| `/api/channels/payhip/webhook` | POST | `pages/api/channels/payhip/webhook.js` | EXEMPT (webhook): External Payhip sale webhook; machine-to-machine only. |
| `/api/channels/pinterest/boards` | GET, POST, PATCH | `pages/api/channels/pinterest/boards.js` | `pinterest_boards` |
| `/api/channels/pinterest/connect` | GET | `pages/api/channels/pinterest/connect.js` | `pinterest_connect` — browser sign-in link only; no codes or secrets in chat. |
| `/api/channels/pinterest/callback` | GET | `pages/api/channels/pinterest/callback.js` | `pinterest_connect` — tenant-bound browser OAuth completion; no codes or secrets in chat. |
| `/api/channels/pinterest/status` | GET | `pages/api/channels/pinterest/status.js` | `connected_accounts_status` — read-only login and saved board status. |
| `/api/channels/pinterest/disconnect` | POST | `pages/api/channels/pinterest/disconnect.js` | `propose_disconnect_account` |
| `/api/channels/shopify/callback` | POST | `pages/api/channels/shopify/callback.js` | EXEMPT (oauth-callback): Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/shopify/disconnect` | POST | `pages/api/channels/shopify/disconnect.js` | `propose_disconnect_account` |
| `/api/channels/test` | POST | `pages/api/channels/test.js` | `connected_accounts_status` |
| `/api/channels/tiktok-shop/callback` | POST | `pages/api/channels/tiktok-shop/callback.js` | EXEMPT (oauth-callback): Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/tiktok-shop/disconnect` | POST | `pages/api/channels/tiktok-shop/disconnect.js` | `propose_disconnect_account` |
| `/api/channels/whatnot/connect` | POST | `pages/api/channels/whatnot/connect.js` | MISSING (Step 5) — Connect Whatnot account via personal access token (tokens stay on /connected-accounts, never in chat). |
| `/api/channels/whatnot/create-listing` | POST | `pages/api/channels/whatnot/create-listing.js` | `propose_post`, `crosspost_draft` |
| `/api/channels/whatnot/disconnect` | POST | `pages/api/channels/whatnot/disconnect.js` | `propose_disconnect_account` |
| `/api/channels/whatnot/settings` | POST | `pages/api/channels/whatnot/settings.js` | MISSING (Step 5) — Update non-secret Whatnot draft defaults. |
| `/api/checker` | GET, POST | `pages/api/checker.ts` | `key_keeper_alerts` |
| `/api/costs` | GET, POST | `pages/api/costs.js` | `sales_profit_summary`, `set_item_cost` |
| `/api/costs/import` | POST | `pages/api/costs/import.js` | MISSING (Step 6) — Import costs CSV. |
| `/api/costs/profit` | GET, POST | `pages/api/costs/profit.js` | `sales_profit_summary` |
| `/api/creator-analytics` | GET, POST | `pages/api/creator-analytics.js` | MISSING (Step 3) — Record/refresh creator video analytics. |
| `/api/creator-publish-queue` | GET, POST | `pages/api/creator-publish-queue.js` | MISSING (Step 3) — Queue, approve, or schedule creator publish items. |
| `/api/creator-routing` | GET, POST | `pages/api/creator-routing.js` | MISSING (Step 3) — Configure creator channel routing rules. |
| `/api/cron/checker` | GET, POST | `pages/api/cron/checker.ts` | EXEMPT (cron): Scheduled cron trigger (cron-secret gated); user-facing check is /api/checker. |
| `/api/cron/launch-check` | POST | `pages/api/cron/launch-check.js` | EXEMPT (cron): Scheduled cron trigger (cron-secret gated); machine-only health job. |
| `/api/cron/morning-run` | GET, POST | `pages/api/cron/morning-run.ts` | EXEMPT (cron): Scheduled daily cron trigger (cron-secret gated); individual tasks have user-facing routes. |
| `/api/cron/post-check` | POST | `pages/api/cron/post-check.js` | EXEMPT (cron): Scheduled cron trigger (cron-secret gated); user-facing route is /api/post-check/run. |
| `/api/cron/signin-watcher` | POST | `pages/api/cron/signin-watcher.js` | EXEMPT (cron): Scheduled cron trigger (cron-secret gated); user-facing route is /api/signin/check-all. |
| `/api/cron/social-connections` | POST | `pages/api/cron/social-connections.js` | EXEMPT (cron): Scheduled cron trigger (cron-secret gated); user-facing social status lives under /api/social/*. |
| `/api/cron/stock-sync` | POST | `pages/api/cron/stock-sync.js` | EXEMPT (cron): Scheduled cron trigger (cron-secret gated); user-facing sync lives under /api/inventory/sync-*. |
| `/api/cron/store-return` | POST | `pages/api/cron/store-return.js` | EXEMPT (cron): Scheduled cron trigger (cron-secret gated); machine-only background job. |
| `/api/cron/weekly-video-calendar` | POST | `pages/api/cron/weekly-video-calendar.js` | EXEMPT (cron): Scheduled Monday cron trigger (cron-secret gated); user-facing route is /api/video-calendar. |
| `/api/demand-factory` | GET, POST | `pages/api/demand-factory/index.js` | MISSING (Backlog) — Run Demand Factory signal job. |
| `/api/dropship/cron` | POST | `pages/api/dropship/cron.js` | EXEMPT (cron): Scheduled dropship monitor cron trigger (cron-secret gated); user-facing route is /api/dropship/monitor. |
| `/api/dropship/find` | POST | `pages/api/dropship/find.js` | MISSING (Backlog) — Search dropship candidate products. |
| `/api/dropship/import` | POST | `pages/api/dropship/import.js` | MISSING (Backlog) — Import a dropship product draft. |
| `/api/dropship/monitor` | GET, POST | `pages/api/dropship/monitor.js` | MISSING (Backlog) — Run dropship price/stock monitor. |
| `/api/dropship/orders` | GET, POST | `pages/api/dropship/orders.js` | MISSING (Backlog) — Update dropship order status. |
| `/api/empire/ads/[decision]` | POST | `pages/api/empire/ads/[decision].js` | EXEMPT (s2s-bridge): Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/ads. |
| `/api/empire/books/draft` | POST | `pages/api/empire/books/draft.js` | EXEMPT (s2s-bridge): Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/kdp/book-draft. |
| `/api/empire/builders` | GET, POST | `pages/api/empire/builders.js` | EXEMPT (s2s-bridge): Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/builders. |
| `/api/empire/bundles/[decision]` | POST | `pages/api/empire/bundles/[decision].js` | EXEMPT (s2s-bridge): Server-to-server Empire OS bridge (X-Empire-Key); BossListers confirmation runs via /api/buddy/confirm. |
| `/api/empire/event` | GET, POST | `pages/api/empire/event.js` | EXEMPT (s2s-bridge): Server-to-server Empire OS event ingest (X-Empire-Key); machine-to-machine only. |
| `/api/empire/item-edit` | POST | `pages/api/empire/item-edit.js` | EXEMPT (s2s-bridge): Server-to-server Shelfline item-edit bridge (X-Empire-Key); BossListers route is /api/stock. |
| `/api/empire/messages/[decision]` | POST | `pages/api/empire/messages/[decision].js` | EXEMPT (s2s-bridge): Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/assistant/decision. |
| `/api/empire/repricing/[decision]` | POST | `pages/api/empire/repricing/[decision].js` | EXEMPT (s2s-bridge): Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/repricing. |
| `/api/empire/shipping/[decision]` | POST | `pages/api/empire/shipping/[decision].js` | EXEMPT (s2s-bridge): Server-to-server Empire OS bridge (X-Empire-Key); BossListers confirmation runs via /api/buddy/confirm. |
| `/api/empire/stock/add` | POST | `pages/api/empire/stock/add.js` | EXEMPT (s2s-bridge): Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/stock. |
| `/api/intake` | GET, POST | `pages/api/intake/index.ts` | `propose_add_draft_photos` |
| `/api/intake/bulk` | POST | `pages/api/intake/bulk.ts` | `propose_add_draft_photos` |
| `/api/intake/combine` | POST | `pages/api/intake/combine.ts` | `propose_group_variation` |
| `/api/intake/decide` | POST | `pages/api/intake/decide.ts` | `propose_lounge_action`, `propose_approve_draft` |
| `/api/intake/ebay-post` | POST | `pages/api/intake/ebay-post.ts` | `propose_lounge_ebay_post`, `propose_variation_ebay_post` (variation groupId/parentSku also routes here) |
| `/api/intake/ebay-shipping` | POST | `pages/api/intake/ebay-shipping.ts` | `ebay_shipping_policy` |
| `/api/intake/ebay-variation` | GET, POST | `pages/api/intake/ebay-variation.ts` | `variation_ebay_status`, `propose_variation_ebay_post`, `propose_variation_ebay_pullback`, `propose_variation_ebay_edit`, `propose_variation_ebay_stock_link` — eBay-only Inventory API group and options; POST requires Confirm. |
| `/api/intake/group-drafts` | GET, POST | `pages/api/intake/group-drafts.ts` | `variation_drafts_list`, `propose_variation_draft_edit`, `propose_approve_draft` |
| `/api/intake/matches` | GET, POST | `pages/api/intake/matches.ts` | `draft_ebay_matches`, `propose_draft_edit` |
| `/api/lots` | GET | `pages/api/lots/index.js` | Read-only list of the tenant's private lot drafts — the /command Lots section. |
| `/api/lots/preview` | POST | `pages/api/lots/preview.js` | `lot_preview` — read-only dry run through the existing eBay group-listing validator and preview (`validateGroup` + `previewGroupPost`); tenant-scoped stock reads; blocked items refused; the raw eBay payload never leaves the server; nothing is posted. |
| `/api/intake/run` | POST | `pages/api/intake/run.ts` | `propose_intake_run` — Confirm card required; advances queued Lounge items (free models; paid only when the Lounge allows); shares the page’s intake-run max-30 budget; drafts only. |
| `/api/inventory` | GET, POST | `pages/api/inventory.js` | `propose_inventory_save` — Confirm card required (POST branch); unpublished draft via `publishToInventory`; blocked items refused; previous row returned in the reply. GET branch covered by existing read tools. |
| `/api/inventory/analyze-product-image` | POST | `pages/api/inventory/analyze-product-image.js` | `analyze_product_photo` — shared `lib/productImageAnalysis.js`; session + shared ai-analyze budget; paid Anthropic only when paid buddies are enabled; read-only. |
| `/api/inventory/ebay-webhook` | GET, POST | `pages/api/inventory/ebay-webhook.js` | EXEMPT (webhook): External eBay notification webhook; machine-to-machine only. |
| `/api/inventory/post-to-platforms` | POST | `pages/api/inventory/post-to-platforms.js` | `propose_post`, `crosspost_draft` |
| `/api/inventory/sync-ebay` | POST | `pages/api/inventory/sync-ebay.js` | `run_stock_sync` |
| `/api/inventory/sync-facebook` | POST | `pages/api/inventory/sync-facebook.js` | `propose_outbound_stock_sync` |
| `/api/inventory/sync-instagram` | POST | `pages/api/inventory/sync-instagram.js` | `propose_outbound_stock_sync` |
| `/api/inventory/sync-shopify` | POST | `pages/api/inventory/sync-shopify.js` | `run_stock_sync` |
| `/api/inventory/sync-shopify-outbound` | POST | `pages/api/inventory/sync-shopify-outbound.js` | `propose_outbound_stock_sync` |
| `/api/item-timeline/pinterest` | POST | `pages/api/item-timeline/pinterest.js` | MISSING (Backlog) — Choose Pinterest board and authorize item timeline step. |
| `/api/item-timeline/retry` | POST | `pages/api/item-timeline/retry.js` | MISSING (Backlog) — Retry a failed Item Follower timeline step. |
| `/api/kdp/book-draft` | POST | `pages/api/kdp/book-draft.ts` | `start_book_draft` |
| `/api/keyword-funnel` | GET, POST | `pages/api/keyword-funnel.js` | MISSING (Backlog) — Run/save keyword funnel analysis. |
| `/api/listings/variation-drafts` | GET, POST, DELETE | `pages/api/listings/variation-drafts.js` | `variation_drafts_list`, `propose_group_variation`, `propose_variation_draft_edit` |
| `/api/listofa/tools` | POST | `pages/api/listofa/tools.js` | MISSING (Backlog) — Run Listofa helper tools. |
| `/api/meta/catalog-refresh` | POST | `pages/api/meta/catalog-refresh.js` | MISSING (Step 6) — Refresh Meta commerce catalog. |
| `/api/mission` | GET, POST | `pages/api/mission/index.js` | `weekly_mission` |
| `/api/my-store` | GET, POST | `pages/api/my-store.js` | `propose_store_edit`, `propose_store_request` |
| `/api/omni-lister/analyze` | POST | `pages/api/omni-lister/analyze.js` | `omni_analyze` — shared universal free-first analyzer (local Ollama, then OpenRouter, then Anthropic only when the server key is set); Buddy shares the page’s ai-analyze budget; read-only. |
| `/api/omni-lister/commercial-sites` | POST | `pages/api/omni-lister/commercial-sites.js` | MISSING (Step 3) — Render per-site local product commercials. |
| `/api/omni-lister/copywrite` | POST | `pages/api/omni-lister/copywrite.js` | `omni_copywrite` — shared AIDA ad-copy + 5-scene commercial mission (OpenAI/OpenRouter, free template fallback); Buddy shares the page’s ai-copywrite budget; read-only. |
| `/api/omni-lister/cut-commercials` | POST | `pages/api/omni-lister/cut-commercials.js` | MISSING (Step 3) — Cut/edit item or roundup commercials. |
| `/api/omni-lister/ingest-url` | POST | `pages/api/omni-lister/ingest-url.js` | `omni_ingest_url` — shared SSRF-guarded https ingest (never downloads images); shares the page’s ingest-url max-20 budget; read-only. |
| `/api/omni-lister/remove-bg` | POST | `pages/api/omni-lister/remove-bg.js` | `photo_background_remove` — free local cutout, optional generated background and crop/rotate/brightness/contrast edit; the original photo is never altered. |
| `/api/omni-lister/save` | POST | `pages/api/omni-lister/save.js` | `omni_save_product` — shared `lib/omniSave.js`; unpublished inventory row; Confirm card required; previous row returned in the reply so it can be put back; blocked items refused. |
| `/api/omni-lister/styleframe` | GET, POST | `pages/api/omni-lister/styleframe.js` | `propose_styleframe_render` — GET lists the six presets; render waits for one Confirm card and replaces only that preset’s previous keyframes (original photo and cutout untouched). |
| `/api/orders/[id]` | GET, PATCH | `pages/api/orders/[id].js` | `orders_list`, `propose_order_update` |
| `/api/outpost/checkout` | POST | `pages/api/outpost/checkout.js` | EXEMPT (checkout-public): Public guest buyer Stripe checkout on Jardins Outpost; customer-facing only. |
| `/api/outpost/webhook` | POST | `pages/api/outpost/webhook.js` | EXEMPT (webhook): External Stripe webhook for Jardins Outpost; machine-to-machine only. |
| `/api/post-check/retry` | POST | `pages/api/post-check/retry.js` | MISSING (Step 6) — Retry a failed marketplace post from Post Checker. |
| `/api/post-check/run` | POST | `pages/api/post-check/run.js` | MISSING (Step 6) — Run Post Checker audit across channels. |
| `/api/post-everything` | POST | `pages/api/post-everything.js` | `post_everything_preview` (dry run, every marketplace reports skipped; shares the post-everything max-10 budget) and `propose_post_everything` (Confirm card; live posts only after approval; blocked items refused) — shared `lib/postEverything.js`. |
| `/api/research/card` | POST | `pages/api/research/card.js` | MISSING (Backlog) — Run trading card research lookup. |
| `/api/research/draft` | POST | `pages/api/research/draft.js` | MISSING (Backlog) — Turn research result into a draft. |
| `/api/research/market` | GET, POST | `pages/api/research/market.js` | MISSING (Backlog) — Run market research scan. |
| `/api/research/run` | GET, POST | `pages/api/research/run.js` | MISSING (Backlog) — Run product research job. |
| `/api/research/sellability` | POST | `pages/api/research/sellability.js` | MISSING (Backlog) — Score item sellability. |
| `/api/setup/auto-sync` | POST | `pages/api/setup/auto-sync.js` | MISSING (Step 5) — Toggle automatic inventory sync setting. |
| `/api/setup/first-sync` | POST | `pages/api/setup/first-sync.js` | MISSING (Step 5) — Run initial onboarding sync. |
| `/api/setup/help` | POST | `pages/api/setup/help.js` | MISSING (Step 5) — Ask setup guide helper. |
| `/api/setup/progress` | POST | `pages/api/setup/progress.js` | MISSING (Step 5) — Record setup checklist progress. |
| `/api/shelfline/drafts` | POST | `pages/api/shelfline/drafts/index.js` | `propose_send_video_to_shelfline` |
| `/api/shelfline/settings` | GET, PUT | `pages/api/shelfline/settings.js` | MISSING (Step 5) — Configure Shelfline connection settings. |
| `/api/signin/browser` | POST | `pages/api/signin/browser.js` | MISSING (Step 5) — Launch Buddy browser window to a site login page (chat hands Joshua the sign-in link instead). |
| `/api/signin/check` | POST | `pages/api/signin/check.js` | `signin_checklist` |
| `/api/signin/check-all` | POST | `pages/api/signin/check-all.js` | `signin_checklist` |
| `/api/signin/signout-everywhere` | POST | `pages/api/signin/signout-everywhere.js` | MISSING (Step 5) — Sign out of saved browser sessions everywhere. |
| `/api/social/disconnect` | POST | `pages/api/social/disconnect.js` | `propose_disconnect_account` |
| `/api/social/make-commercial` | GET, POST | `pages/api/social/make-commercial.js` | `make_video_draft` |
| `/api/social/post-video` | GET, POST | `pages/api/social/post-video.js` | `propose_daily_short` |
| `/api/social/youtube/select-channel` | POST | `pages/api/social/youtube/select-channel.js` | `youtube_channels` |
| `/api/sourcing` | GET, POST | `pages/api/sourcing.js` | MISSING (Backlog) — Save item to Sourcing Finder buy list. |
| `/api/stock` | GET, POST | `pages/api/stock.js` | `propose_add_draft_photos`, `propose_draft_edit`, `propose_approve_draft`, `propose_price`, `set_parcel` |
| `/api/stock/find-photo` | POST | `pages/api/stock/find-photo.js` | `stock_photo_finder` |
| `/api/buddy/key-station` | GET, POST | `pages/api/buddy/key-station.js` | `key_station` |
| `/api/stock-alert-settings` | GET, PUT | `pages/api/stock-alert-settings.js` | `stock_alerts` |
| `/api/stock-alerts` | GET, POST | `pages/api/stock-alerts.js` | `stock_alerts` |
| `/api/stock-commercials` | GET, PUT, DELETE | `pages/api/stock-commercials/index.js` | `stock_commercial_options`, `stock_commercial_banner`, `stock_commercial_styles` |
| `/api/store-return/checkout-complete` | POST | `pages/api/store-return/checkout-complete.js` | EXEMPT (s2s-bridge): Server-to-server Outpost storefront thank-you lookup (store API key). |
| `/api/store-return/drop/[id]` | POST | `pages/api/store-return/drop/[id].js` | MISSING (Backlog) — Approve and send a Drop of the Day email. |
| `/api/store-return/loyalty` | POST | `pages/api/store-return/loyalty.js` | EXEMPT (s2s-bridge): Server-to-server Outpost storefront loyalty lookup (store API key). |
| `/api/store-return/order` | POST | `pages/api/store-return/order.js` | EXEMPT (webhook): Server-to-server marketplace order webhook for store-return; machine-to-machine only. |
| `/api/store-return/owner` | GET, PATCH | `pages/api/store-return/owner.js` | MISSING (Backlog) — Update store-return loyalty discount settings. |
| `/api/store-return/redeem` | POST | `pages/api/store-return/redeem.js` | EXEMPT (s2s-bridge): Server-to-server Outpost checkout coupon reservation (store API key). |
| `/api/store-return/release` | POST | `pages/api/store-return/release.js` | EXEMPT (s2s-bridge): Server-to-server Outpost checkout coupon release (store API key). |
| `/api/store-return/signup` | POST | `pages/api/store-return/signup.js` | EXEMPT (checkout-public): Public buyer loyalty signup form; customer-facing only. |
| `/api/store-return/site-coupon` | POST | `pages/api/store-return/site-coupon.js` | MISSING (Backlog) — Activate same-site return coupon. |
| `/api/store-return/unsubscribe` | GET, POST | `pages/api/store-return/unsubscribe.js` | EXEMPT (checkout-public): Public buyer email unsubscribe endpoint; customer-facing only. |
| `/api/storefronts/action` | POST | `pages/api/storefronts/action.js` | `propose_storefront_action` — owner-only eBay offer publish/end; Confirm card required; phrase supplied server-side; blocked-item re-check before the change; shared `lib/storefrontAction.js`. |
| `/api/tcgplayer/import` | GET, POST | `pages/api/tcgplayer/import.js` | MISSING (Backlog) — Import a TCGplayer CSV export. |
| `/api/tcgplayer/upload-file` | GET, POST | `pages/api/tcgplayer/upload-file.js` | MISSING (Backlog) — Build TCGplayer Seller Portal upload CSV. |
| `/api/uploads/image` | POST | `pages/api/uploads/image.js` | `propose_add_draft_photos` |
| `/api/video-calendar` | GET, POST | `pages/api/video-calendar/index.js` | `video_calendar` |
| `/api/video-drafts` | GET, POST | `pages/api/video-drafts/index.js` | `make_video_draft` (accepts optional `youtubeChannelId`), `video_drafts_list`, `lot_video_draft` (lot-aware `kind: "lot-commercial"` draft via the same createDraft pipeline; accepts optional `youtubeChannelId`) |
| `/api/video-drafts/youtube-channels` | GET | `pages/api/video-drafts/youtube-channels.js` | `video_draft_channel` (read-only list of connected YouTube channels; safe metadata, never tokens) |
| `/api/video-drafts/[id]` | GET, PUT | `pages/api/video-drafts/[id]/index.js` | `video_drafts_list`, `video_draft_manage`, `video_draft_channel` (PUT `set_youtube_channel`), `propose_video_draft_to_ebay` |
| `/api/video-drafts/[id]/variants` | GET, POST | `pages/api/video-drafts/[id]/variants.js` | `video_draft_manage` |
| `/api/whatnot/show-prep` | GET, POST | `pages/api/whatnot/show-prep.js` | MISSING (Backlog) — Save a Whatnot show-prep run list. |
| `/api/where-to-post/find` | POST | `pages/api/where-to-post/find.js` | MISSING (Backlog) — Search/discover communities in Group Finder. |
| `/api/where-to-post/recommend` | POST | `pages/api/where-to-post/recommend.js` | MISSING (Backlog) — Rank destination communities for a product. |
| `/api/where-to-post/registry` | GET, POST | `pages/api/where-to-post/registry.js` | MISSING (Backlog) — Add or update Where-to-Post destination registry. |

---

## 4. Action Routes in `app/api/` (26)

| Action Route | Methods | File | Buddy Tool / Status |
| --- | --- | --- | --- |
| `/api/analyze` | GET, POST | `app/api/analyze/route.js` | `reseller_scan` — shared dryRun reseller pipeline; no photo is stored, no public URL, no listing/inventory row; Budget: shares the ai-analyze budget; read-only preview. |
| `/api/billing` | POST | `app/api/billing/route.js` | EXEMPT (checkout-public): Stripe subscription checkout and webhook; Buddy never handles payment credentials. |
| `/api/card-brain/batches` | GET, POST | `app/api/card-brain/batches/route.js` | MISSING (Backlog) — App Router create Card Brain batch. |
| `/api/card-brain/decisions` | POST | `app/api/card-brain/decisions/route.js` | MISSING (Backlog) — App Router record Card Brain sell/grade/hold decisions. |
| `/api/card-brain/offers` | POST | `app/api/card-brain/offers/route.js` | MISSING (Backlog) — App Router create/update Card Brain buy offers. |
| `/api/card-brain/rules` | GET, PUT | `app/api/card-brain/rules/route.js` | MISSING (Backlog) — App Router update Card Brain pricing/grading rules. |
| `/api/commercials` | GET, POST | `app/api/commercials/route.js` | `commercial_job_status` (tenant-scoped read) and `propose_commercial_job` (Confirm card; verifies the listing is yours; spends the video pipeline when configured) — shared `lib/commercialJob.js`. |
| `/api/council-monitor` | GET, POST | `app/api/council-monitor/route.ts` | MISSING (Backlog) — App Router run council monitor check. |
| `/api/extract-from-photo` | POST | `app/api/extract-from-photo/route.ts` | `extract_product_from_photo` — shared `lib/photoProductExtract.js`; paid Anthropic only when paid buddies are enabled; read-only. |
| `/api/generate-captions` | POST | `app/api/generate-captions/route.ts` | MISSING (Step 3) — App Router generate social/video captions. |
| `/api/identify-card` | POST | `app/api/identify-card/route.js` | MISSING (Backlog) — App Router identify a single trading card photo. |
| `/api/kdp/exports/cover` | POST | `app/api/kdp/exports/cover/route.ts` | MISSING (Backlog) — App Router export KDP book cover. |
| `/api/kdp/exports/docx` | POST | `app/api/kdp/exports/docx/route.ts` | MISSING (Backlog) — App Router export KDP DOCX manuscript. |
| `/api/kdp/exports/epub` | POST | `app/api/kdp/exports/epub/route.ts` | MISSING (Backlog) — App Router export KDP EPUB. |
| `/api/kdp/exports/metadata` | POST | `app/api/kdp/exports/metadata/route.ts` | MISSING (Backlog) — App Router export KDP metadata. |
| `/api/kdp/exports/pdf` | POST | `app/api/kdp/exports/pdf/route.ts` | MISSING (Backlog) — App Router export KDP print-ready PDF. |
| `/api/kdp/packages` | POST | `app/api/kdp/packages/route.ts` | MISSING (Backlog) — App Router create KDP book package. |
| `/api/listings` | GET, POST, PUT, DELETE | `app/api/listings/route.js` | `listings_list` (read-only), `propose_listing_save` (Confirm card; create/update; previous version kept in the reply), `propose_listing_delete` (Confirm card; full contents kept in the reply). |
| `/api/listings/sync` | POST | `app/api/listings/sync/route.ts` | MISSING (Step 6) — App Router cross-channel listing sync. |
| `/api/listings/webhook` | POST | `app/api/listings/webhook/route.ts` | EXEMPT (webhook): External marketplace listing sync webhook; machine-to-machine only. |
| `/api/scan` | POST | `app/api/scan/route.js` | `reseller_scan` — same shared dryRun reseller pipeline (the route itself does not dryRun; Buddy always runs the preview path, so nothing is stored or listed). |
| `/api/specialist-bots` | GET, POST | `app/api/specialist-bots/route.ts` | MISSING (Backlog) — App Router trigger specialist bot monitor. |
| `/api/store-return/stripe-webhook` | POST | `app/api/store-return/stripe-webhook/route.js` | EXEMPT (webhook): External Stripe webhook for store-return loyalty; machine-to-machine only. |
| `/api/video-studio/projects` | GET, POST | `app/api/video-studio/projects/route.ts` | MISSING (Step 3) — Create Video Studio project. |
| `/api/video-studio/projects/[id]` | GET, PUT | `app/api/video-studio/projects/[id]/route.ts` | MISSING (Step 3) — Update Video Studio project. |
| `/api/video-studio/render` | POST | `app/api/video-studio/render/route.ts` | MISSING (Step 3) — Render Video Studio project to MP4. |

---

## 4b. Tracked Read-Only API Routes Covered by Buddy Tools

| Read Route | Methods | File | Buddy Tool |
| --- | --- | --- | --- |
| `/api/intake/ebay-preview` | GET | `pages/api/intake/ebay-preview.ts` | `lounge_ebay_preview` |
| `/api/buddy/connection-health` | GET | `pages/api/buddy/connection-health.js` | `connected_accounts_status` |
| `/api/buddy/social-check` | GET | `pages/api/buddy/social-check.js` | `social_account_checks`, `posting_phone_alerts` (owner-only `?alerts=1` history) |
| `/api/signin/sites` | GET | `pages/api/signin/sites.js` | `signin_checklist` |
| `/api/orders` | GET | `pages/api/orders/index.js` | `orders_list` |
| `/api/inventory/ebay-sync-status` | GET | `pages/api/inventory/ebay-sync-status.js` | `stock_counts_and_sync_status` |
| `/api/market/shipping` | GET | `app/api/market/shipping/route.ts` | `shipping_plan` |

---

## 5. Explicit Exemptions List (`PARITY_EXEMPTIONS` in `lib/buddy/parity.js`)

Only routes that structurally cannot or must not be invoked as Buddy tools belong here: external webhooks, OAuth browser redirect callbacks, cron-secret scheduled triggers, server-to-server Empire OS / Outpost bridges, public buyer / Stripe payment checkout routes, and Buddy's own chat runtime plumbing.

| Route | Category | Reason |
| --- | --- | --- |
| `/api/ads-webhook` | `webhook` | Signed external store attribution webhook; machine-to-machine only. |
| `/api/app-customizer/checkout` | `checkout-public` | Stripe subscription checkout; Buddy never enters payment or card details. |
| `/api/app-customizer/report-error` | `s2s-bridge` | Machine-to-machine error telemetry from deployed copies (x-copy-report-token). |
| `/api/app-customizer/webhook` | `webhook` | External Stripe webhook for App Customizer; machine-to-machine only. |
| `/api/billing` | `checkout-public` | Stripe subscription checkout and webhook; Buddy never handles payment credentials. |
| `/api/buddy/chat` | `buddy-runtime` | Buddy chat runtime entry point itself (dispatches lib/buddy/tools.ts). |
| `/api/buddy/confirm` | `buddy-runtime` | Buddy Confirm-card execution runtime itself. |
| `/api/buddy/history` | `buddy-runtime` | Internal Buddy chat history persistence used by the chat UI. |
| `/api/buddy/lessons` | `buddy-runtime` | Internal Buddy correction-lesson store written automatically by chat. |
| `/api/buddy/memory` | `buddy-runtime` | Internal Buddy memory store read and written automatically by chat. |
| `/api/channels/amazon/callback` | `oauth-callback` | Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/ebay/account-deletion` | `webhook` | eBay Marketplace Account Deletion compliance webhook; external callback only. |
| `/api/channels/ebay/callback` | `oauth-callback` | Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/etsy/callback` | `oauth-callback` | Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/payhip/webhook` | `webhook` | External Payhip sale webhook; machine-to-machine only. |
| `/api/channels/shopify/callback` | `oauth-callback` | Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/channels/tiktok-shop/callback` | `oauth-callback` | Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets. |
| `/api/cron/checker` | `cron` | Scheduled cron trigger (cron-secret gated); user-facing check is /api/checker. |
| `/api/cron/launch-check` | `cron` | Scheduled cron trigger (cron-secret gated); machine-only health job. |
| `/api/cron/morning-run` | `cron` | Scheduled daily cron trigger (cron-secret gated); individual tasks have user-facing routes. |
| `/api/cron/post-check` | `cron` | Scheduled cron trigger (cron-secret gated); user-facing route is /api/post-check/run. |
| `/api/cron/signin-watcher` | `cron` | Scheduled cron trigger (cron-secret gated); user-facing route is /api/signin/check-all. |
| `/api/cron/social-connections` | `cron` | Scheduled cron trigger (cron-secret gated); user-facing social status lives under /api/social/*. |
| `/api/cron/stock-sync` | `cron` | Scheduled cron trigger (cron-secret gated); user-facing sync lives under /api/inventory/sync-*. |
| `/api/cron/store-return` | `cron` | Scheduled cron trigger (cron-secret gated); machine-only background job. |
| `/api/cron/weekly-video-calendar` | `cron` | Scheduled Monday cron trigger (cron-secret gated); user-facing route is /api/video-calendar. |
| `/api/dropship/cron` | `cron` | Scheduled dropship monitor cron trigger (cron-secret gated); user-facing route is /api/dropship/monitor. |
| `/api/empire/ads/[decision]` | `s2s-bridge` | Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/ads. |
| `/api/empire/books/draft` | `s2s-bridge` | Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/kdp/book-draft. |
| `/api/empire/builders` | `s2s-bridge` | Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/builders. |
| `/api/empire/bundles/[decision]` | `s2s-bridge` | Server-to-server Empire OS bridge (X-Empire-Key); BossListers confirmation runs via /api/buddy/confirm. |
| `/api/empire/event` | `s2s-bridge` | Server-to-server Empire OS event ingest (X-Empire-Key); machine-to-machine only. |
| `/api/empire/item-edit` | `s2s-bridge` | Server-to-server Shelfline item-edit bridge (X-Empire-Key); BossListers route is /api/stock. |
| `/api/empire/messages/[decision]` | `s2s-bridge` | Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/assistant/decision. |
| `/api/empire/repricing/[decision]` | `s2s-bridge` | Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/repricing. |
| `/api/empire/shipping/[decision]` | `s2s-bridge` | Server-to-server Empire OS bridge (X-Empire-Key); BossListers confirmation runs via /api/buddy/confirm. |
| `/api/empire/stock/add` | `s2s-bridge` | Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/stock. |
| `/api/inventory/ebay-webhook` | `webhook` | External eBay notification webhook; machine-to-machine only. |
| `/api/listings/webhook` | `webhook` | External marketplace listing sync webhook; machine-to-machine only. |
| `/api/outpost/checkout` | `checkout-public` | Public guest buyer Stripe checkout on Jardins Outpost; customer-facing only. |
| `/api/outpost/webhook` | `webhook` | External Stripe webhook for Jardins Outpost; machine-to-machine only. |
| `/api/store-return/checkout-complete` | `s2s-bridge` | Server-to-server Outpost storefront thank-you lookup (store API key). |
| `/api/store-return/loyalty` | `s2s-bridge` | Server-to-server Outpost storefront loyalty lookup (store API key). |
| `/api/store-return/order` | `webhook` | Server-to-server marketplace order webhook for store-return; machine-to-machine only. |
| `/api/store-return/redeem` | `s2s-bridge` | Server-to-server Outpost checkout coupon reservation (store API key). |
| `/api/store-return/release` | `s2s-bridge` | Server-to-server Outpost checkout coupon release (store API key). |
| `/api/store-return/signup` | `checkout-public` | Public buyer loyalty signup form; customer-facing only. |
| `/api/store-return/stripe-webhook` | `webhook` | External Stripe webhook for store-return loyalty; machine-to-machine only. |
| `/api/store-return/unsubscribe` | `checkout-public` | Public buyer email unsubscribe endpoint; customer-facing only. |

---

## 6. Registered Buddy Tools Today (`lib/buddy/tools.ts`)

- `lounge_summary` (read-only / advisory / navigation / confirm-card helper)
- `lounge_search` (read-only / advisory / navigation / confirm-card helper)
- `lounge_activity` (read-only / advisory / navigation / confirm-card helper)
- `send_to_lounge` (read-only / advisory / navigation / confirm-card helper)
- `propose_lounge_action` -> covers `/api/intake/decide`
- `lounge_ebay_preview` -> covers `/api/intake/ebay-preview` (read-only; solo `id` or approved hand-grouped `groupId`/`parentSku`)
- `ebay_shipping_policy` -> covers `/api/intake/ebay-shipping`
- `propose_lounge_ebay_post` -> covers `/api/intake/ebay-post`
- `variation_ebay_status` -> covers `/api/intake/ebay-variation` (read-only, groupId/parentSku)
- `propose_variation_ebay_post` -> covers `/api/intake/ebay-post`, `/api/intake/ebay-variation` (eBay-only one group after Confirm)
- `propose_variation_ebay_pullback` -> covers `/api/intake/ebay-variation` (end one eBay group after Confirm)
- `propose_variation_ebay_edit` -> covers `/api/intake/ebay-variation` (one live option price/quantity after Confirm)
- `propose_variation_ebay_stock_link` -> covers `/api/intake/ebay-variation` (retry local stock linkage after Confirm; never posts again)
- `inventory_summary` (read-only / advisory / navigation / confirm-card helper)
- `inventory_search` (read-only / advisory / navigation / confirm-card helper)
- `key_station` -> covers `/api/buddy/key-station` (Key Station: Buddy-browser sign-in/sign-up/reconnect walk-throughs; asking is the permission, passwords only from the vault, codes/CAPTCHA/payment/terms always wait for Josh)
- `stock_photo_finder` -> covers `/api/stock/find-photo` (search free stock-photo candidates for New items with source + licence; use prepares ONE Confirm card — photo 1 only after Josh confirms, his own photos never removed)
- `broken_listings` (read-only / advisory / navigation / confirm-card helper)
- `sales_recent` (read-only / advisory / navigation / confirm-card helper)
- `propose_store_request` -> covers `/api/my-store`
- `propose_store_edit` -> covers `/api/my-store`
- `stale_inventory` (read-only / advisory / navigation / confirm-card helper)
- `price_check` (read-only / advisory / navigation / confirm-card helper)
- `bundle_suggestions` (read-only / advisory / navigation / confirm-card helper)
- `shipping_status` (read-only / advisory / navigation / confirm-card helper)
- `set_parcel` (read-only / advisory / navigation / confirm-card helper)
- `propose_daily_photo` -> covers `/api/buddy/ads`
- `propose_daily_short` -> covers `/api/social/post-video`
- `video_suggestions` (read-only / advisory / navigation / confirm-card helper)
- `propose_styleframe_render` -> covers `/api/omni-lister/styleframe`; list the six StyleFrame keyframe presets; render waits for one Confirm card (it re-renders only that preset’s previous keyframes; the original photo is never altered)
- `photo_listing_draft` -> covers `/api/buddy/photo`; read one item photo with the same free-first code (paid only when paid buddies are on) into a listing preview held above the saved margin floor; nothing saved or posted
- `variation_photos_preview` -> covers `/api/buddy/variation`; free-providers-only photo chunk analysis, grouping and edits into a private variation-draft preview; nothing saved or posted
- `analyze_product_photo` -> covers `/api/inventory/analyze-product-image`; shared product-image analysis (paid Anthropic; Buddy shares the page’s ai-analyze budget and requires paid buddies); read-only
- `extract_product_from_photo` -> covers `/api/extract-from-photo`; shared validated ProductInfo extraction (paid Anthropic; requires paid buddies); read-only
- `omni_analyze` -> covers `/api/omni-lister/analyze`; shared universal free-first product analyzer (local Ollama, then OpenRouter free tier, then Anthropic only when the server key is set); shares the page’s ai-analyze budget; read-only
- `omni_copywrite` -> covers `/api/omni-lister/copywrite`; shared AIDA ad copy + 5-scene commercial mission with creative variants (OpenAI/OpenRouter, free template fallback); shares the page’s ai-copywrite budget; posts nothing
- `reseller_scan` -> covers `/api/analyze`, `/api/scan`; shared App Router reseller scan pipeline forced into dryRun preview — no photo stored, no public URL, no listing or inventory row; up to 5 photos (JPEG/PNG/WEBP, 12MB each) or a UPC/EAN; shares the ai-analyze budget; read-only
- `omni_ingest_url` -> covers `/api/omni-lister/ingest-url`; shared SSRF-guarded URL ingest (https-only); never downloads images; shares the page’s ingest-url max-20 budget; read-only
- `omni_save_product` -> covers `/api/omni-lister/save`; saves an unpublished inventory row via the shared core; Confirm card required; when an existing row with the SKU is replaced, its previous values are returned in the confirmation; blocked items refused
- `post_everything_preview` -> covers `/api/post-everything` (dry run); every marketplace reports “skipped”; shares the page’s post-everything max-10 budget; nothing posted, hosted, written or charged
- `propose_post_everything` -> covers `/api/post-everything` (live); Confirm card required before any real listing is created; blocked items refused; the post checker verifies outcomes afterward
- `propose_storefront_action` -> covers `/api/storefronts/action`; owner-only eBay offer publish/end; Confirm card required; the confirm phrase is supplied server-side never from chat; blocked-item re-check before the change
- `manual_listing_package` -> covers `/api/channels/manual-package`; shared copy-paste package builder (blocked-item guard inside); nothing posted or saved anywhere
- `propose_manual_status` -> covers `/api/channels/manual-status`; Confirm card required; marketplace_listings tracking row only; previous status returned for undo
- `propose_intake_run` -> covers `/api/intake/run`; Confirm card required; drafts forward only; shares the page’s intake-run max-30 budget
- `propose_inventory_save` -> covers `/api/inventory` (POST); Confirm card required; unpublished draft; blocked items refused; previous row returned for undo
- `listings_list` -> covers `/api/listings` (GET); tenant-scoped read of saved generated listings; nothing changed
- `propose_listing_save` -> covers `/api/listings` (POST/PUT); Confirm card required; existing listing’s previous version returned for undo
- `propose_listing_delete` -> covers `/api/listings` (DELETE); Confirm card required; full listing contents returned for restore
- `card_reel_url` -> covers `/api/card-vault/[id]/reel` (GET); signed 1-hour download URL for the current reel; read-only; the vault link is signed with the caller’s own token
- `propose_card_reel` -> covers `/api/card-vault/[id]/reel` (POST); Confirm card required; 3 renders per hour; previous reel untouched
- `channel_videos_list` -> covers `/api/channel-videos` (GET); channel list + category mapping; read-only
- `propose_channel_video_save` / `propose_channel_category_mapping` / `propose_channel_connection_update` / `propose_channel_video_delete` -> cover `/api/channel-videos` (PUT); Confirm cards required; owner-only (platform-wide); previous values returned for undo
- `commercial_job_status` -> covers `/api/commercials` (GET); tenant-scoped job status; read-only
- `propose_commercial_job` -> covers `/api/commercials` (POST); Confirm card required; listing ownership verified before any job is created or any pipeline spend
- `lot_preview` -> covers `/api/lots/preview` (POST); read-only dry run; no Confirm card needed; live posting stays behind the create-listing live gates and Josh's Approve
- `lot_create` / `lot_edit` (private lot drafts; writes only via Confirm cards; not backed by an API route — executed in `/api/buddy/confirm` like other private-draft actions)
- `lot_video_draft` -> covers `/api/video-drafts` (lot-aware `kind: "lot-commercial"` draft via the same `createDraft` pipeline the POST route uses; draft-only like `make_video_draft`; refuses when the lot has no group photo or fewer than 2 member photos; shows on /video-drafts with the channel dropdown)
- `weekly_mission` (read-only / advisory / navigation / confirm-card helper)
- `promotion_capabilities` (read-only / advisory / navigation / confirm-card helper)
- `start_book_draft` -> covers `/api/kdp/book-draft`
- `make_manual_promo_draft` (read-only / advisory / navigation / confirm-card helper)
- `watcher_offers` (read-only / advisory / navigation / confirm-card helper)
- `short_suggestion` (read-only / advisory / navigation / confirm-card helper)
- `morning_money` (read-only / advisory / navigation / confirm-card helper)
- `open_page` (read-only / advisory / navigation / confirm-card helper)
- `propose_price` (read-only / advisory / navigation / confirm-card helper)
- `crosspost_draft` -> covers `/api/inventory/post-to-platforms`, `/api/channels/etsy/create-listing`, `/api/channels/facebook/create-listing`, `/api/channels/whatnot/create-listing`
- `propose_post` -> covers `/api/inventory/post-to-platforms`, `/api/channels/ebay/create-listing`, `/api/channels/etsy/create-listing`, `/api/channels/facebook/create-listing`, `/api/channels/whatnot/create-listing`, `/api/channels/bonanza/create-listing`
- `set_label_cap` (read-only / advisory / navigation / confirm-card helper)
- `connected_accounts_status` -> covers `/api/buddy/connection-health` (read-only), `/api/channels/test`, `/api/channels/facebook/test`, `/api/channels/pinterest/status` (read-only)
- `social_account_checks` -> covers `/api/buddy/social-check` (read-only GET of the last saved check, POST runs one safe read-only GET per posting account)
- `posting_phone_alerts` -> covers `/api/buddy/social-check` (owner-only `GET ?alerts=1` delivery history; POST runs the real Step 2 checks and sends one login alert per site per 24 hours)
- `connection_keys` -> covers `/api/buddy/connection-keys` (Key Keeper Step 5: GET saved paste-once key status — last 4 only; POST owner-only tests a pasted key with one read-only call and saves it encrypted, or retests the saved key; keys never pass through chat)
- `signin_checklist` -> covers `/api/signin/sites` (read-only), `/api/signin/check`, `/api/signin/check-all`
- `reconnect_account` (server-side auto-reconnect refresh & browser sign-in link handoff; never handles passwords/tokens)
- `pinterest_connect` -> covers `/api/channels/pinterest/connect` and `/api/channels/pinterest/callback` (browser sign-in and completion; no secrets in chat)
- `pinterest_boards` -> covers `/api/channels/pinterest/boards`
- `key_keeper_alerts` -> covers `/api/checker` (plus Connection Keeper alerts & key names only)
- `propose_disconnect_account` -> covers `/api/channels/amazon/disconnect`, `/api/channels/ebay/disconnect`, `/api/channels/etsy/disconnect`, `/api/channels/pinterest/disconnect`, `/api/channels/shopify/disconnect`, `/api/channels/tiktok-shop/disconnect`, `/api/channels/whatnot/disconnect`, `/api/social/disconnect`
- `youtube_channels` -> covers `/api/social/youtube/select-channel` (status lists connected YouTube channels — name, thumbnail, subscriber count, never tokens; start hands the Google sign-in link for adding another channel)
