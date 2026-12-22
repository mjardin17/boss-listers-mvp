// Lookup-before-create for live listings (lib/channels/createGuard.js and the
// seven connectors), the retry rules for creates, and the dashboard's attempt and
// last-error data. Runs on fakes only: fetch is stubbed, the health store is in
// memory, and no store, database or network is reached.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-service-role-placeholder";
// Shared-token env for the gated stores. No app secrets, so the token checks stay offline.
process.env.FB_ACCESS_TOKEN = "fb-test-token";
process.env.FB_PAGE_ID = "111222333";
process.env.IG_ACCESS_TOKEN = "ig-test-token";
process.env.IG_APP_ID = "ig-app-test";
process.env.BONANZA_DEV_ID = "dev-test";
process.env.BONANZA_CERT_ID = "cert-test";
process.env.BONANZA_ACCESS_TOKEN = "bon-test-token";
process.env.TIKTOK_SHOP_APP_KEY = "tt-app-key-test";
process.env.TIKTOK_SHOP_APP_SECRET = "tt-app-secret-test";
delete process.env.PLATFORM_OWNER_TENANT_ID;
delete process.env.FB_APP_ID;

const guard = require("../lib/channels/createGuard");
const health = require("../lib/channels/connectionHealth");
const connectors = require("../lib/channels/apiConnectors");
const { describeSyncRun } = require("../lib/inventorySyncService");

const { guardedCreate, scanPages, LookupIncompleteError } = guard;
const { EbayConnector, EtsyConnector, AmazonConnector, TikTokShopConnector, FacebookConnector, InstagramConnector, BonanzaConnector } = connectors;

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

health.setStoreForTests({ upsertHealth: async () => {}, listHealth: async () => [] });

const noSleep = async () => {};

// ---------------------------------------------------------------------------
// fetch stub
// ---------------------------------------------------------------------------

function reply(status, body) {
  const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, json: async () => (body === undefined ? null : body), text: async () => text };
}

/** handler(url, opts) returns a reply(...). Every call is recorded. */
function stubFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: (opts.method || "GET").toUpperCase(), body: opts.body || null });
    return handler(String(url), opts);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const callsTo = (calls, method, needle) => calls.filter((c) => c.method === method && c.url.includes(needle));

// ---------------------------------------------------------------------------
// createGuard
// ---------------------------------------------------------------------------

test("guardedCreate: no look-up available means one create try and no retry", async () => {
  let creates = 0;
  const out = await guardedCreate({ findExisting: null, create: async () => { creates += 1; return { id: "A" }; }, sleep: noSleep });
  assert.equal(creates, 1);
  assert.equal(out.reused, false);
  assert.equal(out.lookup, false);
  assert.equal(out.attempts, 1);
});

test("guardedCreate: a live match is reused and create never runs", async () => {
  let creates = 0;
  const out = await guardedCreate({
    findExisting: async () => ({ live: true, result: { listingId: "L-9" } }),
    create: async () => { creates += 1; return { listingId: "NEW" }; },
    sleep: noSleep,
  });
  assert.equal(creates, 0);
  assert.equal(out.reused, true);
  assert.deepEqual(out.value, { listingId: "L-9" });
});

test("guardedCreate: an unpublished match is handed to create so it resumes", async () => {
  let resumedWith = "unset";
  const out = await guardedCreate({
    findExisting: async () => ({ live: false, offerId: "OFFER-7" }),
    create: async (resume) => { resumedWith = resume; return { offerId: "OFFER-7" }; },
    sleep: noSleep,
  });
  assert.deepEqual(resumedWith, { live: false, offerId: "OFFER-7" });
  assert.equal(out.reused, false);
});

test("guardedCreate: a transient look-up failure waits and tries again before any create", async () => {
  let lookups = 0;
  let creates = 0;
  const sleeps = [];
  const out = await guardedCreate({
    findExisting: async () => {
      lookups += 1;
      if (lookups === 1) throw Object.assign(new Error("upstream 502"), { statusCode: 502 });
      return null;
    },
    create: async () => { creates += 1; return { id: "N" }; },
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.equal(lookups, 2);
  assert.equal(creates, 1);
  assert.deepEqual(sleeps, [1000]);
  assert.equal(out.attempts, 2);
});

test("guardedCreate: three failed look-ups stop the create entirely", async () => {
  let creates = 0;
  let lookups = 0;
  await assert.rejects(
    guardedCreate({
      findExisting: async () => { lookups += 1; throw Object.assign(new Error("timeout"), { statusCode: 503 }); },
      create: async () => { creates += 1; },
      sleep: noSleep,
    }),
    /timeout/,
  );
  assert.equal(lookups, 3);
  assert.equal(creates, 0);
});

test("guardedCreate: a create that fails after the store took it is not repeated blindly; the next try finds it live", async () => {
  let lookups = 0;
  let creates = 0;
  const out = await guardedCreate({
    findExisting: async () => {
      lookups += 1;
      // First look-up: nothing yet. After the first create timed out, the store has it.
      return lookups === 1 ? null : { live: true, result: { listingId: "FOUND" } };
    },
    create: async () => { creates += 1; throw Object.assign(new Error("gateway timeout"), { statusCode: 504 }); },
    sleep: noSleep,
  });
  assert.equal(creates, 1, "the create ran once; the retry looked first and reused the live listing");
  assert.equal(out.reused, true);
  assert.equal(out.value.listingId, "FOUND");
});

test("guardedCreate: a refused create (401) is not retried", async () => {
  let creates = 0;
  await assert.rejects(
    guardedCreate({
      findExisting: async () => null,
      create: async () => { creates += 1; throw Object.assign(new Error("refused"), { statusCode: 401 }); },
      sleep: noSleep,
    }),
    /refused/,
  );
  assert.equal(creates, 1);
});

test("guardedCreate: a look-up that cannot finish is not retried and the create does not run", async () => {
  let creates = 0;
  let lookups = 0;
  await assert.rejects(
    guardedCreate({
      findExisting: async () => { lookups += 1; throw new LookupIncompleteError("too many listings"); },
      create: async () => { creates += 1; },
      sleep: noSleep,
    }),
    (err) => err.code === "lookup_incomplete",
  );
  assert.equal(lookups, 1);
  assert.equal(creates, 0);
});

test("scanPages: finds the match on a later page and stops when there are no more pages", async () => {
  const pages = [
    { items: [{ sku: "A" }], hasMore: true },
    { items: [{ sku: "B" }], hasMore: false },
  ];
  const hit = await scanPages({ platform: "x", maxPages: 5, fetchPage: async (p) => pages[p], match: (i) => (i.sku === "B" ? i : null) });
  assert.deepEqual(hit, { sku: "B" });
  const miss = await scanPages({ platform: "x", maxPages: 5, fetchPage: async (p) => pages[p], match: () => null });
  assert.equal(miss, null);
});

test("scanPages: more pages than the cap is an incomplete look-up, never a silent miss", async () => {
  await assert.rejects(
    scanPages({ platform: "etsy", maxPages: 2, fetchPage: async () => ({ items: [{}], hasMore: true }), match: () => null }),
    (err) => err instanceof LookupIncompleteError && /cannot confirm/.test(err.message),
  );
});

// ---------------------------------------------------------------------------
// eBay: offer by SKU
// ---------------------------------------------------------------------------

const EBAY_PRODUCT = { sku: "SKU-EB-1", title: "Desk lamp", description: "Brass", price: 25, category_id: "112529", quantity: 1, condition: "NEW", image_urls: ["https://img.example/a.jpg"] };
const EBAY_POLICIES = { fulfillment_policy_id: "f1", payment_policy_id: "p1", return_policy_id: "r1", merchant_location_key: "loc1" };

function ebayConnector() {
  const c = new EbayConnector();
  c._getAccessToken = async () => "ebay-test-token";
  return c;
}

test("eBay: a published offer on the SKU is reused; no inventory or offer write", async () => {
  const f = stubFetch((url) => {
    if (url.includes("/sell/inventory/v1/offer?sku=")) return reply(200, { offers: [{ offerId: "O-1", status: "PUBLISHED", listing: { listingId: "L-1" } }] });
    return reply(500, { errors: [{ message: "should not write" }] });
  });
  try {
    const out = await ebayConnector().createListing(EBAY_PRODUCT, EBAY_POLICIES, { dryRun: false, tenantId: "t", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "L-1");
    assert.equal(f.calls.filter((c) => c.method !== "GET").length, 0, "no write call was made");
  } finally { f.restore(); }
});

test("eBay: an unpublished offer on the SKU is resumed: no second offer is created", async () => {
  const f = stubFetch((url, opts) => {
    if (url.includes("/sell/inventory/v1/offer?sku=")) return reply(200, { offers: [{ offerId: "O-DRAFT", status: "UNPUBLISHED" }] });
    if ((opts.method || "GET") === "PUT") return reply(204, undefined);
    return reply(500, {});
  });
  try {
    const out = await ebayConnector().createListing(EBAY_PRODUCT, EBAY_POLICIES, { dryRun: false, tenantId: "t", sleep: noSleep });
    assert.equal(out.offerId, "O-DRAFT");
    assert.equal(callsTo(f.calls, "POST", "/sell/inventory/v1/offer").length, 0);
  } finally { f.restore(); }
});

test("eBay: nothing on the SKU creates one offer; a failed look-up is retried first", async () => {
  let lookups = 0;
  const f = stubFetch((url, opts) => {
    if (url.includes("/sell/inventory/v1/offer?sku=")) {
      lookups += 1;
      return lookups === 1 ? reply(502, { errors: [] }) : reply(200, { offers: [] });
    }
    if ((opts.method || "GET") === "PUT") return reply(204, undefined);
    if ((opts.method || "GET") === "POST" && url.endsWith("/sell/inventory/v1/offer")) return reply(201, { offerId: "O-NEW" });
    return reply(500, {});
  });
  try {
    const out = await ebayConnector().createListing(EBAY_PRODUCT, EBAY_POLICIES, { dryRun: false, tenantId: "t", sleep: noSleep });
    assert.equal(lookups, 2);
    assert.equal(out.offerId, "O-NEW");
    assert.equal(callsTo(f.calls, "POST", "/sell/inventory/v1/offer").length, 1);
  } finally { f.restore(); }
});

test("eBay: a dry run makes no look-up and no write", async () => {
  const f = stubFetch(() => reply(500, {}));
  try {
    const out = await ebayConnector().createListing(EBAY_PRODUCT, EBAY_POLICIES, { dryRun: true, tenantId: "t" });
    assert.equal(out.dry_run, true);
    assert.equal(f.calls.length, 0);
  } finally { f.restore(); }
});

// ---------------------------------------------------------------------------
// Etsy: drafts and active listings by SKU, then the bridge create
// ---------------------------------------------------------------------------

test("Etsy: a draft with the SKU is reused; the bridge is never called", async () => {
  const f = stubFetch((url) => {
    if (url.includes("/shops/SHOP-9/listings?state=draft")) return reply(200, { results: [{ listing_id: 555, skus: ["SKU-ET-1"], state: "draft" }] });
    return reply(500, {});
  });
  try {
    const c = new EtsyConnector();
    c._getAccessToken = async () => ({ token: "etsy-tok", shopId: "SHOP-9" });
    const out = await c.createListing({ sku: "SKU-ET-1", title: "Mug" }, { dryRun: false, tenantId: "t", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "555");
    assert.equal(out.state, "draft");
    assert.equal(f.calls.filter((c2) => c2.url.includes("/etsy/create-listing")).length, 0);
    assert.ok(f.calls.every((c2) => c2.url.startsWith("https://openapi.etsy.com/v3/application/")), "uses the connector's API base");
  } finally { f.restore(); }
});

// ---------------------------------------------------------------------------
// Amazon: listing by seller + SKU
// ---------------------------------------------------------------------------

test("Amazon: an existing listing for the SKU is reused; no PUT is sent", async () => {
  const f = stubFetch((url, opts) => {
    if ((opts.method || "GET") === "GET") return reply(200, { sku: "SKU-AM-1", summaries: [{ status: ["BUYABLE"] }] });
    return reply(500, {});
  });
  try {
    const c = new AmazonConnector();
    c._getAccessToken = async () => ({ token: "amz-tok" });
    const out = await c.createListing({ sku: "SKU-AM-1", title: "Kettle", sellerId: "A1SELLER", marketplaceId: "ATVPDKIKX0DER", tenantId: "t" }, { dryRun: false, sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(f.calls.filter((c2) => c2.method === "PUT").length, 0);
    assert.match(f.calls[0].url, /\/listings\/2021-08-01\/items\/A1SELLER\/SKU-AM-1\?marketplaceIds=ATVPDKIKX0DER/);
  } finally { f.restore(); }
});

test("Amazon: no listing for the SKU (404) goes on to the listing write", async () => {
  const f = stubFetch((url, opts) => {
    if ((opts.method || "GET") === "GET") return reply(404, {});
    if ((opts.method || "GET") === "PUT") return reply(200, { status: "ACCEPTED" });
    return reply(500, {});
  });
  try {
    const c = new AmazonConnector();
    c._getAccessToken = async () => ({ token: "amz-tok" });
    await c.createListing({ sku: "SKU-AM-2", title: "Kettle", sellerId: "A1SELLER", marketplaceId: "ATVPDKIKX0DER", tenantId: "t" }, { dryRun: false, sleep: noSleep }).catch(() => {});
    const order = f.calls.map((c2) => c2.method);
    assert.equal(order[0], "GET", "the look-up runs first");
    assert.ok(order.includes("PUT"), "then the write is attempted");
  } finally { f.restore(); }
});

// ---------------------------------------------------------------------------
// TikTok Shop: product search by seller SKU
// ---------------------------------------------------------------------------

test("TikTok Shop: a non-deleted product with the seller SKU is reused; no create is sent", async () => {
  const f = stubFetch((url) => {
    if (url.includes("/product/202502/products/search")) return reply(200, { code: 0, data: { products: [{ id: "TT-P-1", status: "ACTIVATE" }] } });
    return reply(500, { code: 1 });
  });
  try {
    const c = new TikTokShopConnector();
    c._getAccessToken = async () => ({ token: "tt-tok" });
    const out = await c.createListing(
      { sku: "SKU-TT-1", title: "Bag", categoryId: "600001", shopCipher: "CIPHER-X", tenantId: "t" },
      { dryRun: false, sleep: noSleep },
    );
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "TT-P-1");
    const search = callsTo(f.calls, "POST", "/product/202502/products/search")[0];
    assert.ok(search, "search was called");
    assert.match(search.url, /shop_cipher=CIPHER-X/);
    assert.deepEqual(JSON.parse(search.body), { seller_skus: ["SKU-TT-1"] });
    assert.equal(callsTo(f.calls, "POST", "/product/202309/products").length, 0);
  } finally { f.restore(); }
});

test("TikTok Shop: a deleted product with the SKU does not count as live", async () => {
  const f = stubFetch((url) => {
    if (url.includes("/product/202502/products/search")) return reply(200, { code: 0, data: { products: [{ id: "TT-OLD", status: "DELETED" }] } });
    return reply(500, { code: 1 });
  });
  try {
    const c = new TikTokShopConnector();
    c._getAccessToken = async () => ({ token: "tt-tok" });
    const found = await c._findExistingProduct({ sku: "SKU-TT-2", shopCipher: "CIPHER-X", tenantId: "t" });
    assert.equal(found, null);
  } finally { f.restore(); }
});

// ---------------------------------------------------------------------------
// Facebook: catalog products keyed by retailer_id
// ---------------------------------------------------------------------------

test("Facebook: a catalog item with retailer_id = SKU is reused; no product POST", async () => {
  const f = stubFetch((url, opts) => {
    if (url.includes("/product_catalogs")) return reply(200, { data: [{ id: "CAT-1" }] });
    if (url.includes("/CAT-1/products?fields=")) return reply(200, { data: [{ id: "FBP-1", retailer_id: "SKU-FB-1" }] });
    if ((opts.method || "GET") === "POST") return reply(500, {});
    return reply(500, {});
  });
  try {
    const out = await new FacebookConnector().createListing({ sku: "SKU-FB-1", title: "Chair", price: 40 }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "FBP-1");
    assert.equal(callsTo(f.calls, "POST", "/products").length, 0);
  } finally { f.restore(); }
});

test("Facebook: the create body sends retailer_id, so a repeated POST is an upsert, not a second item", () => {
  const src = read("lib/channels/apiConnectors.js");
  const start = src.indexOf("class FacebookConnector extends");
  const body = src.slice(start, src.indexOf("\nclass ", start + 10));
  assert.match(body, /retailer_id: product\.sku,/);
});

// ---------------------------------------------------------------------------
// Instagram: caption is the match key
// ---------------------------------------------------------------------------

test("Instagram: a recent post with the same caption is reused; no media container is created", async () => {
  const c = new InstagramConnector();
  const product = { title: "Lamp", price: 25, description: "Brass", sku: "SKU-IG-1", images: ["https://img.example/a.jpg"] };
  const wanted = c._caption(product);
  const f = stubFetch((url, opts) => {
    if (url.includes("graph.instagram.com") && url.includes("/me?fields=id")) return reply(200, { id: "17841" });
    if (url.includes("/me/media?fields=id,caption")) return reply(200, { data: [{ id: "IG-1", caption: wanted }] });
    if ((opts.method || "GET") === "POST") return reply(500, {});
    return reply(500, {});
  });
  try {
    const out = await c.createListing(product, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "IG-1");
    assert.equal(callsTo(f.calls, "POST", "/me/media").length, 0);
  } finally { f.restore(); }
});

// ---------------------------------------------------------------------------
// Bonanza: booth items by SKU, only when a booth ID is set
// ---------------------------------------------------------------------------

test("Bonanza with no booth ID: the create runs once and is not retried", async () => {
  delete process.env.BONANZA_BOOTH_ID;
  let adds = 0;
  const f = stubFetch(() => {
    adds += 1;
    return reply(500, { addFixedPriceItemResponse: { errorMessage: "temporary" } });
  });
  try {
    await assert.rejects(
      new BonanzaConnector().createListing({ sku: "SKU-BON-1", title: "Vase", price: 12 }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep }),
    );
    assert.equal(adds, 1, "one try only");
    assert.equal(f.calls.filter((c) => c.body && c.body.includes("getBoothItemsRequest")).length, 0, "no booth look-up without a booth ID");
  } finally { f.restore(); }
});

test("Bonanza with a booth ID: a booth item with the SKU is reused; no add is sent", async () => {
  process.env.BONANZA_BOOTH_ID = "booth-test";
  const f = stubFetch((url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.getBoothItemsRequest) return reply(200, { getBoothItemsResponse: { items: [{ itemID: "BON-7", sku: "SKU-BON-2", status: "for_sale" }], totalEntries: 1 } });
    return reply(500, {});
  });
  try {
    const out = await new BonanzaConnector().createListing({ sku: "SKU-BON-2", title: "Vase", price: 12 }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "BON-7");
    assert.equal(f.calls.filter((c) => c.body && c.body.includes("addFixedPriceItemRequest")).length, 0);
  } finally { f.restore(); delete process.env.BONANZA_BOOTH_ID; }
});

test("Bonanza with a booth ID: a sold item with the SKU is adopted; no new listing is created", async () => {
  process.env.BONANZA_BOOTH_ID = "booth-test";
  const f = stubFetch((url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.getBoothItemsRequest) return reply(200, { getBoothItemsResponse: { items: [{ itemID: "BON-OLD", sku: "SKU-BON-3", status: "sold" }], totalEntries: 1 } });
    return reply(200, { addFixedPriceItemResponse: { itemId: "BON-NEW" } });
  });
  try {
    const out = await new BonanzaConnector().createListing({ sku: "SKU-BON-3", title: "Vase", price: 12 }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "BON-OLD");
    assert.equal(f.calls.filter((c) => c.body && c.body.includes("addFixedPriceItemRequest")).length, 0, "no add for an existing booth item");
  } finally { f.restore(); delete process.env.BONANZA_BOOTH_ID; }
});

test("Bonanza import copy without a SKU is adopted by eBay item id; never re-listed", async () => {
  process.env.BONANZA_BOOTH_ID = "booth-test";
  let addCalls = 0;
  const f = stubFetch((url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.getBoothItemsRequest) {
      return reply(200, { getBoothItemsResponse: { items: [{ itemID: "BON-9", ebayId: 444555666, title: "Vintage Card", status: "for_sale" }], totalEntries: 1 } });
    }
    addCalls += 1;
    return reply(200, { addFixedPriceItemResponse: { itemId: "BON-NEW" } });
  });
  try {
    const out = await new BonanzaConnector().createListing({ sku: undefined, title: "Vintage Card", price: 12, ebayListingId: "444555666" }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "BON-9");
    assert.equal(addCalls, 0, "no add when an eBay-id match is found");
  } finally { f.restore(); delete process.env.BONANZA_BOOTH_ID; }
});

test("Bonanza import copy without a SKU is adopted by normalised title; never re-listed", async () => {
  process.env.BONANZA_BOOTH_ID = "booth-test";
  let addCalls = 0;
  const f = stubFetch((url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.getBoothItemsRequest) {
      return reply(200, { getBoothItemsResponse: { items: [{ itemID: "BON-10", sku: null, ebayId: null, title: "  Grinch   Ornaments  ", status: "ready_to_post" }], totalEntries: 1 } });
    }
    addCalls += 1;
    return reply(200, { addFixedPriceItemResponse: { itemId: "BON-NEW" } });
  });
  try {
    const out = await new BonanzaConnector().createListing({ sku: undefined, title: "Grinch Ornaments", price: 12 }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "BON-10");
    assert.equal(addCalls, 0, "no add when a title match is found");
  } finally { f.restore(); delete process.env.BONANZA_BOOTH_ID; }
});

test("Bonanza duplicate titles on the booth: create nothing, report skipped", async () => {
  process.env.BONANZA_BOOTH_ID = "booth-test";
  let addCalls = 0;
  const f = stubFetch((url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.getBoothItemsRequest) {
      return reply(200, { getBoothItemsResponse: { items: [
        { itemID: "BON-11", title: "Base Set Charizard", status: "for_sale" },
        { itemID: "BON-12", title: "Base Set Charizard", status: "reserved" },
      ], totalEntries: 2 } });
    }
    addCalls += 1;
    return reply(200, { addFixedPriceItemResponse: { itemId: "BON-NEW" } });
  });
  try {
    await assert.rejects(
      new BonanzaConnector().createListing({ sku: "SKU-X", title: "Base Set Charizard", price: 12 }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep }),
      /Multiple Bonanza items titled/,
    );
    assert.equal(addCalls, 0, "no add when booth has duplicate titles");
  } finally { f.restore(); delete process.env.BONANZA_BOOTH_ID; }
});

test("Bonanza booth not online (HTTP 500 BoothNotOnline): reports waiting, not failed lookup", async () => {
  process.env.BONANZA_BOOTH_ID = "booth-test";
  let addCalls = 0;
  const f = stubFetch((url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.getBoothItemsRequest) {
      return reply(500, { getBoothItemsResponse: { errorMessage: { error: { type: "Bonapitit::BoothNotOnline", message: "The booth is not activated yet." } } } });
    }
    addCalls += 1;
    return reply(200, { addFixedPriceItemResponse: { itemId: "BON-NEW" } });
  });
  try {
    const out = await new BonanzaConnector().createListing({ sku: "SKU-X", title: "Vase", price: 12 }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep });
    assert.equal(out.ok, false);
    assert.equal(out.skipped, true);
    assert.equal(out.reason, "waiting: booth not activated yet");
    assert.equal(addCalls, 0, "no add when booth is not activated");
  } finally { f.restore(); delete process.env.BONANZA_BOOTH_ID; }
});

test("Bonanza failed second page of booth lookup: create nothing", async () => {
  process.env.BONANZA_BOOTH_ID = "booth-test";
  let page = 0;
  let addCalls = 0;
  const f = stubFetch((url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.getBoothItemsRequest) {
      page += 1;
      if (page === 1) {
        return reply(200, { getBoothItemsResponse: { items: [], totalEntries: 250 } }); // hasMore: page 2 needed
      }
      throw new Error("Bonanza page 2 blew up");
    }
    addCalls += 1;
    return reply(200, { addFixedPriceItemResponse: { itemId: "BON-NEW" } });
  });
  try {
    await assert.rejects(
      new BonanzaConnector().createListing({ sku: "SKU-X", title: "Vase", price: 12 }, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep }),
    );
    assert.equal(addCalls, 0, "no add when a lookup page fails");
  } finally { f.restore(); delete process.env.BONANZA_BOOTH_ID; }
});

// ---------------------------------------------------------------------------
// Every live create path uses the guard (Shopify and WooCommerce stay out)
// ---------------------------------------------------------------------------

test("the seven store creates all run lookup-before-create through the shared guard", () => {
  const src = [read("lib/channels/apiConnectors.js"), read("lib/channels/BonanzaConnector.js"), read("lib/channels/TikTokShopConnector.js")].join("\n");
  assert.equal((src.match(/guardedCreate\(\{/g) || []).length, 7);
  assert.ok((src.match(/require\("\.\/createGuard"\)/g) || []).length >= 1);
});

// ---------------------------------------------------------------------------
// Dashboard: attempt and last error
// ---------------------------------------------------------------------------

test("describeSyncRun: attempt defaults to 1; metadata attempt and first error text are read", () => {
  assert.deepEqual(describeSyncRun(null), { attempt: null, lastError: null });
  assert.deepEqual(describeSyncRun({ metadata: {}, errors: [] }), { attempt: 1, lastError: null });
  assert.deepEqual(
    describeSyncRun({ metadata: { attempt: 3 }, errors: [{ error: "eBay returned 503" }, { error: "second" }] }),
    { attempt: 3, lastError: "eBay returned 503" },
  );
  assert.deepEqual(
    describeSyncRun({ metadata: '{"attempt":2}', errors: '[{"sku":"S1","error":"Bad price"}]' }),
    { attempt: 2, lastError: "Bad price" },
  );
  assert.equal(describeSyncRun({ metadata: {}, errors: [{ error: "x".repeat(400) }] }).lastError.length, 300);
});

test("the sync status route adds attempt and lastError and keeps every existing key", () => {
  const src = read("pages/api/inventory/ebay-sync-status.js");
  for (const key of ["lastSync:", "startedAt:", "finishedAt:", "itemsSeen:", "errors:", "syncHistory:", "marketplaceInventoryCounts:"]) {
    assert.match(src, new RegExp(key.replace(":", "\\s*:")), key);
  }
  assert.match(src, /attempt: lastRun\.attempt,/);
  assert.match(src, /lastError: lastRun\.lastError,/);
  assert.match(src, /lastError: describeSyncRun\(log\)\.lastError,/);
});

test("the dashboard shows the try count and the last error, and does not rename keys", () => {
  const src = read("components/InventorySyncDashboard.tsx");
  assert.match(src, /Try \{status\.lastSync\.attempt\} of 3/);
  assert.match(src, /Last error: \{status\.lastSync\.lastError\}/);
  assert.match(src, /\(try \$\{log\.attempt\}\)/);
  assert.doesNotMatch(src, /paused_trial/);
});

test("Instagram: a caption that Instagram re-spaced still matches on its SKU line", async () => {
  const c = new InstagramConnector();
  const product = { title: "Lamp", price: 25, description: "Brass", sku: "SKU-IG-9", images: ["https://img.example/a.jpg"] };
  const normalized = `  Lamp  \r\n\r\n$25.00\r\n\r\nBrass\r\n\r\nSKU: SKU-IG-9  `;
  const f = stubFetch((url, opts) => {
    if (url.includes("graph.instagram.com") && url.includes("/me?fields=id")) return reply(200, { id: "17841" });
    if (url.includes("/me/media?fields=id,caption")) return reply(200, { data: [{ id: "IG-9", caption: normalized }] });
    return reply(500, {});
  });
  try {
    const out = await c.createListing(product, { dryRun: false, confirm: "PUBLISH_LIVE", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "IG-9");
    assert.equal(callsTo(f.calls, "POST", "/me/media").length, 0);
  } finally { f.restore(); }
});

test("Etsy: a SKU on the second page of a large shop is still found; the create is not repeated", async () => {
  const pageOne = Array.from({ length: 100 }, (_, i) => ({ listing_id: 1000 + i, skus: [`OTHER-${i}`], state: "draft" }));
  const pageTwo = [{ listing_id: 2222, skus: ["SKU-ET-BIG"], state: "draft" }];
  const f = stubFetch((url) => {
    if (url.includes("state=draft&limit=100&offset=0")) return reply(200, { results: pageOne });
    if (url.includes("state=draft&limit=100&offset=100")) return reply(200, { results: pageTwo });
    return reply(500, {});
  });
  try {
    const c = new EtsyConnector();
    c._getAccessToken = async () => ({ token: "etsy-tok", shopId: "SHOP-9" });
    const out = await c.createListing({ sku: "SKU-ET-BIG", title: "Mug" }, { dryRun: false, tenantId: "t", sleep: noSleep });
    assert.equal(out.reused, true);
    assert.equal(out.listingId, "2222");
  } finally { f.restore(); }
});
