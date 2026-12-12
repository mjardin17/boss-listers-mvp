# Morning Run

Morning Run reuses the existing seller workflows and stores one tenant-scoped report per local calendar day. Apply `supabase/migrations/202612120003_morning_run.sql` and `supabase/migrations/202612120004_repeat_buyer_outreach.sql` before enabling the scheduled endpoint.

## Schedule and environment

`vercel.json` invokes `/api/cron/morning-run` hourly. The route gates execution to 6:00 a.m. in `MORNING_RUN_TIMEZONE` (defaults to `America/New_York`) so daylight-saving changes do not shift the run. Configure Vercel's `CRON_SECRET` (or `MORNING_RUN_SECRET` for a non-Vercel caller), `PLATFORM_OWNER_TENANT_ID`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and a stable `REPEAT_BUYER_HASH_SECRET` (keep it unchanged to preserve opt-outs and weekly caps). The route rejects unauthenticated calls and the database enforces tenant-scoped reads for Buddy Live.

## Run order

1. Existing safe-auto inventory count sync
2. Existing stale-inventory price-drop proposals (true relisting is not exposed by the channel connector)
3. Existing cross-post draft proposals
4. Draft Pinterest, Facebook, and Instagram content for newly listed items (reuses the existing caption builder and approval poster; drafts only)
5. Existing inbox read and reply-draft composer (drafts only; never sends)
6. Repeat-buyer matching from real order history and newly listed stock; drafts are copy-only because the existing platform adapters support replies to existing conversations, not initiating promotional messages
7. Existing sourcing trend finder (never purchases)
8. Existing Connection Keeper snapshot and health check
9. Existing `morning_money` read/report

Before each configured step (including a retry), Morning Run reloads the recent Buddy lessons and applies recognized step-scoped fixes. For Sourcing Finder, a correction such as `Morning Run sourcing_finder fix: skip source Walmart; use fallback SearXNG` skips that source and ranks the named fallback first; the report records the applied fix. Lessons older than 30 days are ignored. Each step retries once. A final failure is recorded in the durable Morning Run report, saved with Buddy's lesson helper, and forwarded to Buddy Lounge when configured; later steps still run. Price changes and cross-posts remain explicit approval actions. Repeat-buyer drafts require two completed distinct orders and an exact category, brand, or size match on stock listed in the last seven days; they are capped at one queued draft per pseudonymous buyer per Monday-to-Sunday UTC week. Raw-order opt-outs, explicit STOP/unsubscribe inbox messages, and owner-marked opt-outs suppress drafts. Buyer identities are HMAC-pseudonymized with `REPEAT_BUYER_HASH_SECRET` plus the tenant ID. Buddy Live shows one combined report with approval/review links and direct confirmation buttons for supported actions.
