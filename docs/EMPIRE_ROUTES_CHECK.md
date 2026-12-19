# Empire OS route contract conformance

**Contract version:** `2026-12-19.1`

**Field-list SHA-256:** `cb90acbeaa6d1ca5e6962dd3d33cc84a690dead5189279daed39b7ea49230276`

**Canonical source:** `docs/BOSSLISTERS_ROUTES.md` (the exact supplied contract text)

**Examples:** `docs/empire-examples/`, captured by the fake-only route fixture.

## Field-by-field verification

| Route / operation | Contract fields and behavior | Implemented response | Verification | Status |
|---|---|---|---|---|
| `GET /empire/sales` | `ok`, `sources`, `sales`; source entries have `ok`, `count`, `error`; each sale has `id`, `sku`, `title`, `marketplace`, `price`, `fee`, `shipping`, `sold_at`, `ship_by`, `shipped`. | Source map is keyed by marketplace and includes the compatibility summaries `ebay` and `otherSites`; sale names and shipment values use the contract spellings. Buyer fields are excluded. | Fake-backed response fixture; field assertions; slow-source deadline/cache test. | ✅ |
| `GET /empire/issues` | `ok`, `complete`, `notes`, `issues[]`; each issue has `id`, `label`, `title`, `deadline`, `action`, `url`. | Incomplete reads return notes and `complete:false`; action links are HTTPS; issue text is normalized rather than copied from raw buyer/source data. | Fake-backed response fixture; required-field, HTTPS URL, ordering, and sensitive-text tests. | ✅ |
| `GET /empire/builders` | `ok`, `chats[]`; each chat has `id`, `name`, `account`. | Saved chats are returned with display name/account fields; unavailable fields are `null`, and unsafe labels are redacted. | Fake saved-chat connector fixture and builder route tests. | ✅ |
| `POST /empire/builders` — `action:"run"` | Request: `action`, `chatName`, `prompt`, `approved`. Response: `ok`, `builderOk`, `chat.{id,name}`, `prompt`, `reply`, `message`, `sent`, `runId`, `stage`. | Prompt length is limited to 2,000 characters; risky actions are held unless approved; response text is fixed/sanitized, and output always uses one of the six contract stages. | Fixture runs with fake builder service; tests cover contract response, approval hold, invalid input, and auth. | ✅ |
| `POST /empire/builders` — `action:"resume"` | Request: `action`, `runId`; resume reads a prior run and does not re-send its prompt. | Sends only the resume action and run ID to the fake builder service; `sent:false` in the fixture response. | Fixture includes a resume request/answer and asserts the run ID is retained without re-sending. | ✅ |
| `POST /empire/{shipping,repricing,ads}/{approve,decline}` | Request `id`; response `ok`, `route`, `id`, `decision`, `status`, `applied`. `404` unknown, `409` already decided; decisions require shared and edit keys. | The decision name is the requested verb, `status` reports the stored/current state, and errors stay unapplied. Site actions remain gated by `EMPIRE_LIVE`. | All six routes run against fake storage; tests cover success, 503, 401, 404, 409 and assert no live calls. | ✅ |
| `POST /empire/repricing/undo` | Safe undo result with `ok`, `error` when unavailable, and `applied`. | Missing, non-undoable, and live-disabled cases return safe unapplied errors. | Fake-backed route fixture and decision tests. | ✅ |
| `POST /api/buddy/browser` | Request `action:"run-task"`, `task` (max 400); response `ok`, `runId`; separate Buddy bearer/cookie credential. | Returns only an allow-listed run ID; browser output and buyer details are never returned. | Fake Buddy endpoint fixture; auth and 400-character limit tests. | ✅ |
| `GET /api/empire/card-brain` | `ok`, numeric-only `counts`, `confirmed_lessons[]` with `text`. | Tenant-scoped counts and text-only confirmed lessons; legacy `cards` stays as a compatibility field. | Fixture injects a fake Card Brain repository and asserts lesson/count fields. | ✅ |
| `GET /empire/health` | Public route; status is `healthy` or `degraded`, with `details.problems`. | Healthy response is public and includes an empty problem list. | Public health route test and build route check. | ✅ |
| `GET /empire/contract-version` | Authenticated `version`, `commitId`, exact sorted 63-name `fields`, and compact-JSON SHA-256 `hash`. | Version is `2026-12-19.1`; hash is `cb90acbeaa6d1ca5e6962dd3d33cc84a690dead5189279daed39b7ea49230276`. | Contract test asserts the exact field count, exact expected hash, version, commit ID, and auth statuses. | ✅ |

## Startup check, latency, and privacy

Next.js `instrumentation.js` runs a startup self-check over the fake-backed route-answer examples. It compares each of the 63 declared fields and logs exactly one plain line naming each missing field; it never logs response data or credentials. The contract test regenerates route answers with fake connectors and fails if committed examples drift. Refresh examples with `npm run empire:examples`.

Sales, issues, builders, and Card Brain reads use the bounded last-good response helper. Slow reads return under two seconds, set `complete:false` and `cachedAt`, include a safe note, and mark source reads as failed without adding non-contract `complete` flags inside source entries. No test lists or posts live marketplace content; `EMPIRE_LIVE` is disabled in the decision fixtures.

Shared routes use `EMPIRE_SHARED_KEY` / `X-Empire-Key`; decision routes additionally require `EMPIRE_EDIT_KEY` / `X-Edit-Key`; Buddy browser uses its independent bearer/cookie key. Keys are compared in constant time and never echoed or logged. The JSON examples and tests contain no secrets or buyer names, emails, addresses, or phone numbers.

## Verification commands

```sh
node --test tests/empire-contract.test.js tests/empire-decisions.test.js tests/empire-routes.test.js
npm test
npm run typecheck
npm run build
git diff --check
```
