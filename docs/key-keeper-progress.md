# Key Keeper progress

Goal (Joshua's words): Josh connects each site once and every login stays alive on its own.
We extend the **existing** Connection Keeper (`lib/connectionKeeper.js`, `lib/connectionKeeperAlerts.js`,
`lib/buddy/autoReconnect.js`, `lib/socialMediaAuth.js`, `pages/api/buddy/connection-health.js`) —
there is no second keeper.

Standing rules for every step: the repo is PUBLIC, so no secret, key, token or password value ever
appears in code, logs, tests or this file; `.env.local` and every secret file are never touched;
nothing in a test ever posts to a real site; every new route or button also gets a Buddy tool in
`lib/buddy/tools.ts` and the parity test must pass without raising `MAX_MISSING_ACTION_ROUTES`.

Sites the live read-only checks found working: eBay, Shopify, Whatnot, Facebook, Instagram, Threads,
LinkedIn, Bonanza. Not used for this workspace, so never flagged broken and always shown as
"not used": **Amazon, Etsy, TikTok Shop**.

---

## DONE — Step 1: every posting login refreshes itself

**Auto-refresh on the existing daily schedule (no second keeper, no new cron).**
`lib/buddy/autoReconnect.js` now covers all eight posting accounts — TikTok, Twitter/X, YouTube,
Threads, LinkedIn, Pinterest, Instagram, Facebook — and runs on the schedules that already exist:
the hourly authenticated connection-health check (`pages/api/buddy/connection-health.js`) and the
daily Morning Run (`pages/api/cron/morning-run.ts`, which resolves the workspace owner's user id so
the social logins refresh even with no browser session open).

* **Refresh before expiry.** A login is refreshed inside a 3-day window (`SOCIAL_FRESH_BUFFER_MS` /
  `EXPIRY_WARNING_MS`) instead of after it dies, and a login with plenty of token left is left alone
  — proven by a test that fails if a provider is called when nothing is due.
* **Rotated refresh tokens are saved immediately** in the existing encrypted credential store
  (`social_media_credentials` via `lib/supabaseCredentials.js`, and `pinterest_connections` via
  `lib/pinterestTenant.js`). TikTok, Twitter/X and Pinterest rotate their refresh token on every
  refresh; the new one is written back in the same pass and never dropped.
* **Every outcome is logged** to the existing `token_refresh_log` table with a plain-words reason
  (`refreshed`, `transient_failure`, `needs_consent`). Transient failures are retried with backoff and
  never alert; only a real refusal is written as broken in `connection_keeper_status`.
* **Amazon, Etsy and TikTok Shop are never refreshed, never logged as a failure and never written as
  broken** — they are reported as `notUsed` ("… is not used for this workspace") even when a caller
  names them explicitly. They also stay out of the "what still needs Josh" list
  (`lib/buddy/needsJosh.js`), out of the snapshot alerts (`lib/connectionKeeperAlerts.js`, so an old
  broken row can never resurface as "Reconnect Etsy"), and their app-key checks report `not_used`
  instead of `missing_key` (`lib/connectionKeeper.js`, `supabase/functions/connection-keeper/index.ts`).
  The keeper no longer tries to persist a `not_used` row, which the table's status check constraint
  would have rejected (that rejection used to break the whole snapshot write).
* **YouTube `invalid_grant` now speaks plain words.** `lib/socialMediaAuth.js` exports
  `plainRefreshFailureReason` / `YOUTUBE_TESTING_MODE_WARNING`, and every caller — auto-reconnect,
  the checker and the account health read — shows: *"YouTube refused the saved login (invalid_grant).
  The Google app is probably still in Testing mode, where Google lets refresh tokens die after 7 days.
  Set the Google app to In production, then reconnect YouTube once."* No raw Google error code.
* **Pinterest reads the credential store first**, and accepts the old env name `PINTEREST_TOKEN` as a
  fallback wherever a token is read: `lib/pinterestTenant.js` (already store-first),
  `lib/socialAccountHealth.js`, `lib/connectionKeeper.js` (the key check no longer demands the
  non-existent `PINTEREST_BOARD_ID` env), `lib/buddy/needsJosh.js` (a saved Pinterest login counts as
  configured), `lib/ads/platforms.js`, `lib/ads/service.js`, `lib/creatorAnalytics.js`,
  `lib/creatorRouting/index.js`, `lib/demandFactory/pinterest.js`, `lib/buddy/tools.ts` and the
  `connection-keeper` edge function.

**Tests (fake HTTP only — no real network, no real secrets, nothing posts).**
New `scripts/test-key-keeper-step1.js`, wired into `npm test`, drives the *real* refreshers and the
*real* encrypted credential store against an in-memory Supabase + provider fake where any unexpected
URL throws:

* each of the eight refreshers saves its rotated refresh token through the existing store, writes one
  `refreshed` row to `token_refresh_log` and marks the keeper status `ok`;
* one scheduled pass refreshes all eight posting accounts on the daily schedule (and calls nothing but
  the credential store and the token endpoints);
* a login with plenty of token left is skipped, and no provider is called;
* YouTube `invalid_grant` produces the plain Testing-mode sentence in the refresher, the log and the
  Morning Run line, and never overwrites the saved login;
* Amazon, Etsy and TikTok Shop are never tried, never broken, and shown as "not used" — including in
  the keeper health, the snapshot alerts and the "what still needs Josh" list;
* Pinterest is read from the credential store first, refreshes itself, and accepts `PINTEREST_TOKEN`.

Existing tests that pinned the old behaviour were updated on purpose, because Joshua asked for it:
`scripts/test-connection-keeper.js` (unused app-key checks are `not_used`, not `missing_key`),
`scripts/test-needs-josh.js` (a broken Etsy row no longer becomes "Reconnect Etsy" — a broken eBay
row still does, and a new test pins that Amazon/Etsy/TikTok Shop are never flagged) and
`scripts/test-auto-reconnect.js` (skip entries are found by reason, since unused sites are now
always listed as "not used" first).

No new route and no new button was added in this step, so no new Buddy tool was needed; the existing
connection tools (`connected_accounts_status`, `reconnect_account`, `key_keeper_alerts`) already cover
this behaviour and the Buddy parity test passes unchanged.

---

## DONE — Step 2: scheduled social checks (cheap, read-only, real)

Every posting account now gets **one safe GET** (who-am-I / account info) on the schedule. Nothing
in this pass can post, publish, upload or change anything on a social site — the URLs are identity
reads only.

**The accounts checked** (`lib/socialAccountProbes.js`, `POSTING_ACCOUNTS`): Facebook Page,
Instagram, Threads, LinkedIn, Pinterest, TikTok, X (Twitter) and YouTube — plus **Bluesky, but only
when a Bluesky login is actually saved**. Boss Listers has no Bluesky connection screen today, so
Bluesky simply reports "not connected" and is never flagged; the migration already allows
`social-bluesky` so the account is picked up automatically the day Bluesky support is added.

**Runs on the checker that already exists** — no second scheduler:
`runScheduledSocialChecks` (`lib/socialConnectionMonitor.js`, driven by the hourly
`/api/cron/social-connections` job) now finishes each pass by running the posting-account check, and
reports it as `postingAccounts`. Amazon, Etsy and TikTok Shop are skipped before anything is called.

**What each result stores** — in the **existing** connection-health rows (`store_connection_health`),
no new table: the status, the **last time the account really worked** (`last_ok_at`, kept from the
previous row when a check fails, so history is never erased), a **plain-words reason**
(`reason_text`) and the **one-tap fix link** (`fix_url`). Plain words, never an upstream error code:

* working — "…answered its read-only account check — this login is working."
* expired — "The saved X login expired or was revoked. Reconnect X once and it will look after itself."
* needs sign-in again — "Threads needs you to sign in again and approve the permissions it asks for."
* app in Testing mode — YouTube's `invalid_grant` shows the Step 1 sentence about the Google app being
  in Testing mode and refresh tokens dying after 7 days.
* missing board — "Pinterest is connected, but no board is picked yet. Pick a board once…" (the login
  itself counts as working; Step 3 builds the picker).
* unreachable — "…could not be reached just now. Buddy will try again on the next scheduled check."
  A network problem is never reported as a dead login.

The three extra columns arrive with `supabase/migrations/202612270001_social_check_details.sql`,
which also widens the platform list to allow `social-bluesky`. The code is safe either way: until the
migration is applied the checks still run and the status still saves —
`lib/channels/connectionHealthStore.js` falls back to the columns that already exist (both when
writing and when reading).

**New route + Buddy tool.** `pages/api/buddy/social-check.js`:
`GET` returns the last saved result per account (no call to any social site), `POST` runs the live
read-only check now and is **owner-only** (`requireOwnerSession`) because it reads the shared owner
logins. Buddy got the matching tool **`social_account_checks`** in `lib/buddy/tools.ts`
(`BUDDY_TOOL_NAMES`, `BUDDY_TOOL_ROUTES`, `TOOL_HELP`, dispatch) wired in `lib/buddy/server.ts` — a
live check only runs for the workspace owner, everyone else reads the saved results. Buddy parity
passes unchanged, `MAX_MISSING_ACTION_ROUTES` was **not** raised (the new route is covered, so the
missing count is still 113); `lib/buddy/parity.js`, `docs/buddy-parity.md` and the Checker route
registry (`npm run checker:routes`) were updated for the new route.

**Tests (fake HTTP only — no real network, no real secrets, nothing posts).**
New `scripts/test-key-keeper-step2.js`, wired into `npm test`: an in-memory provider fake answers each
identity GET and **throws on anything that is not a GET**, so a publish call would fail the suite. It
proves one safe GET per connected account and nothing else; that every result is stored in the
existing health rows with `last_ok`, a plain reason and a fix link; the four plain-words cases
(expired / needs sign-in again / app in Testing mode / missing board) plus "unreachable"; that the
last-ok time survives a later failure; that Amazon, Etsy and TikTok Shop are never checked, stored or
flagged; that Bluesky is only checked when a login exists; that the hourly checker runs the new pass;
that saved results read back without touching a social site; and that the route is owner-guarded and
its Buddy tool returns plain words with no token in the output. One existing test
(`scripts/test-social-connections.js`) now stubs the new dependency so it stays offline.

---

## DONE — Step 3: Pinterest OAuth + board picker

Josh signs in to Pinterest himself from **Connected accounts → Pinterest**. The existing tenant-bound
OAuth and encrypted `pinterest_connections` store are reused; there is no second connection system.
The standard authorization-code flow requests `boards:read,pins:read,pins:write`. The optional
`boardsWrite=1` reconnect requests `boards:write` and `user_accounts:read` only when board creation
is needed. Both the dedicated and generic OAuth entry points use the same handlers and callback.
The one-time state is tenant-bound and consumed atomically; tokens never go to the browser or logs.

* Access tokens default to **30 days** and refresh tokens to **365 days**; provider-provided expiry
  values are honored. The existing keeper and on-demand reads refresh before expiry, request
  `continuous_refresh=true`, and save rotated tokens in the existing encrypted store.
* The picker lists boards across pages, verifies the chosen board belongs to the signed-in account,
  and saves its ID and name with that tenant. Reconnect preserves the selection. OAuth never needs
  or silently falls back to `PINTEREST_BOARD_ID`; legacy env-token compatibility remains separate.
  Creator routing, demand drafts, analytics, the Pinterest shop connector and ads use the saved login
  and board rather than requiring a hand-set board ID.
* Trial/sandbox or unapproved apps get plain language and a safe link to the Pinterest developer app;
  missing app configuration is separate from a human sign-in or permission issue. A saved login is
  not falsely marked disconnected if only the live check could not run.
* Buddy has `pinterest_connect` for sign-in and the existing board-list, board-select and board-create
  tools for the picker; it offers the same developer-app fix link when applicable. The dedicated
  connect, callback and status routes are covered without raising `MAX_MISSING_ACTION_ROUTES` (113).

**Verification:** Fake HTTP tests cover OAuth state, callback replay, the exact scopes, encrypted
access/refresh tokens, expiry and refresh, board listing and selection, tenant isolation, and the
creator/demand/analytics/connector/ads surfaces. Browser smoke (mocked API responses) loaded
`/command`, `/start`, `/stock` and `/connected-accounts` and saved a board through the picker;
no real Pinterest request or post was made. `npm test` and Buddy parity pass.

---

## DONE — Step 4: phone alerts from real posting-login checks

The existing phone path (`lib/checker/alerts.js` via Resend) now sends one plain-words alert to
Josh when **Step 2** reports that a posting login really needs reconnecting. The scheduled social
checker and owner-only Buddy/live `POST /api/buddy/social-check` share `runPostingAccountPhoneCheck`;
`GET /api/buddy/social-check?alerts=1` is owner-only and returns delivery history without the
recipient or credentials. The existing generic Checker and Morning Run no longer send duplicate
posting-login alerts or falsely clear a posting failure. Generic Checker/Keeper severity escalation
is unchanged for its own alerts; the posting 24-hour policy is opt-in and separate.

* At most **one broken-login alert per site in a rolling 24 hours**; a real recovery sends a separate
  “working again” alert once, only after a prior posting broken alert. Concurrent calls in the same
  process share a state lock; failed delivery is not recorded and can retry. The state uses
  `CHECKER_ALERT_STATE_FILE` if set, otherwise `DATA_DIR/checker-alert-state.json` (Render already
  supplies the persistent `/var/data/store`). The existing Resend idempotency header also separates
  sites and alert types per UTC date; the local state enforces the full 24-hour window.
* Unreachable, unconnected, no saved login, Pinterest Trial/app-access and unused **Amazon, Etsy,
  TikTok Shop** never alert. Pinterest’s missing board is not a failed login: it never sends a broken
  alert and may clear an earlier failed-login alert only after Step 2 actually verified the login.
  Generic social status and old snapshots cannot send or clear posting alerts.
* Each broken alert includes a safe reconnect link: Facebook Page uses Meta Graph API Explorer
  (the shared Page token is renewed manually in server settings), Bluesky opens `https://bsky.app/`,
  and Pinterest keeps its picker or developer-app/board-write link when Step 2 supplies it. Other
  posting accounts use their existing Connected accounts OAuth link. Set `APP_URL` (or a supported
  public app URL) so those in-app links are tappable from the phone. No password or token is sent.
* Buddy has **`posting_phone_alerts`** (`read` or `check`). It is owner-only, reports actual delivery
  history or runs the same read-only Step 2 pass, and provides reconnect links. It is registered in
  the tool list, API map, help and parity; `MAX_MISSING_ACTION_ROUTES` remains **113**. No new
  scheduler, Connections screen, or posting operation was added.

**Verification:** `scripts/test-key-keeper-step4.js` (wired into `npm test`) fakes Resend and
provider requests. It covers rolling deduplication per site, concurrent callers, retries, true
recovery versus generic false recovery, unused/unreachable/unconnected exclusions, Pinterest’s
missing board, Facebook/Bluesky fix links, hourly wiring, Buddy, route guards and safe history.
No live phone alert or post was sent by tests.

---

## DONE — Step 5: one Connections screen, paste-once keys

The existing `/connected-accounts` page **is** the Connections screen (still one screen, no second
page). Every site is one row with: the site name, a plain status — **Working / Needs sign-in /
Not used** (an expiring login reads Working and its row still carries the expiry warning) — the
last real post/listing proof with its date (`lib/connectionProof.js`, unchanged), a plain-words
line saying **where its key is stored**, and one primary button: **Reconnect** for browser
sign-in sites, **Add key** for sites that take a pasted key. Amazon, Etsy and TikTok Shop stay
"Not used" with no button.

**Add key (paste once, tested, saved encrypted).** Bonanza, the Facebook Marketplace Page token
and the Whatnot personal access token now work the same easy way (`lib/connectionKeyVault.js`,
`lib/connectionKeySites.js`, `pages/api/buddy/connection-keys.js`):

* Josh taps **Add key**, pastes the key once into a small form, and taps **Save key and test**. The
  server tests it with **one cheap read-only call** — Facebook Page `GET` (the Facebook
  connector's own live check with the pasted values), Bonanza `getCategories` (read-only; the cert
  and seller token are not even sent), Whatnot's existing seller authenticate — and **only a key
  the site accepts is saved**, into the existing encrypted stores (AES-256-GCM `lib/tokenManager.js`
  for Bonanza/Facebook; the existing encrypted tenant-connection RPC for Whatnot, whose form keeps
  its category/shipping-profile fields). The row then shows Working, or says plainly why not
  (rejected key / could not be reached just now — a network problem never saves and never calls a
  key bad). Re-check on the row re-runs that read-only test on the saved key.
* **Josh never edits `.env` files** (the old Bonanza/Facebook ".env.local" instructions are gone
  from the screen) and never needs to know where keys live — each row says so in plain words (the
  single source is `storageTextForRow` in `lib/connectionKeySites.js`, shared by the page, Buddy
  and the Keeper). A pasted value is **never printed, logged or echoed — only its last 4
  characters** after a passing test; the page clears the form the moment the answer returns.
  Saving/testing keys is **owner-only**; status reads need a session. Keys that still live in
  server settings are reported as such, with the Add key step to move them into the vault.
* The Keeper counts a vault key that passed its read-only check as configured
  (`lib/connectionKeeper.js`, mirroring the Pinterest override), missing Bonanza/Facebook keys
  point at Add key instead of server secret settings, and the `keysite-*` vault rows are excluded
  from the social-login checks so they can never be misread as social accounts.

**Buddy tool.** **`connection_keys`** (`status` / `test` / `add`) in `lib/buddy/tools.ts`, wired in
`lib/buddy/server.ts`: status shows each paste-key site (saved?, last 4 only, last test, storage
words), `test` re-runs the read-only check on the saved key (owner-only), and `add` hands Josh the
Add key steps. Keys never pass through chat (`detectSecretInput` refuses them). The new route is
covered in `BUDDY_TOOL_ROUTES`/`COVERED_READ_ROUTES` with `MAX_MISSING_ACTION_ROUTES` still **113**;
`docs/buddy-parity.md` and the Checker route registry were updated. `connected_accounts_status`
and the sign-in checklist now also merge the vault status into their rows.

**Verification:** `scripts/test-key-keeper-step5.js` (wired into `npm test`) uses fake HTTP only —
site fakes throw on anything unexpected and assert the read-only calls (Facebook GET, Bonanza
`getCategories` with no cert/token in the body), rejected/network cases save nothing, the stored
row is ciphertext behind the real encryptor, results never contain a pasted value (last 4 only),
retest flips the row honestly, the route is owner-guarded, and Buddy output is secret-free. One
existing label pin in `scripts/test-social-connections.js` was updated for the plain statuses.
Browser smoke loaded `/connected-accounts`, `/command`, `/start` and `/stock` (all 200; the
Connections rows render with Add key forms) and confirmed the new route requires a session.

## DONE — Step 6: MANY YOUTUBE CHANNELS (per-channel vault slots)

Josh can connect several YouTube channels (Cards, Diecast, brand accounts …), each its own vault
slot with its own refresh token, name, thumbnail and subscriber count — keyed by `channel_id` in
`social_media_credentials` (`supabase/migrations/202612300001_youtube_channels.sql` re-keys the
unique constraint to `(user_id, platform, channel_id)`).

* **Per-channel selection at connect time.** After Josh signs in to Google,
  `pages/api/oauth/[platform]/callback.js` stores each returned channel as pending, redirects to
  Connected accounts with `youtube_select=1`, and the screen's pending picker shows thumbnail +
  name + subscriber count so Josh picks exactly one channel (`pages/api/social/youtube/select-channel`
  GET/POST finalizes it into its own vault slot).
* **Connected-accounts channel list.** `/connected-accounts` renders one panel per connected
  channel: thumbnail, name, subscriber count, plain status, last real upload, Re-check and Remove
  buttons ("Add another YouTube channel" starts the sign-in flow). Remove deletes just that
  channel's vault slot (`pages/api/social/disconnect` takes an optional `channelId`).
* **Per-channel status.** `pages/api/social/youtube/status` returns per-channel
  connected/expired/checking_again/not_connected plus last real upload — identity reads only,
  never posts, never prints a token. Buddy got `youtube_channels`
  (`lib/buddy/tools.ts`, wired in `lib/buddy/server.ts`) that lists channels and hands the Google
  sign-in link; covered by `MAX_MISSING_ACTION_ROUTES` unchanged at **113**, docs and Checker
  registry updated.
* **Editable channel-to-item mapping.** Posting and the video calendar pick among Josh's connected
  channels so Cards go to Cards and diecast go to Diecast.
* **`invalid_grant` → plain words.** YouTube's Testing-mode refusal shows the plain sentence about
  the Google app being in Testing mode where refresh tokens die after 7 days; no raw Google error
  code anywhere.
* Fake HTTP only in tests; never print tokens; added lines scanned for secrets; small commits,
  pushed early (Phase 1 f04aaa9) and at end; this entry appended.

No real site was called and nothing was posted by tests.

---

## NEXT

* **6 — legacy connectors read the vault**: the Bonanza/Facebook listing connectors still read
  server `.env` values when present. Reading the pasted vault keys inside those connectors (so a
  vault-only setup posts without any server `.env` copies) is the follow-on, not part of Step 5.

---

## Stock Photo Finder (follow-up job, completed)

Built on top of the same stock system (no second photo system):

- `lib/stockPhotoFinder.js` — search + licences + tap-to-use apply. Free
  sources first: Openverse `license_type=commercial`, Wikimedia Commons
  free licences only, and the existing barcode catalog lookups
  (`lib/productLookupService.js`) used for search words; a catalog image
  is offered only when its reuse licence is stated (Open Food Facts
  images are CC BY-SA per its terms). Retailer/brand images with no stated
  reuse licence are never offered. 3-6 candidates, deduped, each with
  source + licence in plain words.
- Only condition exactly **New / New with tags** is eligible. Used items
  show the plain warning (eBay needs real photos of the actual item; a
  stock picture is reference only) and never trigger a search.
- Apply is tap-only (never automatic): the chosen photo becomes photo 1,
  Josh's own photos stay after it and are never removed
  (`stockList.stockPhotoChanges` — refuses plainly when already present
  or the photo set is full), and the approval is sent back like other
  photo changes. Source + licence are stored with the photo in the new
  `products.photo_sources` JSONB (`202612280001_stock_photo_sources.sql`;
  queries fall back tier-by-tier until applied). The blocked Base Set 2
  Charizard 4/130 is refused before search/save and never named.
- `pages/api/stock/find-photo.js` (owner-only) + the **Find stock photo**
  button/picker on `/stock`, and Buddy `stock_photo_finder`
  (search lists candidates; use prepares ONE Confirm card executed by
  `confirm.ts` with a fresh server-side search — no URL from chat is
  trusted). Parity: `MAX_MISSING_ACTION_ROUTES` stays **113**, this route
  is covered.
- Tests: `scripts/test-stock-photo-finder.js` (fake HTTP only; real data
  only, no fake images; nothing auto-applies). Full `npm test` green.

---

## Key Station (follow-up job, completed)

One screen — **Key Station** (`pages/key-station.js`) — over the existing
Buddy browser (`lib/buddy/browser.js`), the encrypted vault
(`lib/tokenManager.js` via `lib/stationCredentialVault.js`, with
`lib/vault/credentialVault.js` extended as the generator facade), and the
Connections screen. No second browser, no second vault.

- `lib/keyStation.js` conducts each job in the one persistent Buddy
  browser: it fills **only** non-secret fields from saved settings (shop
  name, business name, category, public contact line), and types a
  password **only from the vault** — saved earlier, or freshly
  generated+saves there on sign-up (`fillVaultPassword` in the browser,
  value never logged/returned). Passwords Josh types himself are never
  captured. Codes, CAPTCHAs, payment, terms, consent and email always
  stop the run at a plain **Waiting for YOU** step; the screen shows a
  big Your-turn banner and Josh acts in the same window, then taps
  **Done, continue**. Buddy never solves robot checks, never accepts
  terms/consent, never enters payment details.
- Screenshots: secret pages (password/code/card fields) send **no**
  picture while Buddy drives (`screenshotSkipped`) and a blurred one in
  takeover (`sensitiveBlur`, honored by BuddyBrowser too). The Station
  polls every second. Plain failures say what happened.
- Finishes reuse the existing OAuth paths: eBay via the proven
  `finishEbayReconnect` handoff; socials via the same
  verify → exchange → store steps as the OAuth callback, then the keeper
  row is marked Working. Asking in the Station ("make me a new YouTube
  account") is the permission — no Confirm card; the step list shows the
  site and email used.
- Upgrades: (a) alert Reconnect links (`phoneReconnectPath`,
  `reconnectPath`, posting fixUrls, checker/auto-reconnect links) open
  `/key-station?site=…&mode=reconnect` already on that site's job;
  paste-key sites stay on Connections Add key. (b) Successful runs save
  a plain recorded step list per site+mode
  (`.key-station-steps.json`, gitignored); the next run shows it first.
- Buddy `key_station` tool (status/start/continue) + navigation entry;
  parity `MAX_MISSING_ACTION_ROUTES` stays **113**. Vault data stays in
  Supabase; browser profile and recorded steps stay gitignored.
- Tests: `scripts/test-key-station.js` (scripted fake browser + fake
  vault only; nothing launches Chromium or posts live). Full
  `npm test` green.
