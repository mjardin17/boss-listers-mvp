# Card Vault, background removal, and Showcase reels

## What the workflow does

- Hosted background removal runs PhotoRoom first and falls back to Leonardo.Ai. The original photo is not overwritten in the browser. The UI shows both a transparent PNG cutout and an opaque white-square preview, with an Undo / keep-original action.
- Card Vault records are private to the authenticated customer. Front/back originals and an optional cutout are stored in the private `card-vault` Storage bucket; card facts must be confirmed before a reel can be made.
- A reel is rendered from the customer's confirmed vault facts, stored back in that customer's private folder, and made available through a one-hour signed download URL. Rendering does not list or post anything.
- A card price is omitted unless the customer explicitly enters one. Provider market estimates from Card Scan are not sent to the vault.

## Server configuration

Set these in the server environment only; never expose provider/service-role keys through `NEXT_PUBLIC_*` variables:

```env
SUPABASE_URL=https://<project>.supabase.co
SUPABASE_ANON_KEY=<public anon key>
SUPABASE_SERVICE_ROLE_KEY=<server-only service role key>
PHOTOROOM_API_KEY=<PhotoRoom key>
LEONARDO_API_KEY=<Leonardo key>
```

The service-role key is used only by the persistent per-tenant budget limiter. Vault rows and private media requests use the customer's own Supabase access token and RLS.

Requests are capped per tenant at 10 background-removal requests per hour and 3 reel renders per hour. A removal request can call the fallback provider after a primary failure, so it may incur up to two provider calls. The limiter calls the service-role-only `consume_rate_limit` RPC from migration `0005_listings_and_storage.sql`; production fails closed if the persistent limiter is unavailable.

## Database rollout

`supabase/migrations/0012_card_vault.sql` is intentionally **not applied** by this branch. It creates the `card_vault` table, private Storage bucket, and user-folder policies. Apply it only after the target Supabase database is available and the migration/code have been reviewed and validated. Existing rate-limit migration `0005_listings_and_storage.sql` must already be present.

## Routes

- `POST /api/omni-lister/remove-bg` — authenticated hosted removal; returns `cutoutDataUrl` and `whiteSquareDataUrl` without changing the source photo.
- `GET /api/card-vault` — lists only the caller's cards and returns expiring signed previews.
- `POST /api/card-vault` — saves originals, optional cutout, confirmed facts, and only an explicitly supplied price.
- `POST /api/card-vault/:id/reel` — validates ownership/review state, renders the 1080×1920, 30 fps, 360-frame composition, stores the MP4 privately, and returns a signed download URL.
- `GET /api/card-vault/:id/reel` — signs the existing private reel for download.

## Validation and external-provider caveats

Run `npm test`, `npm run typecheck`, and `npm run build`. Synthetic image tests exercise the output normalization and mocked provider fallback; the synthetic card fixture is clearly labelled and has no price. A local Remotion render can be smoke-tested with:

```bash
CARD_VAULT_FILE=scripts/fixtures/card-vault-oddish.json \
  node scripts/render-card-showcase.mjs card-oddish-lost-origin-test
```

No real PhotoRoom or Leonardo request, Supabase migration/storage call, or authenticated server render is part of the local tests. Verify both provider payloads and image quality with authorized staging credentials before enabling paid production traffic. The reel route uses Remotion's Node renderer and Chrome Headless Shell; the host needs the browser runtime libraries (including `libnspr4` and `libnss3`), writable temporary storage, and a function timeout long enough for a render. The local synthetic render passed after installing those libraries, but the target hosting runtime still needs its own end-to-end check. PhotoRoom's published Remove Background API price was $0.02/call when checked; Leonardo's migration documentation reported $0.1047/image. Recheck current provider pricing before rollout:

- <https://docs.photoroom.com/remove-background-api-basic-plan/pricing>
- <https://docs.leonardo.ai/docs/migrate-from-the-removebg-api-to-leonardoai>
