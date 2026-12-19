# Empire OS routes — contract conformance

Contract version: **2026-12-18.3**. The runtime hash is SHA-256 over the exported canonical field-list array in `lib/empireContract.js`; retrieve it from authenticated `GET /empire/contract-version`. See `docs/BOSSLISTERS_ROUTES.md` for the field contract and `docs/empire-examples/` for compact JSON examples.

## Field-by-field verification

| Route | Contract fields | Real response | Test | Status |
|---|---|---|---|---|
| `GET /empire/sales` | `ok`, `sales`, `sources.ebay.{ok,complete}`, `sources.otherSites.{ok,complete}`, `needsShipping`; each sale has `soldAt`, `marketplace`, `sku` | All listed names are serialized on success and auth/fallback responses. Existing aliases (`site`, `sold_at`, etc.) are retained. `sources` is an object, not an array. `needsShipping` is a safe list. | `GET /empire/sales` contract test checks real and error shapes, PII exclusion, and a <2s stale-cache response. | ✅ |
| `GET /empire/issues` | `issues[]` with `label`, `title`, `action`, `url`; response `complete`, `notes` | Generic safe issue summaries with relative action URLs; buyer fields and raw free text are not returned. `complete` goes false when a source failed or is partial. | `GET /empire/issues` contract test checks each issue field, completeness, notes, auth errors and buyer-data exclusion. | ✅ |
| `GET /api/empire/card-brain` | `counts`, `confirmed_lessons` | `counts` reports `total`, `confirmed`, `needs_review`; `confirmed_lessons` is built from tenant-scoped saved confirmations. `cards` remains as a compatibility field. | `GET /api/empire/card-brain` contract test checks success and auth-error shapes. | ✅ |
| `GET /empire/builders` | Safe saved builder/chat summaries | `ok`, `complete`, `builders`, `chats`, `notes`; identifiers/timestamps only. | Builders contract test. | ✅ |
| `POST /empire/builders` | Accepts `{ "action":"run", "chatName":"…" }`; top-level `stage`, `reply`, `message`, `sent`, `runId` | Exactly those five top-level keys, including validation/auth failures. Stage is limited to `done`, `needs_approval`, `needs_josh`, `no_box`, `timeout`, `failed`. Provider free text is not echoed. | Builders contract test includes success, invalid request and auth errors, with a fake Buddy endpoint. | ✅ |
| `POST /empire/{shipping,repricing,ads}/{approve,decline}` | Success: `ok`, `id`, `decision`, `applied`; failures: `ok`, `error`, `applied`; unknown `404`, repeat `409` | All six route handlers use the same validated shape. Declines do not call sites; claims prevent repeat applies. | Contract tests execute all six routes through fake Supabase/connector responses, including `503`, `401`, `404`, and `409`. | ✅ |
| `POST /empire/repricing/undo` | `ok`, `error` when unavailable, `applied` | Same key guard and stable result fields; live-disabled and unavailable paths remain `applied:false`. | Undo route contract test. | ✅ |
| `GET /empire/contract-version` | `version`, `fieldListHash` | Stable version and SHA-256 hash derived from the ordered runtime field list. Requires the shared key; response contains no key values. | Hash is recalculated from `EMPIRE_CONTRACT_FIELDS` in the contract test; disabled/wrong-key statuses checked. | ✅ |
| `GET /empire/health` | Public `{ok,status}` health response | `{ "ok": true, "status": "ok" }`; remains public. | Public health contract test. | ✅ |

## Latency and cached reads

Sales, issues, and builder-list reads return by the 1.3-second internal deadline (under two seconds including JSON response work). When an upstream site/source is slow, the handler returns the tenant-scoped last-good snapshot with top-level `complete:false`, `cachedAt` set to when that snapshot was taken, and a safe `notes` entry. Sales source `complete` flags are also set false on stale responses. Decision writes are deliberately never answered from cache; site-write calls have bounded timeouts so an uncertain write is not reported as applied.

## Auth, statuses, and privacy

- Shared reads/writes require `EMPIRE_SHARED_KEY` via `X-Empire-Key`; missing configuration returns `503`, wrong/missing request key returns `401`. Decision and builder writes additionally require `EMPIRE_EDIT_KEY` via `X-Edit-Key`.
- Decisions return `404` for an unknown ID and `409` when already claimed/decided. Every failure returns `applied:false`; keys are never accepted in query/body values.
- No response includes buyer names, emails, addresses, phone numbers, raw return text, or arbitrary Buddy output. Failures use generic messages; no credentials or request headers are logged.
- Contract and example tests use fake fetch/database/service responses only; no live marketplace listing or posting occurs.
- `/api/*` and `/empire/*` bypass optional page Basic Auth; routes still enforce their own key rules. `/empire/health` remains public.

## Decision behavior retained

Repricing uses existing site connectors and saves the old price for undo; shipping updates fulfillment only (no label purchase); ads updates existing eBay promoted listing rates. Unsupported site actions return `applied:false` with a plain site-specific reason. Later matching sales can carry `what_this_decision_earned` with elapsed days and known profit.

## Verification

`node --test tests/empire-contract.test.js tests/empire-decisions.test.js tests/empire-routes.test.js`, then `npm test`, `npm run typecheck`, `npm run build`, and `git diff --check`.
