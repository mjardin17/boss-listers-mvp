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

## NEXT

* **2 — scheduled social checks**: run the live read-only social account checks on the schedule so a
  dead login is found and reported by itself, not discovered on a posting day.
* **3 — Pinterest OAuth + board picker**: connect Pinterest once from the app and pick the board in a
  picker (no more hand-set `PINTEREST_BOARD_ID`).
* **4 — phone alerts**: one plain-words phone alert when something really needs Josh (and one when it
  is fixed), never for Amazon/Etsy/TikTok Shop.
* **5 — one Connections screen with last real post proof**: a single screen that shows each site, its
  state, and the proof of the last real post that went out through it.
