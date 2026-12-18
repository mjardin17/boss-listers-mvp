# Store Return: BossListers integration and local-merge hooks

This branch adds the BossListers side of Jardins Outpost's buyer-return workflow. The local working copy does **not** contain `lib/repeatBuyerEngine.js`, `lib/ads/tracking.js`, or `pages/api/cron/morning-run.ts`, nor the separate Lovable Outpost checkout/webhook. They are intentionally not recreated here. Use the hooks below when those local changes are merged.

## Before testing

Apply **manually** after review (not applied by this work):

- `supabase/migrations/202612220001_store_return.sql`

Set server-side environment values in the BossListers deployment:

- `STORE_RETURN_TENANT_ID` — the Jardins Outpost workspace UUID (falls back to `PLATFORM_OWNER_TENANT_ID`).
- `STORE_RETURN_API_KEY` — long random shared key, set only on the BossListers server and the Lovable site's server-side functions. Never expose in browser JavaScript.
- `STORE_RETURN_HASH_SECRET` — long random HMAC key for buyer and coupon lookup hashes. If omitted, `SECRET_KEY` is used. Code lookup hashes are HMACs; the coupon value is encrypted at rest so it can be shown again on a card/thank-you page.
- `STORE_RETURN_CRON_SECRET` — long random value for the BossListers morning endpoint.
- `OUTPOST_STRIPE_WEBHOOK_SECRET` — Stripe signing secret for the new BossListers webhook route if Stripe is configured to call it directly.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — the owner's existing mailbox SMTP settings. No API mail vendor is used. `SMTP_FROM` should be an address authorized by that mailbox.
- `APP_URL=https://nextjs-boilerplate-massgains1731-3174s-projects.vercel.app` — BossListers origin for consent, confirmation, unsubscribe and dashboard links.
- `JARDINS_OUTPOST_STORE_URL` — canonical HTTPS Jardins Outpost store origin (defaults to the current public store URL in the code).
- `STORE_RETURN_SIGNUP_URL` — optional absolute HTTPS URL to BossListers `/store-signup`; defaults to `${APP_URL}/store-signup`.
- `SHELFLINE_FEED_KEY` — separate long random key for Shelfline's read-only JSON feed.
- `AUDIENCE_FINDER_URL` — HTTPS origin of the Audience Finder deployment (not the endpoint path).
- `AUDIENCE_FINDER_API_KEY` — server-side Audience Finder key.
- `JARDINS_INSTAGRAM_HANDLE`, `JARDINS_TIKTOK_HANDLE`, `JARDINS_FACEBOOK_HANDLE`, `JARDINS_YOUTUBE_HANDLE` — actual handles only; no sample handles are bundled.

The workspace owner can change discounts, code validity, loyalty points/reward, referral amounts, the optional top-buyer gift SKU, email/day limit, and minimum match score at `/store-return`. The default points and discount values are configurable starting defaults, not claims about a published promotion. Do not enable a free gift until the configured SKU is real and available.

## Checkout API contract (Lovable site calls BossListers server-to-server)

All requests below use `https://nextjs-boilerplate-massgains1731-3174s-projects.vercel.app` as the BossListers API origin and include `x-store-return-key: $STORE_RETURN_API_KEY`. The key stays on the Lovable server.

### Validate and reserve a buyer's next-store code

Before creating the Stripe Checkout Session, call:

```http
POST /api/store-return/redeem
Content-Type: application/json
x-store-return-key: <server-side shared key>
```

```json
{
  "code": "JARD-<20 uppercase hex characters>",
  "buyerEmail": "buyer@example.com",
  "checkoutRef": "<unique stable reference for this checkout attempt>",
  "currency": "USD",
  "cartItems": [{ "sku": "real-item-sku", "title": "real item title" }]
}
```

`cartItems` is required so the blocklist can reject Base Set 2 Charizard 4/130. A successful response contains a server-validated `discountType`/`discountValue` (or `giftSku`), the redemption ID and source site. Apply the discount to the actual eligible cart in Stripe; for fixed discounts, cap the discount at the payable subtotal. Put the same `checkoutRef` in Stripe session metadata as `store_return_checkout_ref`. Never trust a browser-provided discount amount or buyer identity. If session creation fails, call `POST /api/store-return/release` with that `checkoutRef` to release the reserved one-use code.

### Paid order, Stripe webhook and redemption

There are two supported ways to connect the successful order event; choose **one** primary path:

1. **Forward from the existing Lovable Outpost Stripe webhook** (recommended when it already performs other order work): after the existing Stripe signature verification and paid-session check, POST the verified session to `/api/store-return/order` with the shared server key. This records the order, awards points once, creates that order's next code/card, and confirms its reserved redemption if `checkoutRef` is present.
2. **Use BossListers' Stripe endpoint directly**: configure a Stripe webhook destination at `https://nextjs-boilerplate-massgains1731-3174s-projects.vercel.app/api/store-return/stripe-webhook` and set its signing secret as `OUTPOST_STRIPE_WEBHOOK_SECRET`. It handles `checkout.session.completed` and `checkout.session.async_payment_succeeded`, verifies Stripe's timestamped signature, records the paid order, and confirms the redemption.

Do not needlessly forward and configure the same event twice; order ingestion is idempotent, but the second integration adds an unnecessary webhook path.

For the existing Lovable webhook, add this block **inside its already-signature-verified paid-checkout branch**, after obtaining `session` and before returning the success response. Map `item` from the real Stripe line item/product metadata used by that checkout—do not invent a title, image or SKU:

```js
const returnResponse = await fetch(
  `${process.env.BOSSLISTERS_API_URL}/api/store-return/order`,
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-store-return-key": process.env.STORE_RETURN_API_KEY,
    },
    body: JSON.stringify({
      sourceSite: "jardins-outpost",
      sourceOrderId: String(session.id),
      sourceEventId: String(event.id),
      buyerEmail: session.customer_details?.email || session.customer_email || null,
      buyerId: session.customer ? String(session.customer) : null,
      currency: String(session.currency || "usd").toUpperCase(),
      total: Number(session.amount_total || 0) / 100,
      checkoutRef: session.metadata?.store_return_checkout_ref || null,
      stripeSessionId: String(session.id),
      paymentIntentId: session.payment_intent ? String(session.payment_intent) : null,
      item: {
        sku: realSkuFromYourCheckout,
        title: realTitleFromYourCheckout,
        category: realCategoryIfKnown,
        image_url: realHttpsImageUrlIfKnown,
        store_url: realHttpsItemUrlIfKnown,
      },
    }),
  },
);
if (!returnResponse.ok) throw new Error("BossListers Store Return order hook failed");
const storeReturnOrder = await returnResponse.json();
```

Replace the `real…` identifiers with variables already present in the Outpost webhook; the names above are explanatory placeholders and must not be sent literally. On success, `storeReturnOrder.nextPurchaseCode` and `storeReturnOrder.card.url` are available to the Lovable backend. Send the next code in the paid order's thank-you email, not in a pre-payment or marketing message.

The BossListers-only Stripe handler uses the equivalent data from Stripe `session.metadata` fields `item_sku`, `item_title`, `item_category`, `item_image_url`, and `item_url`. It intentionally does not invent missing item fields. The order event is idempotent by tenant + site + Stripe order ID; Stripe retries do not double-award points.

### Thank-you page/email lookup

After the signed webhook has completed, the Lovable backend can call:

```http
POST /api/store-return/checkout-complete
x-store-return-key: <server-side shared key>
Content-Type: application/json
```

```json
{ "stripeSessionId": "cs_…", "buyerEmail": "buyer@example.com" }
```

It returns `nextPurchase` (code, type, amount and expiry), plus loyalty and free-gift codes where applicable. The endpoint verifies both a stored paid session and the normalized buyer hash. Put `nextPurchase.code` and its real expiry in the order's thank-you email. Marketing sends still require explicit confirmed email consent; every BossListers SMTP message has an unsubscribe link.

## Printed inserts and rules

The complete site-rule table lives in `lib/storeReturn/siteRules.js` and must remain the sole policy source:

- eBay / Whatnot / Etsy: store link, one-use next-purchase code and source-tracked signup QR.
- Amazon: only the configured social handles. It does not print the store URL, a store code, QR, thank-you copy, or item footer.
- TikTok Shop / Poshmark / Mercari: thanks and same-site discount only; no Jardins Outpost link or signup QR.
- Unknown site: thanks-only fallback.

No card copy says “skip the fees”, “order direct”, or suggests the same listed item is cheaper elsewhere. The protected Charizard is rejected from order ingestion, checkout code redemption, Drop selection, and Audience Finder handoffs.

Print via the owner-only `card.url` returned by order ingestion or from `/store-return` → **Printable 4 × 6 insert cards**. Same-site offers are initially pending because this checkout has no native promotion API for TikTok Shop, Poshmark or Mercari. Create the actual promotion at the source marketplace, then use `/store-return` to record its real promotion ID as active. The print endpoint refuses a same-site card until that activation is recorded; it never prints an unverified marketplace coupon.

## Exact local-merge hooks requested

The following files were not present in this checkout; add these lines to the existing files when the local branch is joined. Keep the current domain/business logic and add only these integrations.

### `pages/api/cron/morning-run.ts`

At the top with the other imports:

```ts
import { runDropOfTheDay } from "../../../lib/storeReturn/dropOfTheDay";
```

After the existing morning jobs have completed for the Jardins Outpost tenant, before the handler returns its summary:

```ts
const storeReturn = await runDropOfTheDay({ tenantId: jardinsOutpostTenantId });
```

Include `storeReturn` in the existing JSON summary. Call once per tenant. This creates today's draft, sends only owner-approved drafts to confirmed subscribers, and processes the three reminders subject to the daily SMTP cap. The app also exposes `POST /api/cron/store-return` guarded by `x-cron-secret: STORE_RETURN_CRON_SECRET` for isolated scheduling/testing.

### `lib/repeatBuyerEngine.js`

At the top:

```js
const { recordRealOrder } = require("./storeReturn/orders");
```

Immediately after the existing engine has persisted a **real paid** marketplace order and resolved its real buyer identity (not while merely matching/predicting a buyer), add:

```js
const buyerOffer = await recordRealOrder({
  sourceSite: order.marketplace,
  sourceOrderId: String(order.marketplaceOrderId),
  sourceEventId: order.eventId ? String(order.eventId) : null,
  buyerEmail: order.buyerEmail || null,
  buyerId: order.buyerId || null,
  currency: order.currency || "USD",
  total: Number(order.total),
  paidAt: order.paidAt,
  item: {
    sku: item.sku,
    title: item.title,
    category: item.category || null,
    image_url: item.image_url || null,
    store_url: item.store_url || item.listing_url || null,
  },
});
```

Map those right-hand-side names to the engine's real order/item fields. `recordRealOrder` needs a stable source order ID and either the real buyer email or stable marketplace buyer ID. Call only once the sale is paid. The returned code is hashed and stored against that source site and buyer; for a same-site insert the actual marketplace promotion must be active before printing as described above.

### Existing Lovable Outpost Stripe webhook

Inside its existing verified paid-checkout branch, add the server-to-server `/api/store-return/order` POST block from **Paid order, Stripe webhook and redemption** above. That block also calls `recordRedemptionOrder` through the order API when `checkoutRef` is supplied. Do not call it before Stripe signature verification, and do not include raw store API keys in the browser bundle.

### Existing Item Follower commercial/sold hooks

After the existing commercial step has produced a **completed** public video URL (not while rendering or after a failed render), add:

```js
const { sendFinishedCommercial } = require("./storeReturn/audienceFinder");
await sendFinishedCommercial({
  sku: follower.sku,
  title: product.title,
  description: product.description,
  category: product.category,
  condition: product.condition,
  price: product.price,
  image_url: product.image_url,
  store_url: verifiedLiveStoreUrl,
  commercial_url: completedCommercialUrl,
}, { tenant: follower.tenant_id });
```

At the existing authoritative sold transition (after the store's sold event is verified and inventory/order state is saved), add:

```js
const { notifyItemSold } = require("./storeReturn/audienceFinder");
await notifyItemSold({
  sku: soldItem.sku,
  title: soldItem.title,
  category: soldItem.category,
  sold_at: verifiedSoldAt,
}, { tenant: tenantId });
```

Both helpers send `POST /api/campaign/audience/intake` or `/api/campaign/audience/sold` beneath `AUDIENCE_FINDER_URL`, with `Authorization: Bearer AUDIENCE_FINDER_API_KEY`, an idempotency key, and a small item-only payload. They skip without error when either Audience Finder environment value is unset, and reject the protected Charizard. The referenced `ai-orchestra/docs/AUDIENCE_FINDER.md` was not in this local checkout; this code uses the paths and inputs named in the request, so confirm its receiving schema when the `ai-orchestra` checkout is joined.

## Email list and reminders

- Public form: `/store-signup`; source query fields `site`, `card`, `code`, and `social` are saved as attribution. The buyer must check a clear consent box and click a confirmation email before marketing sends.
- BossListers API endpoints: `POST /api/store-return/signup`, one-time `GET /api/store-return/confirm?token=…`, and one-click `GET`/`POST /api/store-return/unsubscribe?token=…`.
- Subscriber email is stored for sending; buyer/order matching uses HMAC hashes. Raw discount codes in storage are encrypted; QR and source-code attribution persist only a keyed hash.
- Drop/reminder sends use the owner's SMTP mailbox, atomic per-day tenant cap and idempotency keys. `runDropOfTheDay(options)` also sends reminders for codes expiring within 72 hours, confirmed subscribers' exact favorite categories when new stock appears, and a single “we miss you” after 60 days since a paid order.
- Never import a paid AI/email provider into this module.

## Loyalty, dashboard and Shelfline

- One point is earned per configured currency unit by default; award/reward crossing is atomic per paid order. The owner can set accrual, reward threshold/value, repeat-discount step/cap/expiry, referral give/get amounts, free-gift SKU and top-buyer order threshold.
- `POST /api/store-return/loyalty` is a server-only lookup for the supplied buyer email and returns current balance, unused reward codes and the buyer's reusable referral code. A referral code is eligible only for a buyer with no earlier paid Jardins Outpost order; after the first qualifying paid order, the friend receives the configured amount and the referrer gets the configured give amount. A database-locked issuance RPC and unique index prevent concurrent webhook retries from creating duplicate referrer rewards.
- `/store-return` shows per-source-site distinct-buyer return rate, opt-in/code/loyalty counts, Drop drafts, owner-set values, printable cards and pending marketplace promo activations. The “came back” rate requires a later paid Jardins Outpost order with the same buyer hash.
- Shelfline should read the private JSON endpoint `GET /api/store-return/shelfline` with `x-shelfline-key: SHELFLINE_FEED_KEY`. It contains `social_posts`, `audience_places`, `inbox_items`, `codes`, `signups`, and `loyalty`. Buyer email and full coupon values are not included. This is separate from `/feed.csv`, which remains the Google Shopping product feed.

## Tests and operational limit

The new tests use fake Supabase/Stripe/SMTP/Audience Finder responses; they do not send email or create live marketplace/Stripe promotions. The migration is not applied and no live Store Return checkout, email, or Audience Finder call has been verified. After local merge, run the full test suite, apply the migration in a reviewed database window, configure server-only env vars, then test with one legitimate order and a real in-stock item (never Base Set 2 Charizard 4/130).
