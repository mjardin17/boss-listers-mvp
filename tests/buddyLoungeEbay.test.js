"use strict";
// Fake-client tests for the three Lounge-to-eBay Buddy tools:
//   - lounge_ebay_preview (GET /api/intake/ebay-preview)
//   - ebay_shipping_policy (POST /api/intake/ebay-shipping + local read)
//   - propose_lounge_ebay_post (POST /api/intake/ebay-post via /api/buddy/confirm)
// Zero real network calls; uses in-memory fake eBay clients and temp files only.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("../scripts/helpers/load-ts");
const auth = require("../lib/requireSession");
const trial = require("../lib/trial/trialGate");
const { savedShippingPolicyId, saveShippingPolicyId } = require("../lib/ebaySettings");

const tools = loadTsModule("lib/buddy/tools.ts");

const makeDraft = (id, over = {}, fields = {}) => ({
  id,
  tenantId: "t1",
  photos: ["https://img.test/1.jpg"],
  stage: "review",
  status: "approved",
  draft: {
    title: "Red Line Camaro",
    description: "Clean red diecast car.",
    condition: "used",
    category: "Diecast Cars",
    ebayCategoryId: "333",
    specifics: { Brand: "Hot Wheels" },
    ...fields,
  },
  price: { suggested: 12.5, basis: "real-data", note: "" },
  sku: `IN-${id}`,
  log: [],
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const fakeRules = async () => ({
  aspects: [{ name: "Brand", required: true, multi: false, listOnly: false, values: [] }],
  conditions: [{ id: "3000", name: "Used", needs: [] }],
});

const fakePolicies = (shippingId = "FLAT", why = "default") => async () => {
  const options = [
    { id: "FLAT", name: "Flat $5", by_weight: false },
    { id: "FREE", name: "Free", by_weight: false },
  ];
  const picked = options.find((o) => o.id === shippingId) || options[0];
  return {
    fulfillment_policy_id: picked.id,
    payment_policy_id: "PAY",
    return_policy_id: "RET",
    merchant_location_key: "HOME",
    names: { shipping: picked.name, payment: "Pay", returns: "30 days" },
    needs_weight: false,
    shipping_choice: { why, options },
  };
};

const jsonReply = (body, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status });

function fakeEbayFetch() {
  const state = {
    items: {},
    offers: {},
    calls: [],
    shipping: [
      { fulfillmentPolicyId: "FLAT", name: "Flat $5" },
      { fulfillmentPolicyId: "FREE", name: "Free" },
    ],
    listings: 0,
  };
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    const body = typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : null;
    state.calls.push({ host: url.host, method, path: url.pathname, body });
    if (url.host === "db.test") return jsonReply(url.pathname.includes("get_decrypted") ? "REFRESH" : []);
    // Enforce: eBay only — no other marketplace or social site may ever be contacted.
    assert.equal(url.host, "api.ebay.com", `No other site may be called: ${url}`);
    const p = url.pathname;
    if (p.endsWith("/oauth2/token")) return jsonReply({ access_token: "TOKEN" });
    if (p.endsWith("/get_default_category_tree_id")) return jsonReply({ categoryTreeId: "0" });
    if (p.endsWith("/get_item_aspects_for_category")) {
      return jsonReply({ aspects: [{ localizedAspectName: "Brand", aspectConstraint: { aspectRequired: true } }] });
    }
    if (p.endsWith("/get_item_condition_policies")) {
      return jsonReply({
        itemConditionPolicies: [{ categoryId: "333", itemConditions: [{ conditionId: "3000", conditionDescription: "Used" }] }],
      });
    }
    if (p.endsWith("/fulfillment_policy")) return jsonReply({ fulfillmentPolicies: state.shipping });
    if (p.endsWith("/payment_policy")) return jsonReply({ paymentPolicies: [{ paymentPolicyId: "PAY", name: "Pay" }] });
    if (p.endsWith("/return_policy")) return jsonReply({ returnPolicies: [{ returnPolicyId: "RET", name: "30 days" }] });
    if (p.endsWith("/inventory/v1/location")) return jsonReply({ locations: [{ merchantLocationKey: "HOME" }] });
    const itemSku = p.match(/\/inventory_item\/(.+)$/)?.[1];
    if (itemSku && method === "PUT") {
      state.items[itemSku] = body;
      return jsonReply(null, 204);
    }
    if (p.endsWith("/offer") && method === "GET") {
      const offer = state.offers[url.searchParams.get("sku")];
      return offer
        ? jsonReply({ offers: [offer] })
        : jsonReply({ errors: [{ errorId: 25713, message: "This Offer is not available." }] }, 404);
    }
    if (p.endsWith("/offer") && method === "POST") {
      state.offers[body.sku] = { ...body, offerId: `O-${body.sku}`, status: "UNPUBLISHED" };
      return jsonReply({ offerId: `O-${body.sku}` }, 201);
    }
    const [, offerId, publish] = p.match(/\/offer\/([^/]+)(\/publish)?$/) || [];
    const offer = Object.values(state.offers).find((o) => o.offerId === offerId);
    if (offer && method === "PUT") {
      Object.assign(offer, body);
      return jsonReply(null, 204);
    }
    if (offer && publish) {
      state.listings += 1;
      Object.assign(offer, { status: "PUBLISHED", listing: { listingId: `L-${state.listings}` } });
      return jsonReply(offer.listing);
    }
    throw new Error(`Unexpected eBay call ${method} ${url}`);
  };
  return { state, fetchImpl };
}

test("lounge_ebay_preview shows what eBay will show for an approved draft, read-only, and blocks Charizard 4/130", async () => {
  const readyDraft = makeDraft("d-1");
  const unapproved = makeDraft("d-wait", { status: "needs_ok" });
  const zard = makeDraft("d-zard", {}, { title: "Pokemon Base Set 2 Charizard 4/130 Holo" });

  const deps = {
    listProducts: async () => [],
    listOrders: async () => [],
    listLoungeItems: async () => [readyDraft, unapproved, zard],
    ebayReads: { rules: fakeRules, policies: fakePolicies("FLAT", "default") },
  };

  const out = await tools.runTool("lounge_ebay_preview", { id: "d-1" }, deps);
  assert.equal(out.action, undefined, "preview is read-only and must not return an action");
  assert.equal(out.result.preview.ready, true);
  assert.equal(out.result.preview.show.title, "Red Line Camaro");
  assert.equal(out.result.preview.show.price, "12.50");
  assert.equal(out.result.preview.show.policies.shipping, "Flat $5");
  assert.ok(typeof out.result.preview.check === "string" && out.result.preview.check.length > 10);

  const waitOut = await tools.runTool("lounge_ebay_preview", { id: "d-wait" }, deps);
  assert.match(waitOut.result.error, /Approve this draft first/);

  const missingOut = await tools.runTool("lounge_ebay_preview", { id: "missing" }, deps);
  assert.match(missingOut.result.error, /No such draft/);

  const zardOut = await tools.runTool("lounge_ebay_preview", { id: "d-zard" }, deps);
  assert.equal(zardOut.action, undefined);
  assert.equal(zardOut.result.preview.ready, false);
  assert.equal(zardOut.result.preview.check, null);
  assert.deepEqual(zardOut.result.preview.problems.map((p) => p.field), ["blocked"]);
});

test("ebay_shipping_policy reads and saves the local shipping policy choice without touching eBay", async (t) => {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-ebay-ship-"));
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.EBAY_SETTINGS_FILE = path.join(dir, "ebay-settings.json");

  const deps = {
    listProducts: async () => [],
    listOrders: async () => [],
    getSavedShippingPolicyId: () => savedShippingPolicyId("t1"),
    saveShippingPolicyId: (policyId) => saveShippingPolicyId("t1", policyId),
    readEbayPolicies: async () => {
      const saved = savedShippingPolicyId("t1");
      return fakePolicies(saved || "FLAT", saved ? "saved" : "default")();
    },
  };

  // Read before anything saved
  const before = await tools.runTool("ebay_shipping_policy", {}, deps);
  assert.equal(before.action, undefined);
  assert.equal(before.result.savedPolicyId, null);
  assert.equal(before.result.activePolicyId, "FLAT");
  assert.equal(before.result.options.length, 2);

  // Reject bad policy IDs identically to /api/intake/ebay-shipping
  const badPath = await tools.runTool("ebay_shipping_policy", { policyId: "../evil" }, deps);
  assert.match(badPath.result.error, /Pick a shipping policy first/);
  const blank = await tools.runTool("ebay_shipping_policy", { policyId: "" }, deps);
  assert.match(blank.result.error, /Pick a shipping policy first/);
  assert.equal(savedShippingPolicyId("t1"), null);

  // Save valid policy choice locally
  const saved = await tools.runTool("ebay_shipping_policy", { policyId: "FREE" }, deps);
  assert.equal(saved.result.ok, true);
  assert.equal(saved.result.savedPolicyId, "FREE");
  assert.equal(savedShippingPolicyId("t1"), "FREE");

  // Subsequent read reflects saved choice
  const after = await tools.runTool("ebay_shipping_policy", {}, deps);
  assert.equal(after.result.savedPolicyId, "FREE");
  assert.equal(after.result.activePolicyId, "FREE");
  assert.equal(after.result.saved, true);

  // Damaged settings file surfaces error honestly instead of silently falling back
  fs.writeFileSync(process.env.EBAY_SETTINGS_FILE, "{broken");
  const broken = await tools.runTool("ebay_shipping_policy", {}, deps);
  assert.match(broken.result.error, /saved shipping choice could not be read/);
});

test("propose_lounge_ebay_post only creates ONE Confirm card, never auto-posts, and blocks Base Set 2 Charizard 4/130", async () => {
  const ready = makeDraft("p-1");
  const missingBrand = makeDraft("p-missing", {}, { specifics: {} });
  const already = makeDraft("p-done", { ebayListing: { id: "L-9", url: "https://www.ebay.com/itm/L-9", listedAt: "2026-01-02T00:00:00.000Z" } });
  const zardByNum = makeDraft("p-zard1", {}, { title: "Charizard Holo 4/130" });
  const zardBySet = makeDraft("p-zard2", {}, { title: "Charizard Base Set 2 Holo" });

  const deps = {
    listProducts: async () => [],
    listOrders: async () => [],
    listLoungeItems: async () => [ready, missingBrand, already, zardByNum, zardBySet],
    ebayReads: { rules: fakeRules, policies: fakePolicies("FREE", "saved") },
  };

  // Ready draft produces ONE confirm card, never posts directly
  const proposed = await tools.runTool("propose_lounge_ebay_post", { id: "p-1" }, deps);
  assert.equal(proposed.result.ok, true);
  assert.equal(proposed.action.type, "lounge_ebay_post");
  assert.equal(proposed.action.intakeId, "p-1");
  assert.ok(proposed.action.check);
  assert.match(proposed.action.summary, /eBay only/i);
  assert.equal(ready.ebayListing, undefined, "propose tool must never mutate or post");

  // Missing required aspect refuses to create a Confirm card
  const blockedMissing = await tools.runTool("propose_lounge_ebay_post", { id: "p-missing" }, deps);
  assert.equal(blockedMissing.action, undefined);
  assert.match(blockedMissing.result.error, /Brand/);

  // Already listed draft refuses to create a duplicate Confirm card
  const dup = await tools.runTool("propose_lounge_ebay_post", { id: "p-done" }, deps);
  assert.equal(dup.action, undefined);
  assert.equal(dup.result.alreadyListed, true);

  // Base Set 2 Charizard 4/130 stays blocked by lib/listingGuards.js
  for (const id of ["p-zard1", "p-zard2"]) {
    const blocked = await tools.runTool("propose_lounge_ebay_post", { id }, deps);
    assert.equal(blocked.action, undefined, `${id} must never produce a Confirm card`);
    assert.match(blocked.result.error, /never-list|can't be posted/i);
  }
});

test("Confirm card posts ONE Lounge draft to eBay only, enforces check/commandMode/Charizard block, and never double-posts", async (t) => {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-confirm-ebay-"));
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, {
    INTAKE_FILE: path.join(dir, "items.json"),
    EBAY_SETTINGS_FILE: path.join(dir, "ebay-settings.json"),
    EBAY_ENVIRONMENT: "production",
    EBAY_CLIENT_ID: "id",
    EBAY_CLIENT_SECRET: "secret",
    SUPABASE_URL: "https://db.test",
    SUPABASE_SERVICE_ROLE_KEY: "service",
  });

  const writeItems = (list) => fs.writeFileSync(process.env.INTAKE_FILE, JSON.stringify(list));
  writeItems([
    makeDraft("c-1"),
    makeDraft("c-zard", {}, { title: "Base Set 2 Charizard 4/130 Holo" }),
  ]);

  const { state, fetchImpl } = fakeEbayFetch();
  t.mock.method(global, "fetch", fetchImpl);
  t.mock.method(console, "error", () => {});
  t.mock.method(auth, "requireSession", async () => ({ tenantId: "t1", userId: "u1" }));
  t.mock.method(trial, "gateTrialAction", async () => ({}));
  const recordMock = t.mock.method(trial, "recordTrialAction", async () => ({}));

  const writes = () => state.calls.filter((c) => c.host === "api.ebay.com" && c.method !== "GET" && !c.path.endsWith("/token"));

  // Step 1: Propose via Buddy tool — zero writes to eBay
  const store = loadTsModule("lib/intake/store.ts");
  const proposed = await tools.runTool("propose_lounge_ebay_post", { id: "c-1" }, {
    listProducts: async () => [],
    listOrders: async () => [],
    listLoungeItems: async () => store.listItems("t1"),
  });
  assert.equal(proposed.action.type, "lounge_ebay_post");
  assert.equal(writes().length, 0, "propose_lounge_ebay_post must never write to eBay");

  // Load confirm handler after mocks
  const confirmPath = require.resolve("../pages/api/buddy/confirm.ts");
  delete require.cache[confirmPath];
  const confirmHandler = require(confirmPath).default;
  const invokeConfirm = async (body) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(b) {
        this.body = b;
        return this;
      },
    };
    await confirmHandler({ method: "POST", body, headers: {} }, res);
    return res;
  };

  // Phone commandMode must block posting to selling sites
  const phoneBlocked = await invokeConfirm({ commandMode: true, action: proposed.action });
  assert.equal(phoneBlocked.statusCode, 403);
  assert.equal(writes().length, 0);

  // Direct Confirm attempt for Base Set 2 Charizard 4/130 must be blocked with 403 and zero writes
  const zardBlocked = await invokeConfirm({
    action: { type: "lounge_ebay_post", intakeId: "c-zard", check: "forged-check" },
  });
  assert.equal(zardBlocked.statusCode, 403);
  assert.equal(writes().length, 0);

  // Stale preview check after price edit refuses to post
  writeItems([
    makeDraft("c-1", { manualPrice: 99 }),
    makeDraft("c-zard", {}, { title: "Base Set 2 Charizard 4/130 Holo" }),
  ]);
  const stale = await invokeConfirm({ action: proposed.action });
  assert.equal(stale.statusCode, 409);
  assert.match(stale.body.error, /Something changed/);
  assert.equal(writes().length, 0);

  // Restore draft and confirm for real -> posts to eBay ONLY once
  writeItems([
    makeDraft("c-1"),
    makeDraft("c-zard", {}, { title: "Base Set 2 Charizard 4/130 Holo" }),
  ]);
  const confirmed = await invokeConfirm({ action: proposed.action });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.body.ok, true);
  assert.equal(confirmed.body.item.ebayListing.id, "L-1");
  assert.equal(state.listings, 1);
  assert.equal(recordMock.mock.callCount(), 1);
  assert.deepEqual(
    writes().map((c) => `${c.method} ${c.path.replace("/sell/inventory/v1", "")}`),
    ["PUT /inventory_item/IN-c-1", "POST /offer", "POST /offer/O-IN-c-1/publish"],
  );

  // Second confirm on already-listed draft does not list twice and makes zero eBay calls
  const ebayCallsBefore = state.calls.filter((c) => c.host === "api.ebay.com").length;
  const second = await invokeConfirm({ action: proposed.action });
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.item.ebayListing.id, "L-1");
  assert.equal(state.listings, 1);
  assert.equal(state.calls.filter((c) => c.host === "api.ebay.com").length, ebayCallsBefore);
  assert.equal(recordMock.mock.callCount(), 1);
});
