"use strict";
// "Post to eBay" on approved Lounge drafts. eBay here is a small fake in memory; nothing real is called.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("../scripts/helpers/load-ts");
process.env.SUPABASE_URL = "https://db.test"; // the stock module reads these when it loads
process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
const { planCounts, autoSteps } = require("../lib/inventoryCountPlan");
const { planNewListings } = require("../lib/ebayNewListings");
const { stockStage } = require("../lib/stockList");
const auth = require("../lib/requireSession");
const trial = require("../lib/trial/trialGate");

const draft = (id, over = {}, fields = {}) => ({
  id, tenantId: "t1", photos: ["https://img.test/1.jpg"], stage: "review", status: "approved",
  draft: { title: "Red Line Camaro", description: "Red car.", condition: "used", category: "Diecast Cars", ebayCategoryId: "333", specifics: { Brand: "Hot Wheels" }, ...fields },
  price: { suggested: 12.5, basis: "real-data", note: "" }, sku: `IN-${id}`, log: [], error: null, createdAt: "", updatedAt: "", ...over,
});
const reply = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });

const stockRow = (id, over = {}) => ({ tenant_id: "t1", sku: `IN-${id}`, title: "Red Line Camaro", price: 12.5, quantity: 1, status: "draft", published: false, ebay_listing_id: null, last_ebay_quantity: null, updated_at: "v1", ...over });

/** The products table, as far as the stock module uses it. */
function fakeProducts(state, url, method, body) {
  if (state.dbDown) return reply({ message: "down" }, 500);
  const is = (k) => url.searchParams.get(k)?.replace(/^eq\./, "");
  if (method === "POST") { state.rows.push({ ...body, updated_at: "v1" }); return reply([body], 201); }
  const found = state.rows.filter((r) => ["tenant_id", "sku", "updated_at"].every((k) => !is(k) || r[k] === is(k)));
  if (method === "PATCH") found.forEach((r) => Object.assign(r, body));
  return reply(found);
}

/** The parts of eBay the connector uses, remembering offers by SKU like the real one. */
function fakeEbay() {
  const state = { items: {}, offers: {}, calls: [], publishFails: [], rows: [stockRow("a"), stockRow("b")], shipping: [{ fulfillmentPolicyId: "FLAT", name: "Flat $5" }, { fulfillmentPolicyId: "FREE", name: "Free" }], listings: 0 };
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    const body = typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : null;
    state.calls.push({ host: url.host, method, path: url.pathname, body });
    if (url.host === "db.test" && url.pathname.endsWith("/rest/v1/products")) return fakeProducts(state, url, method, body);
    if (url.host === "db.test") return reply(url.pathname.includes("get_decrypted") ? "REFRESH" : []);
    assert.equal(url.host, "api.ebay.com", `no other site may be called: ${url}`);
    const p = url.pathname;
    if (p.endsWith("/oauth2/token")) return reply({ access_token: "TOKEN" });
    if (p.endsWith("/get_default_category_tree_id")) return reply({ categoryTreeId: "0" });
    if (p.endsWith("/get_item_aspects_for_category")) return reply({ aspects: [{ localizedAspectName: "Brand", aspectConstraint: { aspectRequired: true } }] });
    if (p.endsWith("/get_item_condition_policies")) return reply({ itemConditionPolicies: [{ categoryId: "333", itemConditions: [{ conditionId: "3000", conditionDescription: "Used" }] }] });
    if (p.endsWith("/fulfillment_policy")) return reply({ fulfillmentPolicies: state.shipping });
    if (p.endsWith("/payment_policy")) return reply({ paymentPolicies: [{ paymentPolicyId: "PAY", name: "Pay" }] });
    if (p.endsWith("/return_policy")) return reply({ returnPolicies: [{ returnPolicyId: "RET", name: "30 days" }] });
    if (p.endsWith("/inventory/v1/location")) return reply({ locations: [{ merchantLocationKey: "HOME" }] });
    const itemSku = p.match(/\/inventory_item\/(.+)$/)?.[1];
    if (itemSku && method === "PUT") { state.items[itemSku] = body; return reply(null, 204); }
    if (p.endsWith("/offer") && method === "GET") {
      const offer = state.offers[url.searchParams.get("sku")];
      return offer ? reply({ offers: [offer] }) : reply({ errors: [{ errorId: 25713, message: "This Offer is not available." }] }, 404);
    }
    if (p.endsWith("/offer") && method === "POST") {
      state.offers[body.sku] = { ...body, offerId: `O-${body.sku}`, status: "UNPUBLISHED" };
      return reply({ offerId: `O-${body.sku}` }, 201);
    }
    const [, offerId, publish] = p.match(/\/offer\/([^/]+)(\/publish)?$/) || [];
    const offer = Object.values(state.offers).find((o) => o.offerId === offerId);
    if (offer && method === "PUT") { Object.assign(offer, body); return reply(null, 204); }
    if (offer && publish) {
      const fail = state.publishFails.shift();
      if (fail === "refused") return reply({ errors: [{ errorId: 25002, message: "Add a better photo." }] }, 400);
      state.listings += 1;
      Object.assign(offer, { status: "PUBLISHED", listing: { listingId: `L-${state.listings}` } });
      if (fail === "lost") return reply(null, 500); // eBay listed it, but the answer never arrived
      return reply(offer.listing);
    }
    throw new Error(`unexpected eBay call ${method} ${url}`);
  };
  return { state, fetch };
}

/** Fresh files, a signed-in account, a fake eBay, and the real routes. */
function setup(t, items) {
  const env = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ebay-post-"));
  t.after(() => { process.env = env; fs.rmSync(dir, { recursive: true, force: true }); });
  Object.assign(process.env, {
    INTAKE_FILE: path.join(dir, "items.json"), EBAY_SETTINGS_FILE: path.join(dir, "settings.json"), EBAY_ENVIRONMENT: "production",
    EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "secret", SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "service",
  });
  const write = (list) => fs.writeFileSync(process.env.INTAKE_FILE, JSON.stringify(list));
  write(items);
  const { state, fetch } = fakeEbay();
  t.mock.method(global, "fetch", fetch);
  t.mock.method(console, "error", () => {});
  const who = { tenantId: "t1" };
  const mocks = {
    session: t.mock.method(auth, "requireSession", async () => ({ ...who })),
    gate: t.mock.method(trial, "gateTrialAction", async () => ({})),
    record: t.mock.method(trial, "recordTrialAction", async () => ({})),
  };
  // Loaded after the mocks: the routes take these functions when they load.
  const route = (name) => {
    const file = require.resolve(`../pages/api/intake/${name}.ts`);
    delete require.cache[file];
    const handler = require(file).default;
    return async (method, data) => {
      const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
      await handler({ method, query: data, body: data, headers: {} }, res);
      return res;
    };
  };
  loadTsModule("lib/intake/store.ts");
  const [show, send, ship] = ["ebay-preview", "ebay-post", "ebay-shipping"].map(route);
  return {
    state, mocks, who, write,
    read: (id) => JSON.parse(fs.readFileSync(process.env.INTAKE_FILE, "utf8")).find((i) => i.id === id),
    look: async (id) => (await show("GET", { id })).body.preview,
    post: (id, check) => send("POST", { id, check }),
    pickShipping: (policyId) => ship("POST", { policyId }),
    send,
    writes: () => state.calls.filter((c) => c.host === "api.ebay.com" && c.method !== "GET" && !c.path.endsWith("/token")),
  };
}

test("what was shown is what goes live, once, and the draft keeps the listing", async (t) => {
  const s = setup(t, [draft("a")]);
  const shown = await s.look("a");
  assert.equal(shown.ready, true);
  assert.equal(s.writes().length, 0);

  const first = await s.post("a", shown.check);
  assert.equal(first.code, 200);
  assert.deepEqual(s.writes().map((c) => `${c.method} ${c.path.replace("/sell/inventory/v1", "")}`), ["PUT /inventory_item/IN-a", "POST /offer", "POST /offer/O-IN-a/publish"]);
  const { buildEbayDryRun } = loadTsModule("lib/intake/ebayDraft.ts");
  const again = await buildEbayDryRun(draft("a"), {
    rules: { aspects: [], conditions: [{ id: "3000", name: "Used", needs: [] }] },
    policies: { fulfillment_policy_id: "FLAT", payment_policy_id: "PAY", return_policy_id: "RET", merchant_location_key: "HOME" },
  });
  assert.deepEqual({ inventory_item: s.writes()[0].body, offer: s.writes()[1].body }, again.payload);

  const { id, url } = s.read("a").ebayListing;
  assert.deepEqual({ id, url }, { id: "L-1", url: "https://www.ebay.com/itm/L-1" });
  assert.equal(first.body.item.ebayListing.id, "L-1");

  const calls = s.state.calls.length;
  const second = await s.post("a", shown.check);
  assert.equal(second.body.item.ebayListing.id, "L-1");
  assert.equal(s.state.calls.length, calls); // eBay is not even asked
  assert.equal(s.state.listings, 1);
  assert.equal(s.mocks.record.mock.callCount(), 1);
});

test("two taps at once, and a listing whose answer was lost, still make one listing", async (t) => {
  const s = setup(t, [draft("a"), draft("b")]);
  const a = await s.look("a");
  const both = await Promise.all([s.post("a", a.check), s.post("a", a.check)]);
  assert.deepEqual(both.map((r) => r.body.item.ebayListing.id), ["L-1", "L-1"]);
  assert.equal(s.mocks.record.mock.callCount(), 1);

  s.write([draft("a"), draft("b")]); // the saved listing id was lost: eBay is asked by SKU
  assert.equal((await s.post("a", a.check)).body.item.ebayListing.id, "L-1");

  s.state.publishFails.push("lost");
  const b = await s.post("b", (await s.look("b")).check);
  assert.equal(b.body.item.ebayListing.id, "L-2");
  assert.equal(s.state.listings, 2);
});

test("after eBay refuses, a fixed draft goes live with its new price, not the old offer's", async (t) => {
  const s = setup(t, [draft("a")]);
  s.state.publishFails.push("refused");
  const refused = await s.post("a", (await s.look("a")).check);
  assert.equal(refused.code, 502);
  assert.equal(refused.body.error, "eBay did not take it: Add a better photo.");
  assert.equal(s.read("a").ebayListing, undefined);

  s.write([draft("a", { manualPrice: 20 })]);
  assert.equal((await s.post("a", (await s.look("a")).check)).code, 200);
  assert.equal(s.state.offers["IN-a"].pricingSummary.price.value, "20.00");
  const update = s.writes().find((c) => c.method === "PUT" && c.path.includes("/offer/"));
  assert.equal(update.body.sku, undefined); // eBay takes these only when an offer is created
  assert.equal(s.writes().filter((c) => c.method === "POST" && c.path.endsWith("/offer")).length, 1);
});

test("any change since the preview, or any problem, stops the post before eBay is written to", async (t) => {
  const s = setup(t, [draft("a")]);
  const { check } = await s.look("a");
  s.write([draft("a", { manualPrice: 99 })]);
  const changed = await s.post("a", check);
  assert.equal(changed.code, 409);
  assert.match(changed.body.error, /Something changed/);
  assert.equal(changed.body.preview.show.price, "99.00");

  s.write([draft("a")]);
  s.state.shipping = [{ fulfillmentPolicyId: "NEW", name: "Other" }];
  assert.match((await s.post("a", check)).body.error, /Something changed/);

  s.write([draft("a"), draft("no-brand", {}, { specifics: {} }), draft("zard", {}, { title: "Charizard Holo 4/130" }), draft("wait", { status: "needs_ok" }), draft("theirs", { tenantId: "t2" })]);
  const missing = await s.post("no-brand", check);
  assert.match(missing.body.preview.problems[0].text, /eBay needs "Brand"/);
  assert.deepEqual((await s.post("zard", check)).body.preview.problems.map((p) => p.field), ["blocked"]);
  assert.equal((await s.post("wait", check)).code, 409);
  assert.equal((await s.post("theirs", check)).code, 404);
  assert.equal((await s.post("a", "")).code, 409); // never without a preview
  assert.equal((await s.send("GET", { id: "a" })).code, 405);
  s.mocks.session.mock.mockImplementation(async () => null);
  await s.post("a", check);
  assert.equal(s.writes().length, 0);
});

test("the saved shipping choice is used by the preview and the post, for that account only", async (t) => {
  const s = setup(t, [draft("a"), draft("theirs", { tenantId: "t2" })]);
  const before = await s.look("a");
  assert.equal(before.show.policies.shipping, "Flat $5");
  assert.equal((await s.pickShipping("../x")).code, 400);
  assert.equal((await s.pickShipping("FREE")).code, 200);

  const after = await s.look("a");
  assert.equal(after.show.policies.shipping, "Free");
  assert.equal(after.show.shippingNotes[0], "You picked it for all drafts.");
  assert.equal((await s.post("a", before.check)).code, 409); // the old preview named another policy
  assert.equal((await s.post("a", after.check)).code, 200);
  assert.equal(s.state.offers["IN-a"].listingPolicies.fulfillmentPolicyId, "FREE");

  s.who.tenantId = "t2";
  assert.equal((await s.look("theirs")).show.policies.shipping, "Flat $5");

  s.who.tenantId = "t1";
  s.write([draft("a")]);
  fs.writeFileSync(process.env.EBAY_SETTINGS_FILE, "{broken");
  const broken = await s.look("a");
  assert.equal(broken.ready, false); // never quietly back to the default
  assert.match(broken.problems[0].text, /saved shipping choice could not be read/);
});

/** What the scheduled stock sync would do with these rows and this eBay count. */
const syncWith = (rows, live) => autoSteps(planCounts({ products: rows, ebay: new Map(live), shopify: new Map() }));

test("a posted draft is in the stock list, and its eBay sale lowers the count", async (t) => {
  const s = setup(t, [draft("a")]);
  const out = await s.post("a", (await s.look("a")).check);
  assert.equal(out.body.item.ebayListing.inStock, true);
  assert.equal(s.read("a").ebayListing.inStock, true);

  const [row] = s.state.rows;
  assert.deepEqual([row.ebay_listing_id, row.quantity, row.last_ebay_quantity, stockStage(row)], ["L-1", 1, 1, "listed"]);
  assert.equal(row.published, false); // not put on the store either
  assert.equal(s.state.rows.filter((r) => r.sku === "IN-a").length, 1);
  assert.deepEqual([...new Set(s.state.calls.map((c) => c.host))].sort(), ["api.ebay.com", "db.test"]);

  assert.deepEqual(syncWith([row], [["L-1", 1]]).apply, []);
  const sold = syncWith([row], [["L-1", 0], ["other", 1]]);
  assert.deepEqual([sold.apply[0].from, sold.apply[0].to, sold.held.length], [1, 0, 0]);
  const live = { ebayListingId: "L-1", sku: "IN-a", title: row.title, quantity: 1 };
  assert.deepEqual(planNewListings({ listings: [live], products: s.state.rows }), { add: [], held: [] });
});

test("if the stock list can't be saved the listing stays live, and trying again only links it", async (t) => {
  const s = setup(t, [draft("a")]);
  const { check } = await s.look("a");
  s.state.dbDown = true;
  const first = await s.post("a", check);
  assert.equal(first.code, 200);
  assert.deepEqual([first.body.item.ebayListing.id, first.body.item.ebayListing.inStock], ["L-1", false]);
  assert.ok(first.body.item.ebayListing.stockError);

  s.state.dbDown = false;
  const ebayCalls = () => s.state.calls.filter((c) => c.host === "api.ebay.com").length;
  const before = ebayCalls();
  const again = await s.post("a");
  assert.deepEqual([again.body.item.ebayListing.inStock, again.body.item.ebayListing.stockError], [true, null]);
  assert.equal(ebayCalls(), before);
  assert.equal(s.state.listings, 1);
  assert.equal(s.mocks.record.mock.callCount(), 1);
});

test("drafts listed before this step can be linked, whatever state their stock row is in", async (t) => {
  const listed = (id, over) => draft(id, { ebayListing: { id: `L-${id}`, url: "u", listedAt: "" }, ...over });
  const s = setup(t, ["old", "gone", "many", "sold", "synced", "taken"].map((id) => listed(id)));
  s.state.rows = [
    stockRow("old"), stockRow("many", { quantity: 3 }), stockRow("sold", { quantity: 0 }),
    stockRow("synced", { status: "out_of_stock", quantity: 0, ebay_listing_id: "L-synced", last_ebay_quantity: 0 }),
    stockRow("taken", { status: "active", ebay_listing_id: "OTHER" }), stockRow("gone", { tenant_id: "t2" }),
  ];
  const link = async (id) => {
    const { ebayListing, log } = (await s.post(id)).body.item;
    const r = s.state.rows.find((x) => x.sku === `IN-${id}` && x.tenant_id === "t1");
    return { ok: ebayListing.inStock, said: log.at(-1).text, row: [r.status, r.quantity, r.ebay_listing_id, r.last_ebay_quantity] };
  };
  assert.deepEqual((await link("old")).row, ["active", 1, "L-old", 1]);
  assert.deepEqual((await link("gone")).row, ["active", 1, "L-gone", 1]); // no row of ours: one is added
  assert.equal(s.state.rows.find((r) => r.tenant_id === "t2").ebay_listing_id, null);
  const many = await link("many");
  assert.deepEqual(many.row, ["active", 1, "L-many", 1]);
  assert.match(many.said, /was 3/);
  const sold = await link("sold");
  assert.deepEqual(sold.row, ["out_of_stock", 0, "L-sold", 1]); // a count that dropped is never put back
  assert.match(sold.said, /Check that listing/);
  assert.deepEqual((await link("synced")).row, ["out_of_stock", 0, "L-synced", 0]);
  const taken = await link("taken");
  assert.equal(taken.ok, false);
  assert.match(taken.said, /another eBay listing \(OTHER\)/);
  assert.deepEqual(taken.row, ["active", 1, "OTHER", null]);
  assert.equal(s.state.calls.filter((c) => c.host !== "db.test").length, 0);
});

test("sending a listed draft back through the Lounge leaves its stock row alone", async (t) => {
  const s = setup(t, [draft("a", { stage: "draft", status: "queued", ebayListing: { id: "L-1", url: "u", listedAt: "", inStock: true } })]);
  const { advanceItem } = loadTsModule("lib/intake/pipeline.ts");
  t.mock.method(require("../lib/buddy/loungeActivity"), "postLoungeActivity", async () => {});
  const saveDraft = t.mock.fn(async () => "IN-a");
  const out = await advanceItem("t1", "a", { saveDraft });
  assert.equal(saveDraft.mock.callCount(), 0);
  assert.deepEqual([out.sku, out.stage], ["IN-a", "review"]);
  assert.equal(s.read("a").ebayListing.id, "L-1");
});

test("the settings file stays out of git", () => {
  const ignored = require("node:child_process").spawnSync("git", ["check-ignore", "data/ebay-settings.json"], { cwd: path.join(__dirname, "..") });
  assert.equal(ignored.status, 0);
});
