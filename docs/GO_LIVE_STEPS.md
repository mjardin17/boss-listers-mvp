# Go-live steps — real checks only

Status below is what the repository can establish without connecting to the production Supabase and Render accounts. **No production migration has been applied or production credentials inspected in this work session.** The Setup Guide remains the live source of truth and will not mark an item done unless its check succeeds.

## Ordered checklist

1. **Whatnot seller connection — left to verify in production.** The guide calls the real seller-account test endpoint through the existing Whatnot connector. If incomplete, open Connected accounts, connect/reconnect Whatnot, then tap Check again. A saved token by itself does not count.
2. **Pinterest connection — left to verify in production.** The guide loads the saved connection, refreshes credentials if needed, and requests a real Pinterest profile. If incomplete, check the Pinterest app setup and scopes, reconnect, then tap Check again.
3. **Empire keys — production values not inspected and never displayed.** The guide checks only whether `EMPIRE_SHARED_KEY`, `EMPIRE_EDIT_KEY`, and `EMPIRE_BOSSLISTERS_BUDDY_KEY` are configured. The server owner must set any missing variables in the server environment and redeploy. Never paste key values into chat or logs.
4. **Required database migrations — left to verify/apply.** The guide checks migration `202612180001` through its real stock-schedule table and Empire routes marker `202612250001` in the migration history. If `202612180001_stock_sync_schedule.sql` is missing, run the existing Supabase migration workflow after confirming its required sync route/Vault setup. If the Empire marker is missing, apply `202612250001_empire_routes.sql`. Do not apply migrations from this checklist without the owner's deployment authorization.
5. **Six-hour connection monitor — left to configure and verify in production.** Confirm Render service `boss-listers-launch-check` runs `0 */6 * * *`; configure `LAUNCH_CHECK_BASE_URL` and `LAUNCH_CHECK_CRON_SECRET` on the cron and its matching secret on the web service; apply `202612250001_empire_routes.sql` (which creates the monitor heartbeat table); then wait for a real run. The guide requires a heartbeat from the last six hours and reports warnings/failure as incomplete. If sites are flagged, reconnect them and wait for a clean monitor run.

## What is implemented and verified in code

- Setup Guide checks return only safe booleans/status, never key values or connector tokens. Unavailable checks stay unknown/incomplete and include an exact next action.
- The monitor writes aggregate status/counts only; it does not persist tenant IDs, credentials, buyer names, emails, addresses, or phone numbers.
- Approval actions use the existing connectors only when `EMPIRE_LIVE=1` and valid shared/edit keys are provided. A pending proposal is claimed once; attempts/results are persisted. Declines never contact a site. Unsupported actions return `applied:false` with a plain site-specific reason.
- Repricing undo uses the old price saved by the original action. Later sales can be reconciled to show days to sale and known profit in `what_this_decision_earned`.
- Tests use fake databases/connectors and do not post or list live marketplace data.

## Release validation (must pass before deployment)

- [ ] Full Node test suite: `npm test`
- [ ] Python test suites (repository scripts; see CI instructions)
- [ ] Production build: `npm run build`
- [ ] Type check: `npm run typecheck`
- [ ] `git diff --check`
- [ ] Production Setup Guide checks complete or explicitly triaged; do not claim configured based on repository files alone
