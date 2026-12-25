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

## NEXT

* **4 — phone alerts**: one plain-words phone alert when something really needs Josh (and one when it
  is fixed), never for Amazon/Etsy/TikTok Shop.
* **5 — one Connections screen with last real post proof**: a single screen that shows each site, its
  state, and the proof of the last real post that went out through it.
