"use strict";
// "What eBay will show" on approved Lounge drafts. Fake eBay throughout; every fixture is made up.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("../scripts/helpers/load-ts");
const { dryRunEbayDraft } = loadTsModule("lib/intake/ebayDraft.ts");
const { resolvePolicies } = require("../lib/ebayPublishInputs");

const RULES = {
  aspects: [{ name: "Brand", required: true, multi: false, listOnly: false, values: ["Hot Wheels"] }],
  conditions: [{ id: "3000", name: "Used", needs: [] }],
};
const POLICIES = {
  fulfillment_policy_id: "SHIP", payment_policy_id: "PAY", return_policy_id: "RET", merchant_location_key: "HOME",
  names: { shipping: "Flat $5", payment: "Pay", returns: "30 days" }, needs_weight: false, shipping_choice: { why: "only", options: [{ id: "SHIP", name: "Flat $5", by_weight: false }] },
};
const item = (draft = {}, over = {}) => ({
  id: "abcd1234-0000", tenantId: "t1", photos: ["https://img.test/1.jpg"], stage: "review", status: "approved",
  draft: { title: "Red Line Camaro", description: "Red car.", condition: "used", category: "Diecast Cars", ebayCategoryId: "222", specifics: { Brand: "Hot Wheels" }, ...draft },
  price: { suggested: 12.5, basis: "real-data", note: "" }, sku: "IN-ABCD1234", log: [], error: null, createdAt: "", updatedAt: "", ...over,
});

/** A fake eBay client that only knows the two reads; anything else it is asked for throws. */
function fakeEbay({ rules = RULES, policies = POLICIES } = {}) {
  const calls = [];
  const known = {
    rules: async (id) => { calls.push(`rules ${id}`); return rules; },
    policies: async (tenant) => { calls.push(`policies ${tenant}`); return policies; },
  };
  const client = new Proxy(known, { get: (t, k) => { if (k in t) return t[k]; throw new Error(`eBay was asked for ${String(k)}`); } });
  return { client, calls };
}
const noNetwork = (t) => t.mock.method(global, "fetch", async (url) => { throw new Error(`unexpected call ${url}`); });
const preview = (it, ebay) => dryRunEbayDraft(it, fakeEbay(ebay).client);

test("the preview shows everything a buyer sees and only reads from eBay", async (t) => {
  noNetwork(t);
  const { client, calls } = fakeEbay();
  const out = await dryRunEbayDraft(item(), client);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.show, {
    title: "Red Line Camaro", description: "Red car.", price: "12.50", quantity: 1, photos: ["https://img.test/1.jpg"],
    categoryId: "222", categoryName: "Diecast Cars", condition: "Used", details: [{ name: "Brand", value: "Hot Wheels" }],
    policies: { shipping: "Flat $5", payment: "Pay", returns: "30 days" },
    shippingNotes: ["It is the only shipping policy on your eBay account."],
    shipping: { options: [{ id: "SHIP", name: "Flat $5", by_weight: false }], id: "SHIP", saved: false },
  });
  assert.deepEqual(calls.sort(), ["policies t1", "rules 222"]);
});

test("a shipping policy that charges by weight says so, with its name, and no weight is made up", async (t) => {
  noNetwork(t);
  const out = await preview(item(), { policies: { ...POLICIES, names: { ...POLICIES.names, shipping: "By weight" }, needs_weight: true } });
  assert.equal(out.show.policies.shipping, "By weight");
  assert.match(out.show.shippingNotes.join(" "), /charges by weight\. This draft has no weight/);
  assert.deepEqual(out.problems.map((p) => p.field), ["shipping"]);
  assert.doesNotMatch(JSON.stringify(out), /pound|ounce|\boz\b|\blbs?\b/i);
});

test("missing category, required detail and photo, banned words and the blocked card are all listed", async (t) => {
  noNetwork(t);
  const fields = async (it) => (await preview(it)).problems.map((p) => p.field);
  assert.deepEqual(await fields(item({ ebayCategoryId: null })), ["category"]);
  assert.deepEqual(await fields(item({ specifics: {} })), ["details"]);
  assert.deepEqual(await fields(item({}, { photos: [] })), ["photos"]);
  assert.deepEqual(await fields(item({ title: "Charizard 4/130" })), ["blocked"]);
  const words = await preview(item({ title: "Replica Camaro", description: "A knock-off." }));
  assert.deepEqual(words.problems, [{ field: "words", text: 'Take out "replica", "knock off". eBay removes listings that use these words.' }]);
  assert.deepEqual(await fields(item({ description: "Replicated paint, copyright 1998." })), []); // whole words only
});

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const ship = (id, name, isDefault, costType = "FLAT_RATE") => ({
  fulfillmentPolicyId: id, name, shippingOptions: [{ costType }],
  categoryTypes: [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES", ...(isDefault === undefined ? {} : { default: isDefault }) }],
});
const ACCOUNT = [
  [/payment_policy/, { paymentPolicies: [{ paymentPolicyId: "PAY", name: "Pay" }] }],
  [/return_policy/, { returnPolicies: [{ returnPolicyId: "RET", name: "30 days" }] }],
  [/inventory\/v1\/location$/, { locations: [{ merchantLocationKey: "HOME" }] }],
];
function mockFetch(t, replies) {
  const calls = [];
  t.mock.method(global, "fetch", async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET" });
    const hit = replies.find(([re]) => re.test(String(url)));
    if (!hit) throw new Error(`unexpected call ${url}`);
    return reply(hit[1]);
  });
  return calls;
}

test("the default shipping policy is used, and the choice is never silent", async (t) => {
  const choose = async (list, options = { useDefaultShipping: true }) => {
    mockFetch(t, [[/fulfillment_policy/, { fulfillmentPolicies: list }], ...ACCOUNT]);
    const policies = await resolvePolicies("SELLER", options);
    global.fetch.mock.restore();
    return policies;
  };
  const marked = await choose([ship("A", "First", false), ship("B", "Mine", true, "CALCULATED")]);
  assert.equal(marked.fulfillment_policy_id, "B");
  assert.equal(marked.needs_weight, true); // read from the policy that is really used
  assert.deepEqual((await preview(item(), { policies: marked })).show.shippingNotes.slice(0, 2), ["It is the one eBay marks as your default.", "Not used: First."]);

  const unmarked = await choose([ship("A", "First"), ship("B", "Second")]);
  assert.equal(unmarked.fulfillment_policy_id, "A");
  assert.deepEqual((await preview(item(), { policies: unmarked })).show.shippingNotes, ["eBay did not mark a default, so this is the first one it returned.", "Not used: Second."]);

  // His saved choice beats the one eBay marks, and a choice eBay no longer has is never swapped for another.
  const list = [ship("A", "First", false), ship("B", "Marked", true), ship("C", "Picked")];
  const saved = await choose(list, { useDefaultShipping: true, savedShippingId: "C" });
  assert.equal(saved.fulfillment_policy_id, "C");
  const shown = (await preview(item(), { policies: saved })).show;
  assert.equal(shown.policies.shipping, "Picked");
  assert.deepEqual(shown.shippingNotes, ["You picked it for all drafts.", "Not used: First, Marked."]);
  const gone = await preview(item(), { policies: await choose(list, { useDefaultShipping: true, savedShippingId: "OLD" }) });
  assert.match(gone.problems[0].text, /no longer on your eBay account/);
  assert.equal(gone.payload, null);
  assert.equal(gone.send, null);
  assert.equal(gone.show.shipping.options.length, 3); // still there to pick from

  // The posting paths that already exist keep the policy they have always used.
  assert.equal((await choose([ship("A", "First", false), ship("B", "Mine", true)], {})).fulfillment_policy_id, "A");
  await assert.rejects(choose([]), /missing: fulfillment_policy_id/);
});

test("the route: approved drafts of this account only, and nothing is sent to eBay but reads", async (t) => {
  const env = { ...process.env };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ebay-preview-")), "items.json");
  t.after(() => { process.env = env; fs.rmSync(path.dirname(file), { recursive: true, force: true }); });
  Object.assign(process.env, { INTAKE_FILE: file, EBAY_SETTINGS_FILE: path.join(path.dirname(file), "settings.json"), EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "secret", EBAY_ENVIRONMENT: "production", SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "service" });
  const saved = JSON.stringify([item({}, { id: "yes" }), item({}, { id: "not-yet", status: "needs_ok" }), item({}, { id: "theirs", tenantId: "t2" })]);
  fs.writeFileSync(file, saved);

  const auth = require("../lib/requireSession");
  let session = { tenantId: "t1" };
  t.mock.method(auth, "requireSession", async (req, res) => session || (res.status(401).json({ ok: false }), null));
  const { default: handler } = loadTsModule("pages/api/intake/ebay-preview.ts");
  const call = async (id, method = "GET") => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await handler({ method, query: { id }, headers: {} }, res);
    return res;
  };
  const calls = mockFetch(t, [
    [/get_decrypted_marketplace_token/, "REFRESH"],
    [/^https:\/\/db\.test\//, []],
    [/oauth2\/token$/, { access_token: "TOKEN" }],
    [/get_default_category_tree_id/, { categoryTreeId: "0" }],
    [/get_item_aspects_for_category/, { aspects: [{ localizedAspectName: "Brand", aspectConstraint: { aspectRequired: true } }] }],
    [/get_item_condition_policies/, { itemConditionPolicies: [{ categoryId: "222", itemConditions: [{ conditionId: "3000", conditionDescription: "Used" }] }] }],
    [/fulfillment_policy/, { fulfillmentPolicies: [ship("A", "Flat $5")] }],
    ...ACCOUNT,
  ]);

  assert.equal((await call("yes", "POST")).code, 405);
  assert.equal((await call("not-yet")).code, 409);
  assert.equal((await call("theirs")).code, 404);
  session = null;
  assert.equal((await call("yes")).code, 401);
  assert.equal(calls.length, 0);

  session = { tenantId: "t1" };
  const res = await call("yes");
  assert.equal(res.code, 200);
  assert.equal(res.body.preview.ready, true);
  assert.equal(res.body.preview.show.policies.shipping, "Flat $5");
  assert.equal(res.body.preview.payload, undefined);
  const outside = calls.filter((c) => !c.url.startsWith("https://db.test/"));
  assert.ok(outside.every((c) => c.url.startsWith("https://api.ebay.com/")), "no other site is contacted");
  assert.ok(outside.every((c) => c.method === "GET" || c.url.endsWith("/oauth2/token")), "only sign-in is not a read");
  assert.equal(fs.readFileSync(file, "utf8"), saved); // the draft itself is untouched
});

test("one preview button on approved drafts, and no path from here to another site or stock sync", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const page = read("components/BatchIntake.js");
  assert.equal(page.split("See what eBay will show").length, 2);
  assert.match(page, /item\.status === "approved" && !item\.ebayListing && <button[^\n]*See what eBay will show/);
  const preview = read("components/EbayDraftPreview.js");
  assert.equal(preview.split(">Post to eBay</button>").length, 3); // one solo control and one variation control
  assert.match(preview, /function VariationPostButton/);
  assert.match(preview, /function PostToEbay/);
  for (const f of ["lib/intake/ebayDraft.ts", "lib/intake/ebayPost.ts", "pages/api/intake/ebay-preview.ts", "pages/api/intake/ebay-post.ts", "pages/api/intake/ebay-shipping.ts"]) {
    assert.doesNotMatch(read(f), /(require\(|from )"[^"]*(inventorySync|multiPlatformPoster|socialMediaPosters|loungeActivity|crossList)/i);
  }
});
