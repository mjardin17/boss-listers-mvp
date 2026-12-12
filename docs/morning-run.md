# Morning Run

Morning Run reuses the existing seller workflows and stores one tenant-scoped report per local calendar day. Apply `supabase/migrations/202612120003_morning_run.sql` before enabling the scheduled endpoint.

## Schedule and environment

`vercel.json` invokes `/api/cron/morning-run` hourly. The route gates execution to 6:00 a.m. in `MORNING_RUN_TIMEZONE` (defaults to `America/New_York`) so daylight-saving changes do not shift the run. Configure Vercel's `CRON_SECRET` (or `MORNING_RUN_SECRET` for a non-Vercel caller), `PLATFORM_OWNER_TENANT_ID`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`. The route rejects unauthenticated calls and the database enforces tenant-scoped reads for Buddy Live.

## Run order

1. Existing safe-auto inventory count sync
2. Existing stale-inventory price-drop proposals (true relisting is not exposed by the channel connector)
3. Existing cross-post draft proposals
4. Existing inbox read and reply-draft composer (drafts only; never sends)
5. Existing sourcing trend finder (never purchases)
6. Existing Connection Keeper snapshot and health check
7. Existing `morning_money` read/report

Each step retries once. A final failure is recorded in the durable Morning Run report, saved with Buddy's lesson helper, and forwarded to Buddy Lounge when configured; later steps still run. Price changes and cross-posts remain explicit approval actions. Buddy Live shows one combined report with approval/review links and direct confirmation buttons for supported actions.
