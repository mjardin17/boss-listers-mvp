# Empire OS route implementation and verification

Empire endpoints use `X-Empire-Key` with `EMPIRE_SHARED_KEY`. Writes also require `X-Edit-Key` with `EMPIRE_EDIT_KEY`. Buddy browser tasks use a separate `EMPIRE_BOSSLISTERS_BUDDY_KEY`, sent as a Bearer credential or the `bosslisters_session` cookie. Keys are never accepted in a query string or body, and only configured/not-configured flags are exposed.

| Route | Method | Access and status checks | Proving test |
|---|---|---|---|
| `/empire/sales` | GET | Shared key; 503 if unset, 401 if absent/wrong; live/synced sources report failures; unknown profit remains null | `sales return real order data, known profit, null unknown profit and linked-site status` |
| `/empire/issues` | GET | Shared key; open issues sorted by known deadline; source failures reported; unknown deadline is not fabricated | `issues are sorted soonest-first and expose only safe summaries` |
| `/empire/builders` | GET | Shared key; source read failures become notes; response contains safe chat/run metadata only | `builders report unavailable chat reads and hold sensitive prompts` |
| `/empire/builders` | POST | Shared + edit keys; 400 for invalid/over-400-char tasks; sensitive prompts held; resume submits saved run ID only | `builders report unavailable chat reads and hold sensitive prompts` |
| `/empire/{shipping,repricing,ads}/{approve,decline}` | POST | Shared + edit keys; IDs are strings up to 80 chars; unknown 404, duplicate 409; approvals only call a site when `EMPIRE_LIVE=1`; each attempt and result is persisted; decline never calls a site | `live repricing applies exactly once through the fake connector and restores the saved old price`; `approve with live mode off records an unapplied attempt and never calls the connector`; `approve without the edit key cannot read or call the fake connector`; `decline records the attempt and never invokes a live connector` |
| `/empire/repricing/undo` | POST | Shared + edit keys; only previously applied repricing with a saved old price; 409 if unavailable/already undone; live gate enforced | `live repricing applies exactly once through the fake connector and restores the saved old price` |
| `/api/buddy/browser` | POST | Buddy key only; 503 if unavailable, 401 wrong/missing key, 400 empty or >400-character task, generic 502 on remote failure | `Buddy authentication is separate and tasks are capped at 400 chars` |
| `/api/empire/card-brain` | GET | Shared key; saved Card Brain batch data only | `Card Brain route is key-protected and route prefixes bypass page Basic Auth` |
| `/empire/health` | GET | Public health response, excluded from page Basic Auth | `Card Brain route is key-protected and route prefixes bypass page Basic Auth` |

## Live decision behavior

- Repricing uses existing eBay, Etsy, Shopify, and Whatnot tenant connector authentication and updates one addressed offer/listing/variant. It reads and stores the old price first. Unsupported sites and malformed proposals return `applied:false` with a site-specific reason.
- Shipping currently submits an eBay order fulfillment with the approved carrier, tracking, and line items; it does not purchase a label. Other sites report an unsupported reason and are not touched.
- Ads updates the bid percentage on an existing eBay promoted listing ad. Other sites report an unsupported reason.
- The compare-and-set `pending → applying` claim prevents a second approval from applying twice. `applied` is true only after a site accepts the write. All action attempts/results are retained in the decision record.
- Repricing saves the prior price for `/empire/repricing/undo`. After the affected SKU/listing appears in a later tenant order, `/empire/sales` records and returns the elapsed days and known realized profit as `what_this_decision_earned`.

## Guide checks and privacy

- Setup Guide steps use a live Whatnot seller check, a saved Pinterest credential plus profile read, boolean-only checks for Empire keys, database checks for migrations, a configured Render six-hour cron schedule, and the most recent recorded monitor run. Unknown/unavailable checks stay incomplete and say what to check next.
- `202612180001_stock_sync_schedule.sql` is checked by reading the created `stock_sync_schedule` row. Empire route storage and its monitor heartbeat table are created by migration `202612250001`.
- Sales/issues omit buyer identity/contact fields and free-form raw issue text. Buddy responses omit arbitrary remote output. Errors are generic; route catch blocks do not log upstream bodies or secrets.
- `/api/*` and `/empire/*` bypass optional page Basic Auth. API routes enforce their own keys; `/empire/health` remains public.

## Manual database setup

Apply the migrations in ascending order with the existing Supabase migration workflow:

1. `202612250001_empire_routes.sql` — builder runs, decisions, attempts, repricing outcomes, route-migration marker, and the safe connection-monitor heartbeat table.

The original `202612180001_stock_sync_schedule.sql` is separate and is checked by the guide. Do not create duplicate migration versions. Buddy chats can be read from `buddy_saved_chats` or `EMPIRE_BUDDY_SAVED_CHATS_URL`; unavailable chat reads are reported, never fabricated.

## Verification commands

Run `node --test tests/empire-decisions.test.js tests/empire-routes.test.js` for fake-connector/route coverage; no marketplace writes run in tests. Full checks are `npm test`, `npm run build`, `npm run typecheck`, and `git diff --check`.
