# Empire OS route implementation and verification

This checklist tracks the Empire routes in Boss Listers. Empire API routes use `X-Empire-Key` and `EMPIRE_SHARED_KEY`; state-changing routes additionally require `X-Edit-Key` and `EMPIRE_EDIT_KEY`. Buddy browser tasks use `Authorization: Bearer …` or the `bosslisters_session` cookie with the separately configured `EMPIRE_BOSSLISTERS_BUDDY_KEY`. Secrets are never read from query parameters or request bodies.

| Route | Method | Access / response checks | Proving test |
|---|---|---|---|
| `/empire/sales` | GET | Shared key; 503 if disabled, 401 if absent/wrong, 200 for data; per-source status includes live-read failures; profit is `null` if any component is unknown | `sales return real order data, known profit, null unknown profit and linked-site status` |
| `/empire/issues` | GET | Shared key; 503/401 auth checks; 200 with actual open issue rows, deadline order and numeric `hours_left`; source failures are reported | `issues are sorted soonest-first and expose only safe summaries` |
| `/empire/builders` | GET | Shared key; 200; saved run/chat reads are distinguished from unavailable reads; only safe metadata is returned | `builders report unavailable chat reads and hold sensitive prompts` |
| `/empire/builders` | POST | Shared + edit keys; 400 for missing/over-400-character prompts; 202 for sensitive prompt held pending approval; resume uses saved builder ID/run ID and does not resend its prompt | `builders report unavailable chat reads and hold sensitive prompts` |
| `/empire/shipping/approve` | POST | Shared + edit keys; string decision ID up to 80 chars; 404 unknown, 409 already decided; `applied:false` because no marketplace write occurs | `decisions validate IDs, return 404/409 and keep applied false` |
| `/empire/shipping/decline` | POST | Same status/auth behavior as approve | `decisions validate IDs, return 404/409 and keep applied false` |
| `/empire/repricing/approve` | POST | Same status/auth behavior as approve | `decisions validate IDs, return 404/409 and keep applied false` |
| `/empire/repricing/decline` | POST | Same status/auth behavior as approve | `decisions validate IDs, return 404/409 and keep applied false` |
| `/empire/ads/approve` | POST | Same status/auth behavior as approve | `decisions validate IDs, return 404/409 and keep applied false` |
| `/empire/ads/decline` | POST | Same status/auth behavior as approve | `decisions validate IDs, return 404/409 and keep applied false` |
| `/api/buddy/browser` | POST | Buddy key only; 503 if unconfigured, 401 if absent/wrong, 400 for empty or >400-character task, 202 accepted, generic 502 on failure | `Buddy authentication is separate and tasks are capped at 400 chars` |
| `/api/empire/card-brain` | GET | Shared key; 503/401 auth checks; 200 from saved Card Brain batches | `Card Brain route is key-protected and route prefixes bypass page Basic Auth` |
| `/empire/health` | GET | Public health response; excluded from page Basic Auth | `Card Brain route is key-protected and route prefixes bypass page Basic Auth` |

## Data and privacy notes

- Sales are assembled from tenant-scoped synced orders and live, read-only reads for connected eBay, Etsy, Shopify, and Whatnot integrations. Unsupported or failed live source reads are exposed as `partial`/`unavailable`, not represented as a successful live read. Other linked marketplaces are still represented by synced order rows and a source status.
- Issues are built from saved return inbox/order rows, ordered by nearest known deadline. Missing dates sort last. Buyer fields and raw issue text are not included.
- Sales and issue response mapping omits buyer identity/contact fields. Builder/chat responses include IDs and timestamps only. Buddy responses omit arbitrary browser output. Route catch blocks return generic errors and do not log upstream response bodies.
- Decision approvals/declines only record the local decision. They do not call a selling-site write endpoint, so `applied` remains false. Updates are conditional on pending status to prevent duplicate decisions.
- Builder prompts requiring credentials or personal data are stored in `approval_required` state and not dispatched. Safe prompts are dispatched only when `EMPIRE_BUDDY_BUILDER_URL` is configured. Resume addresses an existing record and sends only its saved Buddy `run_id`, never the original prompt again. Buddy calls use `EMPIRE_BOSSLISTERS_BUDDY_KEY`.
- `/api/*` and `/empire/*` bypass the optional page Basic Auth matcher. API routes retain their own key checks; `/empire/health` remains public.

## Database deployment

The manually reviewed migration `supabase/migrations/202612180001_empire_routes.sql` creates the tenant-scoped builder and decision persistence tables. Apply it to the target Supabase project before using POST builders or decision routes. The route reads Buddy saved chats from `buddy_saved_chats`, or from the configured `EMPIRE_BUDDY_SAVED_CHATS_URL` using the Buddy key; when neither source is available, the route returns a note rather than fabricating chat records.

## Test command

The seven Empire acceptance tests are in `tests/empire-routes.test.js`, included by the repository's `npm test` wildcard. Run `node --test tests/empire-routes.test.js` for the focused checks, then `npm test`, `npm run build`, `npm run typecheck`, and `git diff --check` before release.
