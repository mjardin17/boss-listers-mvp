"use strict";
// EBAY FIRST steps 1-2: first-seen detection on the scheduled sync, recorded
// once per tenant+sku, and the carry-over report to other connected sites.
// Fakes only: injected fake eBay fetcher + fake REST. No network, no database,
// nothing posts anywhere.

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-service-role-placeholder";

const {
  recordNewEbayListing,
  listNewEbayListings,
  assessCarryOver,
  saveCarryOverReport,
  createWaitingVideoDrafts,
} = require("../lib/newEbayListings");
const { runEbayInventorySync } = require("../lib/inventorySyncService");

const TENANT = "11111111-1111-4111-8111-111111111111";

// Minimal in-memory PostgREST-ish fake for the three tables this feature reads.
function fakeRest({ links = [], connections = [] } = {}) {
  const rows = [];
  const calls = [];
  const restCall = async (path, options = {}) => {
    calls.push({ path, method: options.method || "GET" });
    const body = options.body ? JSON.parse(options.body) : null;
    if (path.startsWith("/new_ebay_listings") && options.method === "PATCH") {
      const sku = decodeURIComponent(/sku=eq.([^&]+)/.exec(path)[1]);
      const row = rows.find((r) => r.sku === sku);
      if (row) Object.assign(row, body);
      return [row || null];
    }
    if (path === "/new_ebay_listings" && (options.method || "GET") === "POST") {
      const row = { id: `row-${rows.length + 1}`, first_seen_at: "2026-12-29T00:00:00.000Z", carry_over: {}, ...body };
      rows.push(row);
      return [row];
    }
    if (path.startsWith("/new_ebay_listings?")) {
      const skuMatch = /sku=eq.([^&]+)/.exec(path);
      if (skuMatch) return rows.filter((r) => r.sku === decodeURIComponent(skuMatch[1]));
      return rows.slice().sort((a, b) => String(b.first_seen_at).localeCompare(String(a.first_seen_at)));
    }
    if (path.startsWith("/marketplace_listings")) return links;
    if (path.startsWith("/tenant_marketplace_connections")) return connections;
    return [];
  };
  return { restCall, rows, calls };
}

const ebayProduct = (overrides = {}) => ({
  sku: "EBAY-1",
  title: "Pokemon 151 Charizard ex SIR",
  price: 399.99,
  quantity: 1,
  imageUrl: "https://img.example.invalid/card.jpg",
  imageUrls: ["https://img.example.invalid/card.jpg"],
  ebayListingId: "123456789012",
  source: "ebay",
  ...overrides,
});

test("record: a first-seen listing is recorded once; the second sighting inserts nothing", async () => {
  const { restCall, rows } = fakeRest();
  const first = await recordNewEbayListing({ tenantId: TENANT, product: ebayProduct(), productId: "prod-1", restCall });
  assert.equal(first.recorded, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sku, "EBAY-1");
  assert.equal(rows[0].ebay_listing_id, "123456789012");
  assert.equal(rows[0].price, 399.99);
  assert.equal(rows[0].status, "new");

  const second = await recordNewEbayListing({ tenantId: TENANT, product: ebayProduct(), productId: "prod-1", restCall });
  assert.equal(second.recorded, false);
  assert.equal(second.alreadySeen, true);
  assert.equal(rows.length, 1, "still exactly one record");
});

test("record: the blocked Base Set 2 Charizard 4/130 is never recorded, and a sku-less product is skipped", async () => {
  const { restCall, rows } = fakeRest();
  const blocked = await recordNewEbayListing({
    tenantId: TENANT,
    product: ebayProduct({ sku: "BAD-1", title: "Base Set 2 Charizard 4/130 PSA 9" }),
    restCall,
  });
  assert.equal(blocked.blocked, true);
  assert.equal(rows.length, 0);
  const noSku = await recordNewEbayListing({ tenantId: TENANT, product: ebayProduct({ sku: "" }), restCall });
  assert.equal(noSku.recorded, false);
  assert.equal(rows.length, 0);
});

test("carry-over: connected-but-not-copied, got-it, not-connected and not-used are reported plainly", async () => {
  const { restCall } = fakeRest({
    links: [{ marketplace: "facebook" }],
    connections: [
      { marketplace: "facebook", environment: "production" },
      { marketplace: "shopify", environment: "production" },
      { marketplace: "instagram", environment: "sandbox" },
    ],
  });
  const report = await assessCarryOver({ tenantId: TENANT, productId: "prod-1", sku: "EBAY-1", restCall });
  const bySite = Object.fromEntries(report.sites.map((s) => [s.site, s]));
  assert.equal(bySite.facebook.state, "got_it");
  assert.equal(bySite.shopify.state, "not_carried");
  assert.match(bySite.shopify.reason, /Outbound sync|ask Buddy/);
  assert.equal(bySite.instagram.state, "not_connected", "sandbox environment does not count as connected");
  assert.equal(bySite.whatnot.state, "not_connected");
  assert.equal(bySite.amazon.state, "not_used");
  assert.equal(bySite.etsy.state, "not_used");
  assert.equal(bySite.tiktok_shop.state, "not_used");
  assert.match(report.summary, /not used in this workspace/);
  assert.match(report.summary, /Connected but not carried: Shopify/);
});

test("carry-over: a failed read reports unknown instead of throwing", async () => {
  const failing = async () => { throw new Error("table missing"); };
  const report = await assessCarryOver({ tenantId: TENANT, productId: "prod-1", sku: "EBAY-1", restCall: failing });
  assert.ok(report.sites.every((s) => s.state === "unknown" || s.state === "not_used"));
  assert.match(report.summary, /not used in this workspace/);
});

test("list + save: rows come back newest first and the saved report sticks", async () => {
  const { restCall, rows } = fakeRest();
  await recordNewEbayListing({ tenantId: TENANT, product: ebayProduct(), restCall });
  const report = await assessCarryOver({ tenantId: TENANT, sku: "EBAY-1", restCall });
  assert.equal(await saveCarryOverReport({ tenantId: TENANT, sku: "EBAY-1", report, restCall }), true);
  assert.equal(rows[0].carry_over.summary, report.summary);
  const listed = await listNewEbayListings(TENANT, { restCall });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].title, "Pokemon 151 Charizard ex SIR");
});

test("scheduled run: runEbayInventorySync surfaces new listings with their carry-over report (fake eBay client)", async () => {
  const { restCall, rows } = fakeRest({
    connections: [{ marketplace: "shopify", environment: "production" }],
  });
  // Seed the recorded row the way syncEbayProducts would have during the run.
  await recordNewEbayListing({ tenantId: TENANT, product: ebayProduct(), productId: "prod-1", restCall });
  const fetcher = { fetchAllListings: async () => [ebayProduct()] };
  const syncService = {
    syncEbayProducts: async () => ({
      created: 1,
      updated: 0,
      skipped: 0,
      errors: [],
      conflicts: [],
      newListings: [{ sku: "EBAY-1", title: ebayProduct().title, price: 399.99, imageUrl: ebayProduct().imageUrl, ebayListingId: "123456789012", productId: "prod-1" }],
    }),
    recordSyncLog: async () => ({}),
    recordFailedSync: async () => ({}),
  };
  const result = await runEbayInventorySync({
    tenantId: TENANT,
    trigger: "scheduled",
    deps: { fetcher, syncService, newListingRestCall: restCall },
  });
  assert.equal(result.newListingsCount, 1);
  assert.equal(result.newListings[0].sku, "EBAY-1");
  assert.equal(result.newListings[0].carryOver.sites.find((s) => s.site === "shopify").state, "not_carried");
  // The report was saved onto the seeded row through the fake REST.
  assert.equal(rows.length, 1);
  assert.equal(rows[0].carry_over.summary, result.newListings[0].carryOver.summary);
});

test("dry run records nothing new", async () => {
  const fetcher = { fetchAllListings: async () => [ebayProduct()] };
  const syncService = {
    syncEbayProducts: async () => ({ created: 0, updated: 1, errors: [], newListings: [] }),
    recordSyncLog: async () => { throw new Error("dry run must not log"); },
    recordFailedSync: async () => {},
  };
  const result = await runEbayInventorySync({ tenantId: TENANT, trigger: "scheduled", dryRun: true, deps: { fetcher, syncService } });
  assert.equal(result.newListingsCount, 0);
});

test("Buddy tool new_ebay_listings: read-only status with carry report, injected fake list", async () => {
  const tools = loadTsModule("lib/buddy/tools.ts");
  assert.ok(tools.BUDDY_TOOL_NAMES.includes("new_ebay_listings"));
  assert.deepEqual(tools.BUDDY_TOOL_ROUTES.new_ebay_listings, ["/api/inventory/new-ebay-listings"]);
  const deps = {
    listProducts: async () => [],
    listOrders: async () => [],
    tenantId: TENANT,
    listNewEbayListings: async () => [{
      sku: "EBAY-1",
      title: "Pokemon 151 Charizard ex SIR",
      price: 399.99,
      image_url: "https://img.example.invalid/card.jpg",
      first_seen_at: "2026-12-29T00:00:00.000Z",
      video_draft_id: null,
      carry_over: { summary: "Connected but not carried: Shopify.", sites: [{ site: "shopify", label: "Shopify", state: "not_carried", reason: "x" }] },
    }],
  };
  const out = await tools.runTool("new_ebay_listings", { action: "status" }, deps);
  assert.equal(out.result.ok, true);
  assert.equal(out.result.count, 1);
  assert.equal(out.result.newListings[0].sku, "EBAY-1");
  assert.match(out.result.newListings[0].carryOver, /Shopify/);
  const bad = await tools.runTool("new_ebay_listings", { action: "post" }, deps);
  assert.match(bad.result.error, /Read-only/);
});

// ---------- step 3: one waiting draft per new listing ----------

test("step 3: saved style for the category makes a stock commercial; no saved style makes the plain video", async () => {
  const { restCall, rows } = fakeRest();
  await recordNewEbayListing({ tenantId: TENANT, product: ebayProduct(), restCall });
  await recordNewEbayListing({ tenantId: TENANT, product: ebayProduct({ sku: "EBAY-2", title: "Vintage desk lamp brass", ebayListingId: "999" }), restCall });

  const seen = [];
  const createDraftFn = async (args) => { seen.push(args); return { id: `draft-${args.items[0].sku}` }; };
  const listStylesFn = () => [
    { id: "ready-cards", ready: true, category: "cards", backgroundId: "ready-bg" },
    { id: "mine-1", category: "cards", backgroundId: "cards-holo-sweep-1", introText: "My cards", fontSize: "big", speed: "calm" },
  ];
  const items = [
    { sku: "EBAY-1", title: "Pokemon 151 Charizard ex SIR", price: 399.99, imageUrl: "https://img.example.invalid/card.jpg", ebayListingId: "123456789012", productId: "prod-1" },
    { sku: "EBAY-2", title: "Vintage desk lamp brass", price: 45, imageUrl: "https://img.example.invalid/lamp.jpg", ebayListingId: "999", productId: "prod-2" },
  ];
  const results = await createWaitingVideoDrafts({ tenantId: TENANT, newListings: items, restCall, createDraftFn, listStylesFn });
  assert.equal(results.length, 2);
  assert.equal(results[0].created, true);
  assert.equal(results[0].kind, "stock-commercial");
  assert.equal(seen[0].stockCommercial.backgroundId, "cards-holo-sweep-1", "the SAVED style wins over the ready-made one");
  assert.equal(seen[0].stockCommercial.mode, "single");
  assert.equal(seen[0].items[0].priceMedian, 399.99);
  assert.equal(seen[0].items[0].storeUrl, "https://www.ebay.com/itm/123456789012");
  assert.equal(seen[0].items[0].ebayListingId, "123456789012");
  assert.equal(results[1].created, true);
  assert.equal(results[1].kind, "plain");
  assert.equal(seen[1].stockCommercial, null);
  // Both rows marked with their draft id, exactly once each.
  assert.equal(rows.find((r) => r.sku === "EBAY-1").status, "draft_created");
  assert.equal(rows.find((r) => r.sku === "EBAY-1").video_draft_id, "draft-EBAY-1");
  assert.equal(items[0].videoDraftId, "draft-EBAY-1");

  // Second pass: drafts already exist -> skipped, builder not called again.
  seen.length = 0;
  const again = await createWaitingVideoDrafts({ tenantId: TENANT, newListings: items, restCall, createDraftFn, listStylesFn });
  assert.equal(again[0].skipped, "draft_already_created");
  assert.equal(again[1].skipped, "draft_already_created");
  assert.equal(seen.length, 0);
});

test("step 3: no photo and blocked items are skipped without calling the draft builder", async () => {
  const { restCall } = fakeRest();
  let called = 0;
  const createDraftFn = async () => { called++; return { id: "x" }; };
  const results = await createWaitingVideoDrafts({
    tenantId: TENANT,
    newListings: [
      { sku: "NP-1", title: "No photo item", price: 10, imageUrl: null },
      { sku: "BAD-9", title: "Base Set 2 Charizard 4/130", price: 10, imageUrl: "https://img.example.invalid/c.jpg" },
    ],
    restCall,
    createDraftFn,
    listStylesFn: () => [],
  });
  assert.equal(results[0].skipped, "no_photo");
  assert.equal(results[1].skipped, "blocked");
  assert.equal(called, 0);
});

test("step 3 via sync run: drafts are created for new listings and marked on their rows (fake builder)", async () => {
  const { restCall, rows } = fakeRest();
  await recordNewEbayListing({ tenantId: TENANT, product: ebayProduct(), productId: "prod-1", restCall });
  const fetcher = { fetchAllListings: async () => [ebayProduct()] };
  const syncService = {
    syncEbayProducts: async () => ({
      created: 1, updated: 0, skipped: 0, errors: [], conflicts: [],
      newListings: [{ sku: "EBAY-1", title: ebayProduct().title, price: 399.99, imageUrl: ebayProduct().imageUrl, ebayListingId: "123456789012", productId: "prod-1" }],
    }),
    recordSyncLog: async () => ({}),
    recordFailedSync: async () => ({}),
  };
  const created = [];
  const result = await runEbayInventorySync({
    tenantId: TENANT,
    trigger: "scheduled",
    deps: {
      fetcher, syncService,
      newListingRestCall: restCall,
      videoDraftDeps: {
        createDraftFn: async (args) => { created.push(args); return { id: "draft-sync-1" }; },
        listStylesFn: () => [],
      },
    },
  });
  assert.equal(created.length, 1);
  assert.equal(result.newListings[0].videoDraftId, "draft-sync-1");
  assert.equal(result.newListings[0].draftKind, "plain");
  assert.equal(rows[0].video_draft_id, "draft-sync-1");
  assert.equal(rows[0].status, "draft_created");
});

// ---------- step 4: Approve offers "Put on eBay listing" (existing flow) ----------

test("step 4: a step-3 draft waits as drafting, then Approve makes it eligible for Put on eBay listing", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-ebay-first-"));
  const prevData = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  try {
    const { createDraft, markReadyForReview, extractDraftEbayListing, isDraftApproved } = require("../lib/videoDraft");
    const draft = await createDraft({
      items: [{
        id: "prod-1", sku: "EBAY-1", title: "Pokemon 151 Charizard ex SIR",
        priceMedian: 399.99, priceSource: "ebay-listing",
        imageUrl: "https://img.example.invalid/card.jpg",
        storeUrl: "https://www.ebay.com/itm/123456789012",
        ebayListingId: "123456789012", category: "cards", lane: "cards",
      }],
      channel: { name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
      format: "short",
      tenantId: TENANT,
      ownerUserId: null,
    });
    assert.equal(draft.status, "drafting", "the draft only waits — nothing posts on its own");
    assert.ok(draft.trackedLink && draft.trackedLink.shortUrl, "tracked link present");
    const listing = extractDraftEbayListing(draft);
    assert.ok(listing, "single-item eBay draft resolves to its eBay listing");
    assert.equal(listing.listingId, "123456789012");
    assert.equal(isDraftApproved(draft), false, "not approved yet, so no Put on eBay offer");

    const approved = await markReadyForReview(draft.id);
    assert.equal(approved.status, "ready_for_review");
    assert.equal(isDraftApproved(approved), true, "after Approve the existing Put on eBay listing panel is offered");
    // The existing eBay Media API send stays behind its explicit confirm word.
    const ebayVideo = require("../lib/ebayListingVideo");
    assert.equal(typeof ebayVideo.SEND_VIDEO_CONFIRM, "string");
    assert.ok(ebayVideo.SEND_VIDEO_CONFIRM.length > 0);
  } finally {
    if (prevData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevData;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
