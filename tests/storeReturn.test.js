const test = require("node:test");
const assert = require("node:assert/strict");
const { SITE_RULES, ruleForSite, normalizeSite } = require("../lib/storeReturn/siteRules");
const { digest, newCoupon, validateItem } = require("../lib/storeReturn/shared");
const { validateAndRedeem, activateSameSiteCoupon, issueReferralReward } = require("../lib/storeReturn/codes");
const { encryptJson } = require("../lib/storeReturn/shared");
const { recordRealOrder } = require("../lib/storeReturn/orders");
const { rankNewItems } = require("../lib/storeReturn/dropOfTheDay");
const { cameBackRates, signupAttribution } = require("../lib/storeReturn/attribution");
const { subscribe, confirmSignup, unsubscribe } = require("../lib/storeReturn/emailList");
const { smtpTransport, unsubscribeTokenFor, unsubscribeTokenHash, withUnsubscribe } = require("../lib/storeReturn/mailer");
const { handoff, endpoint } = require("../lib/storeReturn/audienceFinder");
const { safeEqual, authorizeStoreCall } = require("../lib/storeReturn/apiKey");
const { validStripeSignature } = require("../lib/storeReturn/stripeSignature");
const crypto = require("node:crypto");

function jsonResponse(body, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }

const ENV = { SUPABASE_URL: "https://supabase.example.test", SUPABASE_SERVICE_ROLE_KEY: "service-test", SECRET_KEY: "test-secret-that-is-not-a-real-credential", STORE_RETURN_HASH_SECRET: "test-hash-secret", STORE_RETURN_TENANT_ID: "tenant-test", APP_URL: "https://app.example.test", JARDINS_OUTPOST_STORE_URL: "https://shop.example.test" };

test("one site-rule table applies the exact insert-card destinations", () => {
  for (const site of ["ebay", "whatnot", "etsy"]) {
    const rule = ruleForSite(site);
    assert.equal(rule.card, "store_invite");
    assert.equal(rule.storeLink && rule.nextPurchaseCode && rule.signupQr, true);
  }
  assert.deepEqual(ruleForSite("amazon").allowed, ["social_handles"]);
  for (const site of ["tiktok-shop", "poshmark", "mercari"]) {
    assert.deepEqual(ruleForSite(site).allowed, ["warm_thanks", "same_site_discount"]);
    assert.equal(ruleForSite(site).storeLink, false);
  }
  assert.equal(ruleForSite("unlisted-market").card, "thanks_only");
  assert.equal(normalizeSite("TikTok Shop"), "tiktok-shop");
  assert.equal(Object.keys(SITE_RULES).includes("etsy"), true);
});

test("codes have high entropy and are keyed hashes, not plaintext values", () => {
  const a = newCoupon(); const b = newCoupon();
  assert.match(a, /^JARD-[A-F0-9]{20}$/);
  assert.notEqual(a, b);
  assert.match(digest(`coupon:${a}`, ENV), /^[a-f0-9]{64}$/);
  assert.notEqual(digest(`coupon:${a}`, ENV), a);
});

test("same-site marketplace activation is tenant-scoped and requires a real external promotion ID", async () => {
  const originalFetch = global.fetch; const calls = [];
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url)); const path = parsed.pathname.replace("/rest/v1", ""); calls.push({ path, method: options.method, query: parsed.search, body: options.body ? JSON.parse(options.body) : null });
    if (path === "/store_return_codes" && options.method === "GET") return jsonResponse([{ id: "code-1", source_site: "mercari", site_coupon_state: "pending" }]);
    if (path === "/store_return_codes" && options.method === "PATCH") return jsonResponse([]);
    throw new Error(`Unexpected fake DB call ${options.method} ${path}`);
  };
  try {
    await assert.rejects(activateSameSiteCoupon("code-1", "", { tenant: "tenant-test", env: ENV }), /coupon ID is required/);
    const activated = await activateSameSiteCoupon("code-1", "PROMO-REAL-123", { tenant: "tenant-test", env: ENV });
    assert.equal(activated.sourceSite, "mercari");
    assert.equal(activated.siteCouponState, "active");
    assert.match(calls[0].query, /tenant_id=eq.tenant-test/);
    assert.match(calls[1].query, /tenant_id=eq.tenant-test/);
    assert.deepEqual(calls[1].body, { site_coupon_state: "active", external_coupon_id: "PROMO-REAL-123" });
  } finally { global.fetch = originalFetch; }
});

test("referral rewards are issued through the idempotent database RPC and duplicate webhook results do not reissue", async () => {
  const originalFetch = global.fetch; const calls = []; const storedCipher = encryptJson({ code: `JARD-${"C".repeat(20)}` }, ENV);
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url)); const path = parsed.pathname.replace("/rest/v1", ""); calls.push({ path, body: options.body ? JSON.parse(options.body) : null });
    if (path.startsWith("/store_return_settings") && options.method === "POST") return jsonResponse([]);
    if (path.startsWith("/store_return_settings") && options.method === "GET") return jsonResponse([{ code_valid_days: 60 }]);
    if (path === "/rpc/store_return_issue_referral_reward") return jsonResponse({ ok: true, issued: calls.filter((call) => call.path === "/rpc/store_return_issue_referral_reward").length === 1, id: "reward-1", encrypted_code: storedCipher, discount_value: 10, expires_at: "2027-02-01T00:00:00Z" });
    throw new Error(`Unexpected fake DB call ${options.method} ${path}`);
  };
  try {
    const first = await issueReferralReward({ referralId: "referral-1", sourceOrderId: "order-1", referrerHash: "buyer-hash", amount: 10 }, { tenant: "tenant-test", env: ENV });
    const retry = await issueReferralReward({ referralId: "referral-1", sourceOrderId: "order-1", referrerHash: "buyer-hash", amount: 10 }, { tenant: "tenant-test", env: ENV });
    assert.equal(first.issued, true);
    assert.equal(retry.issued, false);
    assert.equal(first.code, retry.code);
    assert.equal(calls.filter((call) => call.path === "/rpc/store_return_issue_referral_reward").length, 2);
    assert.equal(calls.at(-1).body.p_buyer_hash, "buyer-hash");
    assert.match(calls.at(-1).body.p_code_hash, /^[a-f0-9]{64}$/);
    const migration = require("node:fs").readFileSync(require("node:path").join(__dirname, "../supabase/migrations/202612220001_store_return.sql"), "utf8");
    assert.match(migration, /store_return_referral_reward_once_idx/);
    assert.match(migration, /store_return_issue_referral_reward/);
    assert.match(migration, /referral_not_eligible/);
  } finally { global.fetch = originalFetch; }
});

test("checkout reservation needs the real cart, binds the buyer, and returns only the scoped discount", async () => {
  const originalFetch = global.fetch;
  let rpcCall;
  global.fetch = async (url, options) => {
    assert.match(String(url), /rpc\/store_return_reserve_code/);
    rpcCall = JSON.parse(options.body);
    return jsonResponse({ ok: true, redemption_id: "r1", code_id: "c1", discount_type: "percent", discount_value: 12, expires_at: "2027-02-01T00:00:00Z" });
  };
  try {
    const result = await validateAndRedeem({ code: `JARD-${"A".repeat(20)}`, buyerEmail: "BUYER@example.com", checkoutRef: "stripe-checkout-ref-42", currency: "USD", cartItems: [{ sku: "LAMP-1", title: "Vintage lamp" }] }, { tenant: "tenant-test", env: ENV });
    assert.equal(result.ok, true);
    assert.equal(result.discountValue, 12);
    assert.equal(rpcCall.p_tenant_id, "tenant-test");
    assert.equal(rpcCall.p_buyer_hash, digest("buyer:buyer@example.com", ENV));
    assert.equal(rpcCall.p_code_hash, digest(`coupon:JARD-${"A".repeat(20)}`, ENV));
    assert.equal(rpcCall.p_checkout_ref, "stripe-checkout-ref-42");
  } finally { global.fetch = originalFetch; }
});

test("checkout validation fails closed for missing cart and the protected Charizard", async () => {
  await assert.rejects(validateAndRedeem({ code: `JARD-${"A".repeat(20)}`, buyerEmail: "buyer@example.com", checkoutRef: "checkout-ref-12" }, { tenant: "tenant-test", env: ENV }), /real cart items/);
  await assert.rejects(validateAndRedeem({ code: `JARD-${"A".repeat(20)}`, buyerEmail: "buyer@example.com", checkoutRef: "checkout-ref-12", cartItems: [{ sku: "BS2-4-130", title: "Base Set 2 Charizard 4/130" }] }, { tenant: "tenant-test", env: ENV }), (error) => error.statusCode === 403);
});

test("real order hook idempotency boundary stores source site and makes a per-buyer code and card", async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url)); const path = parsed.pathname.replace("/rest/v1", "");
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, method: options.method, body, headers: options.headers });
    if (path === "/rpc/store_return_apply_order") return jsonResponse({ ok: true, inserted: true, order_id: "order-uuid-1", buyer_hash: digest("buyer:buyer@example.com", ENV), points_earned: 20, points: 20, rewards_due: 0, gift_due: false, paid_orders: 1 });
    if (path.startsWith("/store_return_settings") && options.method === "POST") return jsonResponse([]);
    if (path.startsWith("/store_return_settings") && options.method === "GET") return jsonResponse([{ next_purchase_discount_pct: 10, repeat_discount_step_pct: 2, max_discount_pct: 25, code_valid_days: 60, loyalty_reward_amount: 10, free_gift_enabled: false, free_gift_sku: null, free_gift_min_orders: 5 }]);
    if (path.startsWith("/store_return_codes") && options.method === "GET") return jsonResponse([]);
    if (path === "/store_return_codes" && options.method === "POST") return jsonResponse([{ id: `code-${calls.length}` }]);
    if (path.startsWith("/store_return_loyalty")) return jsonResponse([{ points: 20 }]);
    if (path.startsWith("/store_return_cards")) return jsonResponse([]);
    throw new Error(`Unexpected fake Supabase request: ${options.method} ${path}`);
  };
  try {
    const result = await recordRealOrder({ sourceSite: "eBay", sourceOrderId: "ebay-order-22", buyerEmail: "Buyer@example.com", total: 20, currency: "USD", item: { sku: "LAMP-1", title: "Vintage lamp", category: "Lighting", image_url: "https://images.example.test/lamp.jpg" } }, { tenant: "tenant-test", env: ENV });
    assert.equal(result.sourceSite, "ebay");
    assert.match(result.nextPurchaseCode, /^JARD-[A-F0-9]{20}$/);
    assert.equal(result.nextPurchaseDiscount.value, 10);
    assert.match(result.signupUrl, /site=ebay/);
    assert.equal(result.card.rule, "store_invite");
    const insertedCode = calls.find((call) => call.path === "/store_return_codes" && call.method === "POST");
    assert.notEqual(insertedCode.body.code_hash, result.nextPurchaseCode);
    assert.notEqual(insertedCode.body.encrypted_code, result.nextPurchaseCode);
    assert.equal(insertedCode.body.source_site, "ebay");
    assert.equal(insertedCode.body.buyer_hash, digest("buyer:buyer@example.com", ENV));
    const card = calls.find((call) => call.path.startsWith("/store_return_cards") && call.method === "POST");
    assert.ok(card);
    assert.notEqual(card.body.encrypted_code, result.nextPurchaseCode);
  } finally { global.fetch = originalFetch; }
});

test("Drop ranking prioritizes repeat-buyer category matches, requires real links/photos, and blocks Charizard", () => {
  const now = Date.parse("2026-12-18T09:00:00Z");
  const items = rankNewItems([
    { sku: "BOOK-1", title: "Real book", category: "Books", price: 10, quantity: 1, image_url: "https://images.example.test/book.jpg", link: "https://shop.example.test/book", created_at: "2026-12-17T10:00:00Z" },
    { sku: "LAMP-1", title: "Real lamp", category: "Lighting", price: 20, quantity: 1, image_url: "https://images.example.test/lamp.jpg", link: "https://shop.example.test/lamp", created_at: "2026-12-18T08:00:00Z" },
    { sku: "BS2-4-130", title: "Base Set 2 Charizard 4/130", category: "Cards", price: 50, quantity: 1, image_url: "https://images.example.test/card.jpg", link: "https://shop.example.test/card", created_at: "2026-12-18T08:00:00Z" },
    { sku: "FAKE", title: "No image", category: "Books", price: 1, quantity: 1, link: "https://shop.example.test/no-image", created_at: "2026-12-18T08:00:00Z" },
  ], [{ favorite_categories: ["Books"] }, { favorite_categories: ["Books"] }], now, ENV);
  assert.deepEqual(items.map((item) => item.sku), ["BOOK-1", "LAMP-1"]);
  assert.equal(items[0].repeatBuyerMatches, 2);
});

test("per-site came-back conversion uses buyer hashes and requires a later store purchase", () => {
  const rows = [
    { source_site: "etsy", buyer_hash: "a", status: "paid", paid_at: "2026-01-01T00:00:00Z" },
    { source_site: "etsy", buyer_hash: "b", status: "paid", paid_at: "2026-01-02T00:00:00Z" },
    { source_site: "jardins-outpost", buyer_hash: "a", status: "paid", paid_at: "2026-01-10T00:00:00Z" },
    { source_site: "jardins-outpost", buyer_hash: "b", status: "paid", paid_at: "2026-01-01T00:00:00Z" },
    { source_site: "mercari", buyer_hash: "c", status: "refunded", paid_at: "2026-01-01T00:00:00Z" },
  ];
  assert.deepEqual(cameBackRates(rows), { etsy: { buyers: 2, returned: 1, rate: 50 } });
});

test("signup attribution is bounded and source codes are not stored as plaintext", async () => {
  const source = signupAttribution({ site: "etsy".repeat(50), card: "card-1", code: "jard-AB", social: "instagram" });
  assert.equal(source.site.length, 80);
  assert.equal(source.card, "card-1");
  assert.equal(source.code, "JARD-AB");
  await assert.rejects(subscribe({ email: "buyer@example.com", consent: false }, { tenant: "tenant-test", env: ENV }), /consent is required/);
});

test("email signup requires opt-in, records sources hashed, double-confirms, and supports one-click unsubscribe", async () => {
  const originalFetch = global.fetch; const calls = []; let sentMessage;
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url)); const path = parsed.pathname.replace("/rest/v1", "");
    const body = options.body ? JSON.parse(options.body) : null; calls.push({ path, method: options.method, query: parsed.search, body });
    if (path === "/store_return_signups" && options.method === "GET" && parsed.searchParams.has("email_hash")) return jsonResponse([]);
    if (path === "/store_return_signups" && options.method === "POST") return jsonResponse([{ id: "signup-1", updated_at: new Date().toISOString() }]);
    if (path === "/store_return_signups" && options.method === "GET" && parsed.searchParams.has("confirm_token_hash")) return jsonResponse([{ id: "signup-1", updated_at: new Date().toISOString() }]);
    if (path === "/store_return_signups" && options.method === "GET" && parsed.searchParams.has("unsubscribe_token_hash")) return jsonResponse([{ id: "signup-1", state: "confirmed" }]);
    if (path === "/store_return_signups" && options.method === "PATCH") return jsonResponse([]);
    if (path === "/store_return_inbox" && options.method === "POST") return jsonResponse([]);
    throw new Error(`Unexpected fake DB call ${options.method} ${path}`);
  };
  try {
    await assert.rejects(subscribe({ email: "buyer@example.com", consent: false }, { tenant: "tenant-test", env: ENV }), /consent is required/);
    const subscribed = await subscribe({ email: "Buyer@example.com", consent: true, source: { site: "etsy", card: "card-22", code: `JARD-${"B".repeat(20)}`, social: "instagram", favoriteCategories: ["Books"] } }, { tenant: "tenant-test", env: ENV, sendMailImpl: async (message) => { sentMessage = message; return { sent: true }; } });
    assert.equal(subscribed.pending, true);
    assert.ok(sentMessage.unsubscribeToken);
    assert.match(withUnsubscribe("<p>Confirm</p>", sentMessage.unsubscribeToken, ENV), /Unsubscribe/);
    const savedSignup = calls.find((call) => call.path === "/store_return_signups" && call.method === "POST").body;
    assert.equal(savedSignup.source_site, "etsy");
    assert.equal(savedSignup.source_card, "card-22");
    assert.notEqual(savedSignup.source_code, `JARD-${"B".repeat(20)}`);
    assert.equal(savedSignup.state, "pending");
    const confirmToken = new URL(sentMessage.text.match(/https:\/\/[^\s]+/)[0]).searchParams.get("token");
    assert.equal((await confirmSignup(confirmToken, { tenant: "tenant-test", env: ENV })).ok, true);
    const tokenHash = unsubscribeTokenHash(sentMessage.unsubscribeToken, ENV);
    assert.equal(savedSignup.unsubscribe_token_hash, tokenHash);
    assert.equal((await unsubscribe(sentMessage.unsubscribeToken, { tenant: "tenant-test", env: ENV })).ok, true);
    assert.ok(calls.some((call) => call.path === "/store_return_signups" && call.method === "PATCH" && call.body.state === "confirmed"));
    assert.ok(calls.some((call) => call.path === "/store_return_signups" && call.method === "PATCH" && call.body.state === "unsubscribed"));
  } finally { global.fetch = originalFetch; }
});

test("SMTP requires the owner's own configured mailbox; no vendor fallback exists", () => {
  assert.throws(() => smtpTransport({}), /SMTP_HOST/);
  const env = { SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_USER: "owner", SMTP_PASS: "mail-password-placeholder", SMTP_FROM: "owner@example.test" };
  const { transporter, from } = smtpTransport(env);
  assert.equal(from, env.SMTP_FROM);
  assert.equal(typeof transporter.sendMail, "function");
});

test("Audience Finder uses the named paths and skips without configuration before database access", async () => {
  assert.equal(endpoint("/api/campaign/audience/intake", { AUDIENCE_FINDER_URL: "https://audience.example.test" }), "https://audience.example.test/api/campaign/audience/intake");
  assert.equal(endpoint("/api/campaign/audience/sold", { AUDIENCE_FINDER_URL: "https://audience.example.test" }), "https://audience.example.test/api/campaign/audience/sold");
  const result = await handoff("intake", { sku: "REAL-1", title: "Real item" }, { env: {} });
  assert.deepEqual(result, { state: "skipped", reason: "audience_finder_not_configured" });
  assert.equal((await handoff("sold", { sku: "BS2-4-130", title: "Base Set 2 Charizard 4/130" }, { env: { AUDIENCE_FINDER_URL: "https://audience.example.test", AUDIENCE_FINDER_API_KEY: "test" }, tenant: "tenant-test" })).reason, "blocked_or_missing_item");
});

test("Stripe store webhook verifies the raw timestamped HMAC and rejects stale or changed events", async () => {
  const payload = '{"type":"checkout.session.completed"}'; const secret = "webhook-test-secret"; const timestamp = 1800000000;
  const signature = crypto.createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
  assert.equal(await validStripeSignature(payload, `t=${timestamp},v1=${signature}`, secret, timestamp * 1000), true);
  assert.equal(await validStripeSignature(`${payload} `, `t=${timestamp},v1=${signature}`, secret, timestamp * 1000), false);
  assert.equal(await validStripeSignature(payload, `t=${timestamp - 500},v1=${signature}`, secret, timestamp * 1000), false);
  assert.equal(await validStripeSignature(payload, `t=${timestamp},v1=bad,v1=${signature}`, secret, timestamp * 1000), true);
});

test("shared server key compare is constant-time and rejects a missing/wrong key", () => {
  assert.equal(safeEqual("right", "right"), true);
  assert.equal(safeEqual("wrong", "right"), false);
  assert.equal(authorizeStoreCall({ headers: { "x-store-return-key": "right" } }, { STORE_RETURN_API_KEY: "right" }), true);
  assert.equal(authorizeStoreCall({ headers: { "x-store-return-key": "wrong" } }, { STORE_RETURN_API_KEY: "right" }), false);
});
