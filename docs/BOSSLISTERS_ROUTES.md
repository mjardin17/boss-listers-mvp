# Boss Listers ↔ Empire OS route contract

Version: `2026-12-18.3`. The exact ordered contract field list is `EMPIRE_CONTRACT_FIELDS` in `lib/empireContract.js`; its SHA-256 digest is served by `GET /empire/contract-version` as `fieldListHash`.

## 1. Sales — `GET /empire/sales`

Response includes `ok`, `sales`, `sources`, and `needsShipping`.

- `sources` is an object with `ebay` and `otherSites` entries. Each entry contains boolean `ok` and `complete`.
- Each item in `sales` contains `soldAt`, `marketplace`, and `sku` (null is used when no SKU is available). Legacy aliases may also be present.
- `needsShipping` is an array of safe order summaries.
- For a stale last-good result, the response sets `complete:false`, includes `cachedAt`, and carries safe `notes`.

## 2. Issues — `GET /empire/issues`

Response includes `ok`, `issues`, `complete`, and `notes`. Every issue contains `label`, `title`, `action`, and a relative in-app `url`. Additional summaries may be included but buyer data and untrusted raw issue text are omitted.

## 3. Card Brain — `GET /api/empire/card-brain`

Response includes `counts` and `confirmed_lessons`. `counts` is an object with `total`, `confirmed`, and `needs_review`. `cards` may be included as a compatibility collection.

## 4. Builder run — `POST /empire/builders`

Request body: `{ "action":"run", "chatName":"<saved chat name>" }`.

Response fields are top-level (not nested under `builder`):

```json
{"stage":"done","reply":"Completed.","message":"Builder run completed.","sent":true,"runId":"run-123"}
```

`stage` is one of `done`, `needs_approval`, `needs_josh`, `no_box`, `timeout`, or `failed`. The implementation does not reflect arbitrary Buddy response text, preventing buyer data or credentials from escaping.

## 5. Decisions — `POST /empire/{shipping,repricing,ads}/{approve,decline}`

A request identifies the proposal with `id` (or the existing `decision_id` alias). Success includes `ok`, `id`, `decision`, and `applied`. Error responses include `ok:false`, a safe `error`, and `applied:false`. Unknown IDs return `404`; already decided/claimed records return `409`. Shared and edit keys are required. Declines never call a selling site, and approvals are at-most-once.

## 6. Contract version — `GET /empire/contract-version`

Authenticated response: `{ "ok":true, "version":"2026-12-18.3", "fieldListHash":"<64 lowercase hex characters>" }`. The hash is SHA-256 of the ordered field-list array; it changes when that list changes.

## 7. Buddy browser — `POST /api/buddy/browser`

The independent Buddy key is required. Successful responses contain `ok`, `task_id` (nullable), and `status`; arbitrary browser output is never returned. Missing Buddy configuration returns `503`; a wrong/missing request credential returns `401`.

## 8. Auth, cache, and privacy rules

Shared routes use `EMPIRE_SHARED_KEY` / `X-Empire-Key`; edit routes additionally require `EMPIRE_EDIT_KEY` / `X-Edit-Key`. Missing shared-key configuration is `503`; wrong/missing request key is `401`. No secrets are read from query/body or returned. Buyer names, emails, addresses, phones, and raw buyer text are never serialized.

Read routes return by a 1.3-second internal deadline (under two seconds including JSON serialization). Slow selling-site reads use a tenant-scoped last-good cache and mark the response `complete:false` with `cachedAt`; write decisions are never served from a cached success. `/empire/health` is public; `/api/*` and `/empire/*` bypass optional page Basic Auth and retain route-level key checks.
