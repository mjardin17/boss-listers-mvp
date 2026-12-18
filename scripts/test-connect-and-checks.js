// Connect-time seller ID and shop cipher, the Amazon / TikTok Shop / Bonanza read
// checks, the post checker's token shape fix, and one-tap Etsy reconnect. Runs on
// fakes only: fetch is stubbed, the health store is in memory, and no store or
// database is reached.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-service-role-placeholder";
process.env.TIKTOK_SHOP_APP_KEY = "tt-app-key-test";
process.env.TIKTOK_SHOP_APP_SECRET = "tt-app-secret-test";
process.env.BONANZA_DEV_ID = "dev-test";
delete process.env.PLATFORM_OWNER_TENANT_ID;

const health = require("../lib/channels/connectionHealth");
const connectors = require("../lib/channels/apiConnectors");
const checks = require("../lib/postChecker/checks");
const wiring = require("../lib/postChecker/wiring");
const view = require("../lib/storeHealthView");

const { EbayConnector, EtsyConnector, AmazonConnector, TikTokShopConnector, readTenantConnectionMetadata } = connectors;
const { STATES, VIDEO_STATES } = checks;

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const noSleep = async () => {};

health.setStoreForTests({ upsertHealth: async () => {}, listHealth: async () => [] });

function reply(status, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, json: async () => (body === undefined ? null : body), text: async () => text };
}

function stubFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: (opts.method || "GET").toUpperCase(), headers: opts.headers || {}, body: opts.body || null });
    return handler(String(url), opts);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

/** Context the checker gets from wiring, with fakes for everything outside the store. */
function ctxFor({ fetchHandler, connection = null, env = {}, token = async () => "store-token-fake" } = {}) {
  const f = stubFetch(fetchHandler || (() => reply(500, {})));
  return {
    ctx: {
      tenantId: "tenant-under-test",
      fetch: globalThis.fetch,
      token,
      connection: async () => connection,
      env: { ...env },
      sleep: noSleep,
    },
    calls: f.calls,
    restore: f.restore,
  };
}

// ---------------------------------------------------------------------------
// The token shape fix (post checker)
// ---------------------------------------------------------------------------

test("tokenFor returns the bare token string for every connector's real loader shape", async () => {
  const saved = {
    ebay: EbayConnector.prototype._loadAccessToken,
    etsy: EtsyConnector.prototype._loadAccessToken,
    amazon: AmazonConnector.prototype._loadAccessToken,
    tiktok: TikTokShopConnector.prototype._loadAccessToken,
  };
  // eBay returns a string; Etsy, Amazon and TikTok return { token, expiresAt, ... }.
  EbayConnector.prototype._loadAccessToken = async () => "ebay-tok-fake";
  EtsyConnector.prototype._loadAccessToken = async () => ({ token: "etsy-tok-fake", shopId: "42", expiresAt: Date.now() + 60_000 });
  AmazonConnector.prototype._loadAccessToken = async () => ({ token: "amz-tok-fake", expiresAt: Date.now() + 60_000 });
  TikTokShopConnector.prototype._loadAccessToken = async () => ({ token: "tt-tok-fake", expiresAt: Date.now() + 60_000 });
  try {
    assert.equal(await wiring.tokenFor("ebay", "t-1"), "ebay-tok-fake");
    assert.equal(await wiring.tokenFor("etsy", "t-2"), "etsy-tok-fake");
    assert.equal(await wiring.tokenFor("amazon", "t-3"), "amz-tok-fake");
    assert.equal(await wiring.tokenFor("tiktok", "t-4"), "tt-tok-fake");
  } finally {
    EbayConnector.prototype._loadAccessToken = saved.ebay;
    EtsyConnector.prototype._loadAccessToken = saved.etsy;
    AmazonConnector.prototype._loadAccessToken = saved.amazon;
    TikTokShopConnector.prototype._loadAccessToken = saved.tiktok;
  }
});

test("the checker's real token source reaches the Etsy read as a Bearer string, not an object", async () => {
  const saved = EtsyConnector.prototype._loadAccessToken;
  EtsyConnector.prototype._loadAccessToken = async () => ({ token: "etsy-tok-fake", shopId: "42", expiresAt: Date.now() + 60_000 });
  const f = stubFetch((url) => (url.includes("/listings/L-5") ? reply(200, { listing_id: 5, state: "active" }) : reply(200, { count: 0 })));
  try {
    const verdict = await checks.checkRecord(
      { marketplace: "etsy", listing_id: "L-5", video_url: null, sku: "S" },
      { tenantId: "t-9", fetch: globalThis.fetch, token: wiring.tokenFor, env: { ETSY_KEYSTRING: "ks-fake", ETSY_SHARED_SECRET: "sec-fake" }, sleep: noSleep },
    );
    assert.equal(verdict.state, STATES.LANDED);
    const etsyCall = f.calls.find((c) => c.url.includes("/listings/L-5"));
    assert.equal(etsyCall.headers.Authorization, "Bearer etsy-tok-fake");
  } finally {
    f.restore();
    EtsyConnector.prototype._loadAccessToken = saved;
  }
});

test("tokenFor refuses a loader that returns no token, rather than sending 'undefined'", async () => {
  const saved = AmazonConnector.prototype._loadAccessToken;
  AmazonConnector.prototype._loadAccessToken = async () => ({ expiresAt: 1 });
  try {
    await assert.rejects(wiring.tokenFor("amazon", "t-1"), /returned no access token/);
  } finally {
    AmazonConnector.prototype._loadAccessToken = saved;
  }
});

test("the checker's stores map to the connection keys: TikTok Shop is saved as tiktok-shop", () => {
  assert.equal(wiring.MARKETPLACE_KEY.tiktok, "tiktok-shop");
  assert.equal(wiring.MARKETPLACE_KEY.amazon, "amazon");
  assert.equal(wiring.MARKETPLACE_KEY.etsy, "etsy");
  assert.equal(wiring.MARKETPLACE_KEY.ebay, "ebay");
});

test("readTenantConnectionMetadata: reads the saved details for one marketplace with the service key", async () => {
  const f = stubFetch(() => reply(200, { shopCipher: "CIPH-FAKE", shopId: "7" }));
  try {
    const meta = await readTenantConnectionMetadata("tiktok-shop", "tenant-A");
    assert.deepEqual(meta, { shopCipher: "CIPH-FAKE", shopId: "7" });
    assert.match(f.calls[0].url, /\/rest\/v1\/rpc\/get_marketplace_connection_metadata$/);
    const sent = JSON.parse(f.calls[0].body);
    assert.deepEqual(sent, { p_tenant_id: "tenant-A", p_marketplace: "tiktok-shop", p_environment: "production" });
  } finally { f.restore(); }
  assert.equal(await readTenantConnectionMetadata("amazon", null), null, "no tenant, no lookup");
});

// ---------------------------------------------------------------------------
// Connect-time capture: TikTok Shop shop cipher, Amazon seller ID
// ---------------------------------------------------------------------------

test("TikTok Shop: the shop list is read without a shop_cipher parameter and the cipher is returned", async () => {
  const f = stubFetch(() => reply(200, { code: 0, data: { shops: [{ id: "7001", cipher: "CIPHER-AAA", name: "Main shop" }, { cipher: "" }] } }));
  try {
    const shops = await TikTokShopConnector.listAuthorizedShops("tt-access-fake");
    assert.deepEqual(shops, [{ id: "7001", cipher: "CIPHER-AAA", name: "Main shop" }]);
    const url = f.calls[0].url;
    assert.match(url, /\/authorization\/202309\/shops\?/);
    assert.doesNotMatch(url, /shop_cipher/, "this path must not carry shop_cipher");
    assert.equal(f.calls[0].headers["x-tts-access-token"], "tt-access-fake");
    assert.match(url, /sign=[0-9a-f]{64}/, "the request is signed");
  } finally { f.restore(); }
});

test("TikTok Shop: a failed shop lookup throws, so the callback can save the connection without the cipher", async () => {
  const f = stubFetch(() => reply(200, { code: 105001, message: "access token invalid" }));
  try {
    await assert.rejects(TikTokShopConnector.listAuthorizedShops("bad"), /access token invalid/);
  } finally { f.restore(); }
});

test("TikTok Shop callback: saves the shop cipher and ID with the connection, and still connects if the lookup fails", () => {
  const src = read("pages/api/channels/tiktok-shop/callback.js");
  assert.match(src, /import \{ TikTokShopConnector \} from "\.\.\/\.\.\/\.\.\/\.\.\/lib\/channels\/apiConnectors"/);
  assert.match(src, /TikTokShopConnector\.listAuthorizedShops\(tokenBody\.data\.access_token\)/);
  assert.match(src, /shopDetails = \{ shopCipher: shops\[0\]\.cipher, shopId: shops\[0\]\.id \}/);
  assert.match(src, /p_metadata: shopDetails,/);
  // A failed lookup must not block the connection.
  assert.match(src, /catch \{\s*shopDetails = \{\};\s*\}/);
  assert.match(src, /shopDetailsSaved: Boolean\(shopDetails\.shopCipher\)/);
});

test("Amazon callback: accepts the seller ID from the redirect, checks its shape, and saves it as sellerId", () => {
  const api = read("pages/api/channels/amazon/callback.js");
  assert.match(api, /const \{ code, sellingPartnerId \} = req\.body \|\| \{\};/);
  assert.match(api, /\/\^\[A-Z0-9\]\{5,30\}\$\/i\.test\(sellingPartnerId\)/);
  assert.match(api, /p_metadata: sellerId \? \{ sellerId \} : \{\},/);
  const page = read("pages/channels/amazon-callback.js");
  assert.match(page, /selling_partner_id: sellingPartnerId/);
  assert.match(page, /body: JSON\.stringify\(\{ code, sellingPartnerId: sellingPartnerId \|\| null \}\)/);
});

test("Amazon callback: a malformed seller ID is dropped, not saved", () => {
  const api = read("pages/api/channels/amazon/callback.js");
  const re = /typeof sellingPartnerId === "string" && \/\^\[A-Z0-9\]\{5,30\}\$\/i\.test\(sellingPartnerId\) \? sellingPartnerId : null/;
  const check = (v) => (typeof v === "string" && /^[A-Z0-9]{5,30}$/i.test(v) ? v : null);
  assert.match(api, re);
  assert.equal(check("A1B2C3D4E5F6G7"), "A1B2C3D4E5F6G7");
  assert.equal(check("bad id; drop table"), null);
  assert.equal(check(undefined), null);
});

// ---------------------------------------------------------------------------
// Read checks: Amazon, TikTok Shop, Bonanza
// ---------------------------------------------------------------------------

test("Amazon check: a BUYABLE listing with the saved seller ID is landed, read with the SP-API token header", async () => {
  const c = ctxFor({
    connection: { sellerId: "A1SELLERTEST" },
    fetchHandler: () => reply(200, { sku: "SKU-A", summaries: [{ status: ["BUYABLE", "DISCOVERABLE"] }] }),
  });
  try {
    const v = await checks.checkRecord({ marketplace: "amazon", sku: "SKU-A", listing_id: "SKU-A", video_url: null }, c.ctx);
    assert.equal(v.state, STATES.LANDED);
    assert.match(c.calls[0].url, /\/listings\/2021-08-01\/items\/A1SELLERTEST\/SKU-A\?marketplaceIds=ATVPDKIKX0DER/);
    assert.equal(c.calls[0].headers["x-amz-access-token"], "store-token-fake");
  } finally { c.restore(); }
});

test("Amazon check: discoverable but not buyable is draft; 404 is missing; no seller ID is unverified with no call", async () => {
  const draft = ctxFor({ connection: { sellerId: "A1SELLERTEST" }, fetchHandler: () => reply(200, { summaries: [{ status: ["DISCOVERABLE"] }] }) });
  const gone = ctxFor({ connection: { sellerId: "A1SELLERTEST" }, fetchHandler: () => reply(404, {}) });
  const none = ctxFor({ connection: null });
  try {
    assert.equal((await checks.checkRecord({ marketplace: "amazon", sku: "S", listing_id: "S" }, draft.ctx)).state, STATES.DRAFT);
    assert.equal((await checks.checkRecord({ marketplace: "amazon", sku: "S", listing_id: "S" }, gone.ctx)).state, STATES.MISSING);
    const out = await checks.checkRecord({ marketplace: "amazon", sku: "S", listing_id: "S" }, none.ctx);
    assert.equal(out.state, STATES.UNVERIFIED);
    assert.match(out.detail, /Reconnect Amazon/);
    assert.equal(none.calls.length, 0);
  } finally { draft.restore(); gone.restore(); none.restore(); }
});

test("TikTok Shop check: an ACTIVATE product with the saved cipher is landed; the cipher is sent, not hard-coded", async () => {
  const c = ctxFor({
    connection: { shopCipher: "CIPHER-BBB", shopId: "7001" },
    fetchHandler: () => reply(200, { code: 0, data: { id: "TT-1", status: "ACTIVATE" } }),
  });
  try {
    const v = await checks.checkRecord({ marketplace: "tiktok", sku: "S", listing_id: "TT-1", video_url: null }, c.ctx);
    assert.equal(v.state, STATES.LANDED);
    assert.match(c.calls[0].url, /\/product\/202309\/products\/TT-1\?/);
    assert.match(c.calls[0].url, /shop_cipher=CIPHER-BBB/);
    assert.equal(c.calls[0].headers["x-tts-access-token"], "store-token-fake");
  } finally { c.restore(); }
});

test("TikTok Shop check: draft, failed and deactivated are each their own state; a refused check is unverified", async () => {
  const run = async (body, status = 200) => {
    const c = ctxFor({ connection: { shopCipher: "CIPHER-BBB" }, fetchHandler: () => reply(status, body) });
    try { return await checks.checkRecord({ marketplace: "tiktok", sku: "S", listing_id: "TT-2", video_url: null }, c.ctx); } finally { c.restore(); }
  };
  assert.equal((await run({ code: 0, data: { status: "DRAFT" } })).state, STATES.DRAFT);
  assert.equal((await run({ code: 0, data: { status: "FAILED" } })).state, STATES.FAILED);
  assert.equal((await run({ code: 0, data: { status: "SELLER_DEACTIVATED" } })).state, STATES.FAILED);
  const refused = await run({ code: 12000, message: "shop cipher invalid" });
  assert.equal(refused.state, STATES.UNVERIFIED);
  assert.match(refused.detail, /shop cipher invalid/);
});

test("TikTok Shop classifier: an unknown status is unverified, never assumed live", () => {
  assert.equal(checks.classifyTikTokProduct({ status: "PENDING" }).state, STATES.UNVERIFIED);
  assert.equal(checks.classifyTikTokProduct(undefined).state, STATES.UNVERIFIED);
});

test("Bonanza check: a live item is landed via the public read, with the dev name header and no user token", async () => {
  const c = ctxFor({
    env: { BONANZA_DEV_ID: "dev-test" },
    fetchHandler: () => reply(200, { getSingleItemResponse: { item: { itemID: "BON-1", status: "for_sale" } } }),
  });
  try {
    const v = await checks.checkRecord({ marketplace: "bonanza", sku: "S", listing_id: "BON-1", video_url: null }, c.ctx);
    assert.equal(v.state, STATES.LANDED);
    assert.equal(c.calls[0].headers["X-BONANZLE-API-DEV-NAME"], "dev-test");
    assert.equal(c.calls[0].headers["X-BONANZLE-API-CERT-NAME"], undefined, "the public read sends only the dev name");
    const body = JSON.parse(c.calls[0].body);
    assert.deepEqual(body, { getSingleItemRequest: { itemId: "BON-1" } });
    assert.doesNotMatch(c.calls[0].body, /accessToken|bonanzleAuthToken/);
  } finally { c.restore(); }
});

test("Bonanza check: an ended or sold item is missing; a 'not found' answer is missing; other errors are unverified", async () => {
  const run = async (data) => {
    const c = ctxFor({ env: { BONANZA_DEV_ID: "dev-test" }, fetchHandler: () => reply(200, { getSingleItemResponse: data }) });
    try { return await checks.checkRecord({ marketplace: "bonanza", sku: "S", listing_id: "BON-2", video_url: null }, c.ctx); } finally { c.restore(); }
  };
  assert.equal((await run({ item: { status: "ended" } })).state, STATES.MISSING);
  assert.equal((await run({ item: { sellingState: "Sold" } })).state, STATES.MISSING);
  assert.equal((await run({ errorMessage: "Item not found" })).state, STATES.MISSING);
  assert.equal((await run({ errorMessage: "Rate limit exceeded" })).state, STATES.UNVERIFIED);
});

test("Bonanza check: with no dev ID on this server it is unverified and makes no call", async () => {
  const c = ctxFor({ env: {} });
  try {
    const out = await checks.checkRecord({ marketplace: "bonanza", sku: "S", listing_id: "BON-3", video_url: null }, c.ctx);
    assert.equal(out.state, STATES.UNVERIFIED);
    assert.match(out.detail, /not configured/);
    assert.equal(c.calls.length, 0);
  } finally { c.restore(); }
});

test("every store is checkable now and carries no 'reason' for a missing read path", () => {
  for (const store of checks.STORES) {
    assert.equal(store.checkable, true, store.id);
    assert.equal(store.reason, undefined, store.id);
  }
  assert.equal(checks.STORES.length, 8);
  assert.equal(VIDEO_STATES.NOT_VERIFIABLE, "not_verifiable");
});

test("a setup problem (no key, no seller ID) is not retried; a network failure is", async () => {
  let calls = 0;
  const c = ctxFor({ connection: null });
  c.ctx.token = async () => { calls += 1; return "t"; };
  try {
    await checks.checkRecord({ marketplace: "amazon", sku: "S", listing_id: "S" }, c.ctx);
    assert.equal(calls, 0, "no seller ID, so the token is never fetched and nothing retries");
  } finally { c.restore(); }

  let attempts = 0;
  const d = ctxFor({ connection: { sellerId: "A1SELLERTEST" }, fetchHandler: () => { attempts += 1; throw new Error("socket hang up"); } });
  try {
    const out = await checks.checkRecord({ marketplace: "amazon", sku: "S", listing_id: "S" }, d.ctx);
    assert.equal(out.state, STATES.UNVERIFIED);
    assert.equal(attempts, 3, "a network failure is tried three times");
  } finally { d.restore(); }
});

// ---------------------------------------------------------------------------
// One-tap reconnect for Etsy
// ---------------------------------------------------------------------------

test("Etsy reconnect is one tap: it maps to the Etsy connect helper and the banner routes to it", () => {
  assert.equal(view.ONE_TAP_CHANNEL.etsy, "etsy");
  const items = view.reconnectItems([{ platform: "etsy", label: "Etsy", status: "needs_reconnect" }]);
  assert.equal(items[0].oneTap, true);
  assert.equal(items[0].channelKey, "etsy");
  const clientSrc = read("lib/clientOAuthConnect.js");
  assert.match(clientSrc, /etsy: \{ connectFn: startEtsyConnect, label: "Etsy", noun: "shop" \}/);
  assert.match(clientSrc, /window\.location\.href = `https:\/\/www\.etsy\.com\/oauth\/connect\?/);
});

test("the Facebook, Instagram and Bonanza reconnect still link to connected-accounts (shared tokens)", () => {
  const items = view.reconnectItems([
    { platform: "facebook", label: "Facebook (Page)", status: "needs_reconnect" },
    { platform: "instagram", label: "Instagram", status: "needs_reconnect" },
    { platform: "bonanza", label: "Bonanza", status: "needs_reconnect" },
  ]);
  assert.deepEqual(items.map((i) => i.oneTap), [false, false, false]);
  assert.ok(items.every((i) => i.href === "/connected-accounts"));
});
