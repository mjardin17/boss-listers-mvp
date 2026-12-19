# Launch day checklist

Keep secrets in Render/Supabase secret settings—never paste their values into chat, a ticket, or a screenshot. Run this checklist from the release branch; the app code and sync routes must be live before the stock-sync cron is enabled.

## 1. Deploy and confirm the routes

- Deploy the release to the production web service. Confirm `/api/cron/stock-sync` is live (a `GET` should return **405**, not a network/404 error).
- Confirm `/api/cron/launch-check` is deployed. Do not apply `202612180001_stock_sync_schedule.sql` until the sync route is live and the secrets below are configured.

## 2. Set production environment variables

In the BossListers web service, set the required names (values stay private):

- **Supabase:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `PLATFORM_OWNER_TENANT_ID`, `SECRET_KEY`.
- **Stripe billing:** `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`. For the Outpost order hook, also set `OUTPOST_STRIPE_WEBHOOK_SECRET`, `STORE_RETURN_API_KEY`, and `STORE_RETURN_HASH_SECRET` as applicable to the chosen webhook flow.
- **Owner SMTP:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`. Keep double opt-in enabled; test with an address you control.
- **Pinterest:** `PINTEREST_APP_ID`, `PINTEREST_APP_SECRET`, `PINTEREST_API_ENV`, and canonical HTTPS `APP_URL`.
- **eBay:** `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_RUNAME`, `NEXT_PUBLIC_EBAY_CLIENT_ID`, `NEXT_PUBLIC_EBAY_RUNAME`, `EBAY_ENVIRONMENT`.
- **Etsy:** `ETSY_KEYSTRING`, `ETSY_SHARED_SECRET`, `ETSY_REDIRECT_URI`, `NEXT_PUBLIC_ETSY_KEYSTRING`, `NEXT_PUBLIC_ETSY_REDIRECT_URI`.
- **Cron:** `STOCK_SYNC_CRON_SECRET`, `POST_CHECK_CRON_SECRET`, `STORE_RETURN_CRON_SECRET`, `LAUNCH_CHECK_CRON_SECRET`.

Set both the app-side `STOCK_SYNC_CRON_SECRET` and the matching Supabase Vault secret `stock_sync_cron_secret`. In Vault, set `stock_sync_url` to the production `/api/cron/stock-sync` URL. Never put secret values in the migration file.

## 3. Apply migrations in the safe order

1. Run `npm run launch-check` and review its ordered migration report. Confirm the applied-state source is authoritative (`SUPABASE_DB_URL` plus `psql`, or `SUPABASE_MIGRATIONS_APPLIED` populated from `supabase migration list --linked`). If it says **unverified**, do not assume a migration is applied.
2. Apply pending migrations earlier than `202612180001_stock_sync_schedule` in ascending filename order.
3. Verify the live sync route and both Vault/app secrets. Then apply `202612180001_stock_sync_schedule.sql`. It will schedule nothing if Vault values are missing when it runs.
4. Apply all later pending migrations in ascending filename order, including self-healing/connection health, Pinterest, Store Return, and `202612230001_launch_monitor_pinterest_health.sql`.
5. Re-run `npm run launch-check`. Confirm migration status is current and **STOCK-SYNC AUTORUN: YES**. If the database cannot be queried from the workstation, set `STOCK_SYNC_SCHEDULE_ENABLED` only after independently verifying the active `stock-sync-tick` job.

## 4. Connect and verify the launch features

- Connect the actual eBay, Etsy, and Pinterest accounts from **Connected accounts**. Check the channel shows a live connection; do not use a test token in production.
- Configure Stripe's billing webhook and, if using the direct Outpost path, the BossListers Store Return Stripe endpoint. Send one real test-mode event before enabling live checkout.
- Make one real, low-risk inventory sync and confirm the stock-sync job runs by itself. Do not rely only on the manual **Sync now** action.
- Configure SMTP and send a double-opt-in confirmation to your own address; verify unsubscribe works. Do not send marketing to unconfirmed signups.
- Open the dashboard. The scheduled connection monitor should run every six hours; expired/revoked eBay, Etsy, or Pinterest credentials and broken provider connections appear as a warning with a reconnect action. Confirm the Render `boss-listers-launch-check` cron service is active and has `LAUNCH_CHECK_BASE_URL` plus the same `LAUNCH_CHECK_CRON_SECRET` as the web service.

## 5. Final gate

Run `npm run launch-check`, `npm test`, `npm run typecheck`, and `npm run build`. Resolve every required missing-variable warning, pending migration, and unconfirmed stock-sync schedule before announcing launch. The command prints environment-variable **names and status only**, never values. The scheduled monitor records status only; it never stores or displays provider tokens.
