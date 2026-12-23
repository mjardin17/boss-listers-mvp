# Sign-in Hub — BossListers ↔ Shelfline Hand-off Contract

This document defines how BossListers and Shelfline (Joshua's Google AI Studio app)
share ONE site list for JOB-SIGNIN-HUB: one "Sign in once" screen for every site
Joshua uses. Shelfline reads the same list and the same sign-in statuses so both
apps show one consistent picture.

## Architecture principle

**One site list, defined once.** `config/sites.json` is the single source of truth.
Adding a site is ONE entry there — no code change in BossListers or Shelfline.

**Sessions only, never passwords.** No password, one-time code, or recovery code is
ever stored, logged, read, sent, or asked for by either app. Joshua types his
password himself on each site's own login page (in Buddy's browser, opened from
BossListers). BossListers persists only per-site sign-in status
(`signed_in | signed_out | never_checked | check_failed`) plus a timestamp, in
`data/signinSites.json` (gitignored, local-only).

## Shared site list

File: `config/sites.json` (version `2026-12-22.1`, 23 sites seeded).

Each entry:
```json
{
  "id": "ebay",
  "name": "eBay",
  "group": "marketplace",
  "loginUrl": "https://signin.ebay.com/",
  "signedInCheck": { "url": "https://www.ebay.com/", "visibleWhenSignedOut": "Sign in or register" },
  "notes": "..."
}
```

- `id` — stable key both apps use to match a site.
- `group` — `marketplace | social | ai | infrastructure | other`.
- `loginUrl` — where Buddy's browser opens when Joshua taps "Sign in". `check` means
  not yet confirmed (Shelfline and BossListers both show it as needing confirmation).
- `signedInCheck` — URL + indicator used to probe sign-in state. `visibleWhenSignedIn`
  = text present when signed in; `visibleWhenSignedOut` = text present when signed out
  (wins if both match). Never a password field.
- `notes` — plain words only; marks unsure URLs with `check`.

Groups: marketplace (eBay, Etsy, Amazon, Whatnot, Bonanza, WooCommerce, Payhip),
social (Facebook, Instagram, TikTok, Pinterest, YouTube), AI (Google AI Studio,
Perplexity), infrastructure (Supabase, Stripe, Vercel, GitHub, Google Merchant Center,
Meta for Developers, TikTok for Developers, Domain & Email Provider), other
(Shelfline, Arena, Antigravity, Lovable).

## Endpoints Shelfline calls on BossListers

### GET /api/connections/sites

Read-only. Returns the shared site list with each site's last-known sign-in status.
Shelfline calls this to render the same per-site status BossListers shows.

Request headers: `X-Empire-Key: <EMPIRE_SHARED_KEY>`

Response (200):
```json
{
  "ok": true,
  "count": 23,
  "sites": [
    {
      "id": "ebay",
      "name": "eBay",
      "group": "marketplace",
      "loginUrl": "https://signin.ebay.com/",
      "signedInCheck": { "url": "https://www.ebay.com/", "visibleWhenSignedOut": "Sign in or register" },
      "notes": "...",
      "status": "signed_in",
      "lastChecked": "2026-12-22T10:00:00.000Z"
    }
  ]
}
```

`status`: `signed_in` | `signed_out` | `never_checked` | `check_failed`.
Never returns passwords, tokens, credentials, or buyer data.

## Sign-out events (Shelfline reads from the Buddy Lounge)

BossListers runs a scheduled watcher (`/api/cron/signin-watcher`, guarded by
`SIGNIN_WATCHER_CRON_SECRET`) that polls sites whose status is `signed_in`, paced
sequentially. When a site no longer shows its signed-in indicator, BossListers:

1. Sets the site status to `signed_out`.
2. Posts `loungeActivity(kind: signin_expired)` to the Buddy Lounge so Shelfline can
   surface a "Sign in again" banner.

Shelfline reads these via `readLoungeActivity({ kind: "signin_expired" })` and matches
events whose title contains `: <siteId>`.

Example lounge activity:
```json
{
  "source": "bosslisters",
  "kind": "signin_expired",
  "title": "Sign in again: ebay",
  "text": "Signed out of ebay. Sign in again when you're ready.",
  "outcome": "unknown",
  "at": "2026-12-22T10:00:00.000Z"
}
```

## Sign out everywhere

BossListers has a "Sign out everywhere" action (guarded by the owner session) that:
- Clears Buddy's persistent browser profile (`.buddy-browser-profile`, gitignored,
  local-only — signed-in sessions live here, never committed).
- Resets every tracked site's status to `never_checked`.
- Posts a `signin_expired` lounge activity for every site that was `signed_in`.

No passwords are involved — nothing is stored to clear except signed-in state.

## What BossListers does NOT do

- No password, one-time code, or recovery code storage, logging, reading, sending, or asking.
- No credential values in `/api/connections/sites`, lounge activity, or logs.
- No automatic sign-in. Joshua signs in himself on each site's own login page.
- No writing to Shelfline. Shelfline only reads (site list + lounge activity).

## Shelfline setup (Joshua)

- Point Shelfline at BossListers' `GET /api/connections/sites` with `X-Empire-Key`
  set to the same `EMPIRE_SHARED_KEY` BossListers requires.
- Read `loungeActivity(kind: signin_expired)` from the Buddy Lounge to surface
  "Sign in again" banners per site.
- Treat `loginUrl: "check"` and `signedInCheck` marked `check` as unconfirmed —
  confirm the URL and indicator with Joshua before relying on them.

## Status honesty

A site shows `signed_in` or `signed_out` only after a real check against its own
sign-in indicator. Until checked, status is `never_checked` — never guessed.
Checks are paced (several seconds between sites) so no site is slammed.
