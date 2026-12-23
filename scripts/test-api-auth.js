// Safety net for middleware.js: it exempts every /api/* route from the site
// gate, on the promise that each route enforces its own auth. This test makes
// that promise checkable: every file under pages/api must either call an auth
// helper or be on the reviewed PUBLIC allowlist below. Adding a new open route
// requires a deliberate edit here.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const API_ROOT = path.join(__dirname, "..", "pages", "api");

// Reviewed as intentionally public: they authenticate by other means
// (signature/state/secret) or expose nothing.
const PUBLIC_ALLOWLIST = new Set([
  "outpost/checkout.js", // public storefront form; catalog pricing and promotion IDs server-side only
  "outpost/webhook.js", // raw Stripe signature; paid sessions only
  "ads-webhook.js", // timestamped raw-body HMAC
  "health.js",
  "empire/health.js", // Empire OS health: what is set up, no data or values
  "debug-buckets.js", // returns 410
  "channels/payhip/webhook.js", // constant-time signature check
  "channels/ebay/account-deletion.js", // public GET challenge; POST requires eBay's X-EBAY-SIGNATURE
  "inventory/ebay-webhook.js", // public GET challenge; POST requires eBay's X-EBAY-SIGNATURE
  "channels/ebay/callback.js", // OAuth callback (state validated inside)
  "channels/etsy/callback.js",
  "channels/shopify/callback.js",
  "channels/amazon/callback.js",
  "channels/tiktok-shop/callback.js",
  "channels/pinterest/callback.js", // OAuth callback (tenant-bound, one-time state)
  "store-return/signup.js", // public consent form; SMTP daily cap
  "store-return/confirm.js", // one-time double-opt-in token
  "store-return/unsubscribe.js", // one-time unsubscribe capability token; GET/POST for mail clients
  "store-return/order.js", // shared server-to-server STORE_RETURN_API_KEY
  "store-return/redeem.js", // shared server-to-server STORE_RETURN_API_KEY
  "store-return/release.js", // shared server-to-server STORE_RETURN_API_KEY
  "store-return/checkout-complete.js", // shared server-to-server STORE_RETURN_API_KEY
  "store-return/loyalty.js", // shared server-to-server STORE_RETURN_API_KEY; buyer email is server-only
  "store-return/shelfline.js", // shared SHELFLINE_FEED_KEY; no raw email or coupon values returned
  "oauth/[platform]/callback.js",
  "public/app-icon.js", // the public 1024px app icon for developer portals, no data
  "market/search.js", // HomeCount lookups: constant-time check of the shared x-sync-key (HOMECOUNT_SYNC_KEY)
  "dropship/cron.js", // pg_cron has no user session: constant-time check of x-dropship-cron-secret (DROPSHIP_CRON_SECRET), same pattern as market/search.js
  "app-customizer/webhook.js", // Stripe webhook signature verification (STRIPE_WEBHOOK_SECRET)
  "app-customizer/report-error.js", // per-copy shared x-copy-report-token
  "cron/stock-sync.js", // no customer session; constant-time STOCK_SYNC_CRON_SECRET check
  "cron/post-check.js", // no customer session; constant-time POST_CHECK_CRON_SECRET check; reads only
  "cron/store-return.js", // constant-time STORE_RETURN_CRON_SECRET; runs consent-gated mail and drafts
  "cron/launch-check.js", // constant-time LAUNCH_CHECK_CRON_SECRET; live read-only connection checks
  "cron/social-connections.js", // constant-time SOCIAL_CONNECTION_CRON_SECRET; refreshes tokens and performs read-only checks
  "cron/signin-watcher.js", // constant-time SIGNIN_WATCHER_CRON_SECRET; read-only sign-in status watcher
  "cron/weekly-video-calendar.js", // constant-time WEEKLY_VIDEO_CALENDAR_CRON_SECRET; Monday draft-only calendar builder
  "v/[code].js", // public short tracked-link redirect for video drafts; only redirects to stored http/https listing URLs
]);

// Reviewed: reject a missing token, then forward the caller's own bearer token
// to a Supabase RPC/RLS query that resolves the tenant from auth.uid(), so an
// invalid token fails downstream (no service-role access).
const TOKEN_FORWARDING_ALLOWLIST = new Set([
  "channels/ebay/disconnect.js",
  "channels/etsy/disconnect.js",
  "channels/amazon/disconnect.js",
  "channels/shopify/disconnect.js",
  "channels/tiktok-shop/disconnect.js",
  "channels/ebay/policies.js",
  "social/disconnect.js",
]);

const AUTH_MARKERS = /requireSession|requireOwnerSession|resolveSession|requireEmpireKey|checkReadKey|checkEditKey/;

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(full) : full.endsWith(".js") ? [full] : [];
  });
}

test("every pages/api route enforces auth or is on the reviewed public allowlist", () => {
  const unprotected = listFiles(API_ROOT)
    .map((f) => path.relative(API_ROOT, f).split(path.sep).join("/"))
    .filter((rel) => !PUBLIC_ALLOWLIST.has(rel) && !TOKEN_FORWARDING_ALLOWLIST.has(rel))
    .filter((rel) => !AUTH_MARKERS.test(fs.readFileSync(path.join(API_ROOT, rel), "utf8")));
  assert.deepStrictEqual(unprotected, [], `Routes with no auth check and not allowlisted:\n  ${unprotected.join("\n  ")}`);
});

test("allowlisted public routes still exist (remove stale entries)", () => {
  const missing = [...PUBLIC_ALLOWLIST, ...TOKEN_FORWARDING_ALLOWLIST].filter((rel) => !fs.existsSync(path.join(API_ROOT, rel)));
  assert.deepStrictEqual(missing, []);
});

// ---- App Router routes (app/api/**/route.{js,ts}) --------------------------
const APP_API_ROOT = path.join(__dirname, "..", "app", "api");

// Reviewed as intentionally public: called by external services and verified by
// signature, never by a user login.
const APP_PUBLIC_ALLOWLIST = new Set([
  "listings/webhook/route.ts",
  "store-return/stripe-webhook/route.js", // Stripe signature verification with OUTPOST_STRIPE_WEBHOOK_SECRET
]);

const APP_AUTH_MARKERS = /withSession|withOwnerSession|resolveSession|getUserFromToken|requireEmpireKey|requireBuddyKey|handleDecisionRequest|handleUndoRequest/;

function listAppRoutes(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return listAppRoutes(full);
    return /^route\.(js|ts)$/.test(e.name) ? [full] : [];
  });
}

test("every app/api route enforces auth or is on the reviewed public allowlist", () => {
  const unprotected = listAppRoutes(APP_API_ROOT)
    .map((f) => path.relative(APP_API_ROOT, f).split(path.sep).join("/"))
    .filter((rel) => !APP_PUBLIC_ALLOWLIST.has(rel))
    .filter((rel) => !APP_AUTH_MARKERS.test(fs.readFileSync(path.join(APP_API_ROOT, rel), "utf8")));
  assert.deepStrictEqual(unprotected, [], `App routes with no auth check and not allowlisted:\n  ${unprotected.join("\n  ")}`);
});

test("allowlisted public app routes still exist (remove stale entries)", () => {
  const missing = [...APP_PUBLIC_ALLOWLIST].filter((rel) => !fs.existsSync(path.join(APP_API_ROOT, rel)));
  assert.deepStrictEqual(missing, []);
});
