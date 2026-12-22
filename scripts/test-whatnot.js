const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { WhatnotConnector, WHATNOT_API_BASE, normalizeOrderItem, orderIsSale, safeTokenShape } = require("../lib/channels/WhatnotConnector");
const health = require("../lib/channels/connectionHealth");
const { prepareShowItems, median, normalizeShowDate } = require("../lib/whatnotShowPrep");
const { runScheduledLaunchMonitor } = require("../lib/launchMonitor");
const whatnotSync = require("../lib/whatnotSync");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

class TestWhatnotConnector extends WhatnotConnector {
  async _getAccessToken() { return "private-test-token"; }
  async getTenantMetadata() { return { whatnot_category_id: "265", whatnot_dimension_profile_id: "905466" }; }
  async getDimensionProfiles() { return [{ id: "905466", name: "Default", active: true, dimensions: { length: 6, width: 4, height: 1, unit: "inch" }, weight: { value: 4, unit: "ounce" } }]; }
  async _saveProductLink() { this.savedLink = true; }
}

function jsonResponse(body, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }

test("Whatnot uses the production Seller REST v2 base and validates PAT shape without exposing it", () => {
  assert.equal(WHATNOT_API_BASE, "https://api.whatnot.com/seller-api/rest/v2");
  assert.equal(safeTokenShape("personal-token-123"), true);
  assert.equal(safeTokenShape("with whitespace"), false);
  assert.equal(safeTokenShape("x".repeat(4097)), false);
});

test("legacy 15-minute Whatnot sync uses the real connector with WHATNOT_API_TOKEN and no tenant id", async () => {
  const previousToken = process.env.WHATNOT_API_TOKEN;
  const previousFetch = global.fetch;
  process.env.WHATNOT_API_TOKEN = "env-whatnot-token";
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path: `${parsed.pathname}${parsed.search}`, method, body, auth: options.headers?.Authorization });
    if (parsed.pathname === `${new URL(WHATNOT_API_BASE).pathname}/products` && method === "GET") {
      return jsonResponse({ data: [{ id: "existing-product", external_id: "SKU-1" }], next_cursor: null });
    }
    if (parsed.pathname.endsWith("/users/me") && method === "GET") return jsonResponse({ id: "seller-1", username: "josh", display_name: "Josh" });
    if (parsed.pathname.endsWith("/orders") && method === "GET") {
      return jsonResponse({ data: [{ id: "order-1", status: "paid", created_at: new Date().toISOString() }], next_cursor: null });
    }
    if (parsed.pathname.endsWith("/orders/order-1/items") && method === "GET") {
      return jsonResponse({ data: [{ id: "line-1", product_id: "existing-product", quantity: 1 }], next_cursor: null });
    }
    if (parsed.pathname.endsWith("/variants") && method === "GET") {
      return jsonResponse({ data: [{ id: parsed.pathname.includes("created-product") ? "created-variant" : "existing-variant", inventory: { available_quantity: 4 } }], next_cursor: null });
    }
    if (parsed.pathname.endsWith("/inventory/set") && method === "POST") {
      return jsonResponse({ results: (body.items || []).map((item) => ({ variant_id: item.variant_id, status: "applied", previous_quantity: 1, new_quantity: item.quantity })) }, 207);
    }
    if (parsed.pathname.endsWith("/products") && method === "POST") return jsonResponse({ id: "created-product", url: "https://whatnot.example/created" }, 201);
    if (parsed.pathname.endsWith("/variants") && method === "PATCH") return jsonResponse({ variants: body.variants }, 207);
    if (parsed.pathname.endsWith("/merchandising/products/created-product") && method === "POST") return jsonResponse({ transaction_type: "buy_it_now" });
    throw new Error(`Unexpected legacy Whatnot request: ${method} ${parsed.pathname}`);
  };
  try {
    const connector = new WhatnotConnector();
    assert.equal(connector.getConnectionStatus instanceof Function, true);
    assert.equal((await connector.getConnectionStatus()).status, "configuration_required");
    const probe = await connector.testConnection();
    assert.equal(probe.status, "connected");
    assert.match(probe.detail, /@josh/);
    const catalog = await whatnotSync.loadWhatnotCatalogIndex(connector);
    assert.equal(catalog.byExternalId.get("SKU-1").id, "existing-product");
    const quantities = await whatnotSync.pushWhatnotQuantities({
      whatnot: connector,
      syncState: { items: { "SKU-1": { productId: "existing-product", quantity: 4, createdAt: new Date().toISOString() } } },
      ebayMap: new Map(),
      listingIdFor: () => null,
      whyGone: async () => "sold",
    });
    assert.equal(quantities.lowered.length, 1);
    assert.equal(calls.some((call) => call.method === "POST" && call.path.endsWith("/inventory/set") && call.body.items[0].quantity === 0), true);
    const orders = await whatnotSync.applyWhatnotOrders({
      whatnot: connector,
      syncState: { items: { "SKU-1": { productId: "existing-product", createdAt: new Date().toISOString() } } },
      ordersState: { checkpoint: null, orders: {}, items: {} },
      ebayMap: new Map([["listing-1", 1]]),
      listingIdFor: () => "listing-1",
      enabled: false,
    });
    assert.equal(orders.ordersRead, 1);
    assert.equal(orders.held.length, 1);
    const listing = await connector.createListing({
      title: "Sync-compatible card",
      sku: "SKU-2",
      price: 12,
      quantity: 2,
      category_id: "265",
      dimension_profile: { dimensions: { length: 6, width: 4, height: 1 }, weight: { value: 4, unit: "ounce" } },
      image_urls: ["https://images.example/card.jpg"],
    }, { dryRun: false, confirm: "PUBLISH_LIVE" });
    assert.deepEqual({ ok: listing.ok, published: listing.published, listingId: listing.listingId }, { ok: true, published: true, listingId: "created-product" });
    assert.ok(calls.some((call) => call.method === "POST" && call.path.endsWith("/inventory/set")));
    assert.ok(calls.some((call) => call.method === "GET" && call.path.startsWith(`${new URL(WHATNOT_API_BASE).pathname}/orders`)));
    assert.ok(calls.every((call) => call.auth === "Bearer env-whatnot-token"));
    assert.ok(calls.every((call) => !call.path.includes("whatnot_product_links")));
  } finally {
    global.fetch = previousFetch;
    if (previousToken === undefined) delete process.env.WHATNOT_API_TOKEN;
    else process.env.WHATNOT_API_TOKEN = previousToken;
  }
});

test("tenant-scoped Whatnot requests never fall back to WHATNOT_API_TOKEN", async () => {
  const previousToken = process.env.WHATNOT_API_TOKEN;
  process.env.WHATNOT_API_TOKEN = "shared-env-token";
  const calls = [];
  const connector = new WhatnotConnector({ fetchImpl: async (...args) => { calls.push(args); return jsonResponse({}); } });
  connector._getAccessToken = async () => { throw Object.assign(new Error("tenant token unavailable"), { code: "tenant_token_unavailable" }); };
  health.setStoreForTests({ async upsertHealth() {} });
  try {
    await assert.rejects(connector.request("GET", "/products", { tenantId: "tenant-1" }), { code: "tenant_auth_required" });
    await assert.rejects(connector.syncInventory([{ variant_id: "variant-1", quantity: 2 }], { tenantId: "tenant-1" }), { code: "tenant_auth_required" });
    await assert.rejects(connector.createListing({ sku: "S1", title: "Card", price: 2, imageUrl: "https://images.example/card.jpg" }, { tenantId: "tenant-1", dryRun: false, confirm: "CREATE_WHATNOT_DRAFT", sleep: async () => {} }), { code: "tenant_token_unavailable" });
    assert.equal(calls.length, 0);
  } finally {
    health.setStoreForTests(null);
    if (previousToken === undefined) delete process.env.WHATNOT_API_TOKEN;
    else process.env.WHATNOT_API_TOKEN = previousToken;
  }
});

test("Whatnot token probe sends Bearer auth and returns only seller display metadata", async () => {
  let request;
  const connector = new WhatnotConnector({ fetchImpl: async (url, options) => { request = { url: String(url), options }; return jsonResponse({ id: "seller-id", username: "sample-seller", display_name: "Sample Seller" }); } });
  const result = await connector.authenticateToken("secret-pat-never-returned");
  assert.equal(request.url, `${WHATNOT_API_BASE}/users/me`);
  assert.equal(request.options.headers.Authorization, "Bearer secret-pat-never-returned");
  assert.deepEqual(result, { id: "seller-id", username: "sample-seller", displayName: "Sample Seller" });
  assert.equal(JSON.stringify(result).includes("secret-pat-never-returned"), false);
});

test("Whatnot connection probes record reconnect health after a refused PAT without logging token material", async () => {
  const writes = [];
  health.setStoreForTests({ async upsertHealth(row) { writes.push(row); } });
  try {
    const connector = new WhatnotConnector({ fetchImpl: async () => jsonResponse({ error: "refused" }, 401) });
    connector._getAccessToken = async () => "secret-pat";
    const result = await connector.testTenantConnection("tenant-health");
    assert.equal(result.status, "configuration_required");
    assert.match(result.detail, /Reconnect Whatnot/);
    assert.equal(writes.at(-1).platform, "whatnot");
    assert.equal(writes.at(-1).status, "needs_reconnect");
    assert.equal(JSON.stringify(writes).includes("secret-pat"), false);
  } finally { health.setStoreForTests(null); }
});

test("launch monitor probes the tenant Whatnot token and records its connection health", async () => {
  const saved = [];
  const report = await runScheduledLaunchMonitor({
    env: { SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "placeholder", SECRET_KEY: "placeholder" },
    restImpl: async (_env, method, path) => path.includes("tenant_marketplace_connections")
      ? [{ tenant_id: "tenant-1", marketplace: "whatnot" }]
      : [],
    saveHealth: async (row) => saved.push(row),
    saveMonitorRun: async () => {},
    whatnot: { async testTenantConnection(tenantId) { assert.equal(tenantId, "tenant-1"); return { status: "connected", detail: "connected" }; } },
    now: Date.parse("2026-12-18T00:00:00Z"),
  });
  assert.equal(report.checked, 1);
  assert.equal(report.healthy, 1);
  assert.equal(saved[0].platform, "whatnot");
  assert.equal(saved[0].status, "ok");
});

test("Whatnot create makes a draft only, looks up SKU first, and does not mutate an existing match", async () => {
  const calls = [];
  const products = [];
  const fetchImpl = async (url, options = {}) => {
    const path = new URL(url).pathname;
    const method = options.method || "GET";
    calls.push({ path, method, body: options.body ? JSON.parse(options.body) : null, auth: options.headers?.Authorization });
    if (path.endsWith("/products") && method === "GET") return jsonResponse({ data: products, next_cursor: null });
    if (path.endsWith("/products") && method === "POST") {
      const product = { id: "remote-product-1", external_id: JSON.parse(options.body).external_id, url: "https://whatnot.example/item/1" };
      products.push(product); return jsonResponse(product, 201);
    }
    if (path.endsWith("/variants") && method === "GET") return jsonResponse({ data: [{ id: "remote-variant-1", sku: "SKU-1" }], next_cursor: null });
    if (path.endsWith("/variants") && method === "PATCH") return jsonResponse({ variants: [{ id: "remote-variant-1" }] }, 207);
    if (path.endsWith("/inventory/set")) return jsonResponse({ results: [{ status: "applied" }] }, 207);
    throw new Error(`Unexpected Whatnot request: ${method} ${path}`);
  };
  const connector = new TestWhatnotConnector({ fetchImpl, sleep: async () => {} });
  const product = { sku: "SKU-1", title: "Trading card", price: 12.5, quantity: 2, imageUrl: "https://images.example/card.jpg" };
  const dry = await connector.createListing(product);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.published, false);
  assert.equal(calls.length, 0);
  await assert.rejects(connector.createListing(product, { tenantId: "tenant-1", dryRun: false, confirm: "PUBLISH_LIVE" }), { code: "approval_required" });
  const first = await connector.createListing(product, { tenantId: "tenant-1", dryRun: false, confirm: "CREATE_WHATNOT_DRAFT", sleep: async () => {} });
  assert.equal(first.draft, true);
  assert.equal(first.published, false);
  assert.equal(first.variantId, "remote-variant-1");
  assert.equal(connector.savedLink, true);
  assert.deepEqual(calls.filter((call) => call.path.endsWith("/products")).map((call) => call.method), ["GET", "POST"]);
  assert.ok(calls.some((call) => call.path.endsWith("/inventory/set")));
  const createPayload = calls.find((call) => call.path.endsWith("/products") && call.method === "POST").body;
  assert.deepEqual(createPayload.dimension_profile, { dimensions: { length: 6, width: 4, height: 1, unit: "inch" }, weight: { value: 4, unit: "ounce" } });
  assert.ok(calls.every((call) => call.auth === "Bearer private-test-token"));
  assert.equal(calls.some((call) => call.path.includes("merchandising")), false);
  const second = await connector.createListing(product, { tenantId: "tenant-1", dryRun: false, confirm: "CREATE_WHATNOT_DRAFT", sleep: async () => {} });
  assert.equal(second.reused, true);
  assert.equal(second.requiresReview, true);
  assert.equal(second.draft, null);
  assert.equal(calls.filter((call) => call.path.endsWith("/products") && call.method === "POST").length, 1);
  assert.equal(calls.filter((call) => call.method === "PATCH").length, 1, "a matched existing listing is not modified");
});

test("Whatnot refuses a missing tenant, draft default, or an incomplete lookup", async () => {
  const noDefaults = new WhatnotConnector({ fetchImpl: async () => jsonResponse({ data: [], next_cursor: null }), sleep: async () => {} });
  noDefaults._getAccessToken = async () => "token";
  noDefaults.getTenantMetadata = async () => ({});
  await assert.rejects(noDefaults.createListing({ sku: "S1", title: "item", price: 1, imageUrl: "https://images.example/a.jpg" }, { dryRun: false, confirm: "CREATE_WHATNOT_DRAFT" }), { code: "whatnot_not_configured" });
  await assert.rejects(noDefaults.createListing({ sku: "S1", title: "item", price: 1, imageUrl: "https://images.example/a.jpg" }, { tenantId: "t1", dryRun: false, confirm: "CREATE_WHATNOT_DRAFT" }), { code: "draft_configuration_missing" });
  const failLookup = new WhatnotConnector({ fetchImpl: async () => new Response("no", { status: 503 }), sleep: async () => {} });
  failLookup._getAccessToken = async () => "token";
  await assert.rejects(failLookup.createListing({ sku: "S1", title: "item", price: 1, imageUrl: "https://images.example/a.jpg", whatnotCategoryId: "1", whatnotDimensionProfileId: "2" }, { tenantId: "t1", dryRun: false, confirm: "CREATE_WHATNOT_DRAFT", sleep: async () => {} }), { code: "whatnot_api_error" });
});

test("Whatnot order reads match Seller API paths, map pending fulfillment sales, and omit buyer data", async () => {
  const urls = [];
  const connector = new WhatnotConnector({ sleep: async () => {}, fetchImpl: async (url) => {
    const parsed = new URL(url); urls.push(parsed.pathname);
    if (parsed.pathname.endsWith("/orders")) return jsonResponse({ data: [{ id: "order-1", status: "pending_fulfillment", buyer: { id: "private-buyer", username: "buyer-name" }, amounts: { total: { amount: "9.50", currency: "USD" } }, created_at: "2026-12-17T12:00:00Z" }], next_cursor: null });
    if (parsed.pathname.endsWith("/orders/order-1/items")) return jsonResponse({ data: [{ id: "line-1", product_id: "p1", variant_id: "v1", product_external_id: "SKU-1", purchased_item: { title: "Card", sku: "SKU-1" }, quantity: 1, unit_price: { amount: "9.50", currency: "USD" } }], next_cursor: null });
    throw new Error("unexpected endpoint");
  } });
  connector._getAccessToken = async () => "secret";
  const orders = await connector.importOrders({ tenantId: "t1", maxPages: 1 });
  assert.equal(urls[0], "/seller-api/rest/v2/orders");
  assert.equal(urls[1], "/seller-api/rest/v2/orders/order-1/items");
  assert.equal(orders[0].items[0].sku, "SKU-1");
  assert.equal(orders[0].total, 9.5);
  assert.equal(JSON.stringify(orders).includes("private-buyer"), false);
  assert.equal(JSON.stringify(orders).includes("buyer-name"), false);
  assert.equal(orderIsSale(orders[0]), true);
  assert.equal(orderIsSale({ status: "pending", total: 12 }), false);
  assert.equal(orderIsSale({ status: "completed", cancelledAt: "2026-12-18T00:00:00Z" }), false);
  assert.equal(orderIsSale({ status: "failed", total: 12 }), false);
});

test("Whatnot show and shipping-profile reads use the documented Seller API routes", async () => {
  const paths = [];
  const connector = new WhatnotConnector({ fetchImpl: async (url) => {
    const parsed = new URL(url); paths.push(`${parsed.pathname}${parsed.search}`);
    if (parsed.pathname.endsWith("/shows")) return jsonResponse({ data: [{ id: "show-1", title: "Tonight", status: "scheduled" }] });
    if (parsed.pathname.endsWith("/shows/show-1")) return jsonResponse({ id: "show-1", title: "Tonight", status: "scheduled" });
    if (parsed.pathname.endsWith("/shipping/dimension_profiles")) return jsonResponse({ data: [{ id: "profile-1", active: true, dimensions: { length: 1 }, weight: { value: 1 } }] });
    throw new Error("unexpected endpoint");
  } });
  connector._getAccessToken = async () => "token";
  assert.equal((await connector.listShows({ tenantId: "t1", status: "scheduled" }))[0].id, "show-1");
  assert.equal((await connector.getShow("show-1", { tenantId: "t1" })).id, "show-1");
  assert.equal((await connector.getDimensionProfiles({ tenantId: "t1" }))[0].id, "profile-1");
  assert.deepEqual(paths, [
    "/seller-api/rest/v2/shows?status=scheduled&limit=50",
    "/seller-api/rest/v2/shows/show-1",
    "/seller-api/rest/v2/shipping/dimension_profiles?limit=50",
  ]);
});

test("Whatnot order normalization maps external SKU and safe sale fields", () => {
  const item = normalizeOrderItem({ id: 4, order_id: 5, product_external_id: "SKU-2", purchased_item: { title: "A" }, quantity: 3, unit_price: { amount: "2.25", currency: "USD" } });
  assert.deepEqual(item, { id: "4", orderId: "5", sku: "SKU-2", productId: null, variantId: null, title: "A", description: "", quantity: 3, unitPrice: 2.25, currency: "USD" });
});

test("Show Prep ranks 90-day sales, 30-day listings, and followers using genuine sold prices", () => {
  const now = Date.parse("2026-12-18T00:00:00Z");
  const result = prepareShowItems({
    now,
    products: [
      { id: "p1", sku: "FAST", title: "Fast mover", quantity: 2, created_at: "2026-12-17T00:00:00Z" },
      { id: "p2", sku: "OLD", title: "Aged listing", quantity: 1, ebay_listing_id: "listing-old", created_at: "2026-11-01T00:00:00Z", sold_price: 8 },
      { id: "p3", sku: "FOLLOW", title: "Followed item", quantity: 1, created_at: "2026-12-17T00:00:00Z" },
      { id: "p4", sku: "ZERO", title: "No stock", quantity: 0, created_at: "2026-10-01T00:00:00Z" },
      { id: "p5", sku: "UNQUALIFIED", title: "No signal", quantity: 4, created_at: "2026-12-17T00:00:00Z" },
    ],
    orders: [{ id: "o1", order_status: "paid", created_at: "2026-12-17T00:00:00Z" }, { id: "o2", order_status: "failed", created_at: "2026-12-17T00:00:00Z" }],
    orderItems: [{ order_id: "o1", sku: "FAST", unit_price: 10, quantity: 2 }, { order_id: "o2", sku: "OLD", unit_price: 99, quantity: 5 }],
    followers: [{ sku: "FOLLOW", state: "active" }, { sku: "FOLLOW", state: "active" }],
  });
  assert.deepEqual(result.map((item) => item.sku), ["FAST", "FOLLOW", "OLD"]);
  assert.equal(result[0].saleCount90d, 2);
  assert.equal(result[0].suggestedStartingBid, 10);
  assert.equal(result[1].followerCount, 2);
  assert.equal(result[2].listed, true);
  assert.equal(result[2].daysListed >= 30, true);
  assert.equal(result[2].suggestedStartingBid, 8);
  assert.equal(median([2, 10, 8]), 8);
  assert.equal(normalizeShowDate("2026-02-30"), null);
  assert.equal(normalizeShowDate("2026-12-18"), "2026-12-18");
});

test("Show Prep and draft routes preserve draft-only policy, owner auth, and buyer privacy", () => {
  const ui = read("pages/whatnot/show-prep.js");
  const api = read("pages/api/whatnot/show-prep.js");
  const createRoute = read("pages/api/channels/whatnot/create-listing.js");
  const accounts = read("pages/connected-accounts.js");
  const genericTest = read("pages/api/channels/test.js");
  const connector = read("lib/channels/WhatnotConnector.js");
  assert.match(ui, /no product was put into a Whatnot show/);
  assert.match(ui, /suggestedStartingBid/);
  assert.match(api, /new WhatnotConnector\(\)\.listShows/);
  assert.match(api, /marketplace_listings\?select=created_at,marketplace,products!inner\(sku\)/);
  assert.doesNotMatch(api, /buyer_email|buyer_name|destination_address/);
  assert.match(api, /state: "prepared"/);
  assert.match(createRoute, /requireSession/);
  assert.match(createRoute, /session\.role !== "owner"/);
  assert.match(createRoute, /CREATE_WHATNOT_DRAFT/);
  assert.match(createRoute, /tenantId: session\.tenantId/);
  assert.match(connector, /if \(!tenantId\) throw new WhatnotListingError\("whatnot_not_connected"/);
  assert.match(connector, /on_conflict=tenant_id,sku/);
  assert.match(connector, /tenant_id: tenantId/);
  assert.doesNotMatch(createRoute, /PUBLISH_LIVE|console\.(log|error)/);
  assert.match(accounts, /Create Whatnot draft/);
  assert.match(accounts, /CREATE_WHATNOT_DRAFT/);
  assert.match(genericTest, /channel === "whatnot"/);
  assert.match(genericTest, /testTenantConnection\(session\.tenantId\)/);
});

test("Whatnot settings use a masked token and API responses contain no credential echo", () => {
  const page = read("pages/connected-accounts.js");
  const connect = read("pages/api/channels/whatnot/connect.js");
  assert.match(page, /type="password"/);
  assert.match(page, /setWhatnotToken\(""\)/);
  assert.match(connect, /authenticateToken\(token\)/);
  assert.match(connect, /p_refresh_token: token/);
  assert.doesNotMatch(connect, /console\.(log|error).*token/i);
  assert.doesNotMatch(connect, /personalAccessToken: token.*json/);
});

function whatnotConnector(fetchImpl) {
  return new WhatnotConnector({ fetchImpl });
}

test("Whatnot request() retries a read on 429 then succeeds on 200", async () => {
  process.env.WHATNOT_API_TOKEN = "wn_pat_test_token";
  let attempts = 0;
  const connector = whatnotConnector(async (url, options) => {
    attempts += 1;
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/products") && (options.method || "GET") === "GET") {
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: "rate limited" }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "1" },
        });
      }
      return new Response(JSON.stringify({ data: [{ id: "p-1" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected request: ${options.method} ${parsed.pathname}`);
  });
  try {
    const out = await connector.request("GET", "/products", { ok: [200], step: "list_products" });
    assert.equal(out.json.data.length, 1);
    assert.equal(attempts, 2, "one retry after 429");
  } finally {
    delete process.env.WHATNOT_API_TOKEN;
  }
});

test("Whatnot request() retries /inventory/set on 429 reusing the same idempotency key", async () => {
  process.env.WHATNOT_API_TOKEN = "wn_pat_test_token";
  let attempts = 0;
  const sentBodies = [];
  const connector = whatnotConnector(async (url, options) => {
    attempts += 1;
    const parsed = new URL(url);
    const body = options.body ? JSON.parse(options.body) : null;
    if (parsed.pathname.endsWith("/inventory/set") && options.method === "POST") {
      sentBodies.push(body);
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: "rate limited" }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ results: [{ status: "applied" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new Error(`Unexpected request: ${options.method} ${parsed.pathname}`);
  });
  try {
    const idemKey = "idem-key-123";
    const out = await connector.request("POST", "/inventory/set", {
      body: { items: [{ variant_id: "v-1", quantity: 5, idempotency_key: idemKey }] },
      ok: [200],
      step: "set_inventory",
    });
    assert.equal(out.json.results.length, 1);
    assert.equal(attempts, 2, "one retry after 429");
    assert.deepEqual(sentBodies, [sentBodies[0], sentBodies[0]], "same idempotency key reused on retry");
    assert.equal(sentBodies[0].items[0].idempotency_key, idemKey);
  } finally {
    delete process.env.WHATNOT_API_TOKEN;
  }
});

test("Whatnot request() never auto-retries POST /products on 429", async () => {
  process.env.WHATNOT_API_TOKEN = "wn_pat_test_token";
  let attempts = 0;
  const connector = whatnotConnector(async (url, options) => {
    attempts += 1;
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/products") && options.method === "POST") {
      return new Response(JSON.stringify({ error: "rate limited" }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected request: ${options.method} ${parsed.pathname}`);
  });
  try {
    await assert.rejects(
      connector.request("POST", "/products", { body: { title: "x" }, ok: [201], step: "create_product" }),
      { code: "listing_failed" },
    );
    assert.equal(attempts, 1, "no retry for POST /products on 429");
  } finally {
    delete process.env.WHATNOT_API_TOKEN;
  }
});

test("Whatnot request() exhausts 429 retries and fails", async () => {
  process.env.WHATNOT_API_TOKEN = "wn_pat_test_token";
  let attempts = 0;
  const connector = whatnotConnector(async (url, options) => {
    attempts += 1;
    return new Response(JSON.stringify({ error: "rate limited" }), {
      status: 429,
      headers: { "Content-Type": "application/json" },
    });
  });
  try {
    await assert.rejects(
      connector.request("GET", "/products", { ok: [200], step: "list_products" }),
      { code: "listing_failed" },
    );
    assert.equal(attempts, WhatnotConnector.MAX_429_RETRIES, "retries up to the max then fails");
  } finally {
    delete process.env.WHATNOT_API_TOKEN;
  }
});
