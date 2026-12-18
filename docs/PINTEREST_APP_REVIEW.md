# Pinterest Standard-access review guide

This integration adds Pinterest to the existing BossListers Channels connection and Item Follower workflow. It does not introduce a separate publishing queue. A workspace owner connects one Pinterest account, chooses or creates a board, then confirms a Pin for an already-approved Item Follower. The Pin uses the item's actual saved photo, title, description, live store listing URL, and descriptive alt text. The existing post checker reads the Pin back by Pin ID before the follower marks the step complete.

## App configuration and redirect URIs

Set these **server-side only** in the Vercel project (and in the local server environment when testing):

- `PINTEREST_APP_ID`
- `PINTEREST_APP_SECRET`
- `SECRET_KEY` (used to encrypt tenant credentials)
- `APP_URL` or `NEXT_PUBLIC_BASE_URL` to the canonical HTTPS production origin, for example `https://app.example.com` (origin only; no path or trailing route)
- `PINTEREST_API_ENV=trial` while using Pinterest Trial/Sandbox; change it to `standard` after Standard access is granted.

The redirect URI configured in Pinterest must match the value sent in OAuth exactly. Add these redirect URIs to the app:

1. Local development: `http://localhost:3001/api/channels/pinterest/callback`
2. Local development alternate host (only if used): `http://127.0.0.1:3001/api/channels/pinterest/callback`
3. Production: `https://YOUR_CANONICAL_VERCEL_HOST/api/channels/pinterest/callback`

For item 3, replace `YOUR_CANONICAL_VERCEL_HOST` with the exact hostname configured as `APP_URL` (or `NEXT_PUBLIC_BASE_URL`) in Vercel; do not enter the placeholder literally. For example, if the configured origin is `https://boss-listers.example.com`, the exact URI is `https://boss-listers.example.com/api/channels/pinterest/callback`. Preview deployments are not accepted as the production URI. The code uses `/api/channels/pinterest/callback` on both production and localhost:3001.

Never expose the app secret in browser code, a video, screenshots, source control, or an upgrade-form response. Tenant access and refresh tokens are encrypted at rest and scoped to the workspace. OAuth `state` is tenant/user-bound, expires after ten minutes, and is consumed once. The requested scopes are exactly `boards:read`, `boards:write`, `pins:read`, `pins:write`, and `user_accounts:read`. A callback lacking any requested scope is rejected.

### Trial and Standard API hosts

`PINTEREST_API_ENV` is the single switch for API base and token exchange:

- Trial: `trial` (default) → `https://api-sandbox.pinterest.com/v5`
- Standard: `standard` → `https://api.pinterest.com/v5`

Sandbox and production credentials/data are separate. After changing the environment, reconnect Pinterest so the account receives a token for the selected environment. Do not use a Trial token against production or a Standard token against Sandbox.

## Record the review video

Use a clean test workspace and a normal, genuine product record with a real photo and an already-live item-store URL. Never use the prohibited Base Set 2 Charizard 4/130 item, a stock image, a placeholder, or a fabricated product photo. Keep the browser on the actual connected app and avoid showing secrets, access tokens, unrelated customer data, or private account details. Record the following in one continuous walkthrough where practical:

1. Open BossListers **Channels / Connected Accounts** and show Pinterest as disconnected.
2. Click **Connect Pinterest**. Show the Pinterest consent page and the five requested permissions. Approve access in the designated review/test account.
3. Return to Channels and show **Connected as @username**. If demonstrating disconnect, do so only after the Pin proof is captured; reconnect before continuing.
4. Open an already owner-approved item in **Item Timeline**. Show its real item photo and the existing follower approval. Choose an existing board or create a clearly named review board.
5. Read the confirmation text, explicitly approve publishing, and submit once. Show the created Pin on Pinterest, including its image, item title/details, and destination link to the live store listing.
6. Return to Item Timeline and show the Pinterest step marked verified after the app reads the saved Pin back. Show the corresponding Pin link/ID where available.
7. If the reviewer asks to see disconnect, return to Channels, disconnect, and show the disconnected state. Do not publish another Pin just to demonstrate disconnect.

Use only a board and item intended for the review. Confirm the real store URL opens the matching listing before recording. Pinterest Trial may display sandbox/test behavior and is the configured default until Standard access is approved.

## Upgrade-form text (copy-ready)

**App function**

> Jardins Outpost BossListers is a seller-operated inventory and listing workspace. Its owner can connect a Pinterest business account, choose or create a board, and—after approving an item in the existing Item Follower—publish one image Pin for that item. The Pin uses the item's genuine product photo, title, description, accessible alt text, and link to its live store listing. The app stores Pinterest credentials encrypted per workspace, refreshes expiring credentials, and reads the created Pin back to verify the result. Publishing is owner-confirmed; the app does not publish Pins without that approval.

**Requested scopes**

- `boards:read` — display the connected account's boards so the owner can select the destination.
- `boards:write` — let the owner create a destination board from the app.
- `pins:read` — read a newly created Pin back by its ID to verify the publishing outcome.
- `pins:write` — publish the owner-confirmed image Pin to the selected board.
- `user_accounts:read` — retrieve the account username and display which Pinterest account is connected.

## Reviewer/operator checklist

- [ ] The exact production callback URI is registered and matches Vercel's canonical `APP_URL`/`NEXT_PUBLIC_BASE_URL` origin.
- [ ] Both app credentials and `SECRET_KEY` are configured only in server-side environment settings.
- [ ] Trial review uses `PINTEREST_API_ENV=trial`; after Standard approval, set `standard` and reconnect.
- [ ] Consent grants all five required scopes; Channels shows `Connected as @username` and offers Disconnect.
- [ ] Demo item has an authentic product photo, a valid live store URL, and is not Base Set 2 Charizard 4/130.
- [ ] The owner explicitly confirms the Pin and the follower step is read-back verified.
- [ ] No claim of live end-to-end Pinterest verification is made until the real app OAuth and Pin flow have been exercised.
