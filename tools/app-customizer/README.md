# BossListers App Customizer

The builder is at `/app-customizer`; owner sales events are at `/app-customizer-sales`. Generated customer copies are written under `customizer-output/` (gitignored). The generator writes only the explicit file map returned by `buildCopy()`; it never walks or copies the checkout, `data/`, `.env*`, uploads, or source tree. Its scanner checks every generated file for credentials, PII, and forbidden paths before writing.

## Stripe test setup

Set these only in the BossListers server environment (never in a browser bundle or copy):

- `STRIPE_SECRET_KEY` must begin `sk_test_`.
- `STRIPE_WEBHOOK_SECRET` is the signing secret for `/api/app-customizer/webhook`.
- `CUSTOMIZER_STARTER_PRICE_ID` and `CUSTOMIZER_PRO_PRICE_ID` are Stripe test-mode monthly price IDs.
- `APP_BASE_URL` is the public BossListers URL used for Checkout return links.
- `CUSTOMIZER_STARTER_MONTHLY_CENTS` is not needed; revenue is totaled from subscription webhook data.
- `CUSTOMIZER_ERROR_REPORT_TOKEN` is a high-entropy shared token, and each deployed copy needs that same token as a server-side environment variable plus `CUSTOMIZER_REPORT_URL=https://<BossListers-host>/api/app-customizer/report-error`.

Configure Stripe to send `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, and `customer.subscription.trial_will_end` events to the webhook. The webhook verifies Stripe's timestamped HMAC and stores only subscription status/amount/copy identifiers under the gitignored output directory. Trial-ending events make an email draft; nothing sends email. Referral code `BOSSFRIEND` adds 30 trial days to the standard 14-day trial. All checkout requests are test mode only.

## Updating existing generated copies

Run `npm run customizer:update`. The script rebuilds each generated copy from the current Customizer's allowlisted templates and feature configuration, removes deselected optional feature routes, and prints the slugs it changed. It does not deploy them; deployment remains an operator action.

## Scope

Generated output is a branded, isolated app starter containing the per-copy PWA identity, onboarding/demo/billing/cancel/referral pages and feature route stubs. Feature-specific route files are omitted when deselected. This is not a turnkey deployment: configure Stripe test resources, report token, public URL, hosting/domain, and customer-specific marketplace OAuth apps before inviting customers. Do not switch Stripe to live mode without a separate security and billing review.
