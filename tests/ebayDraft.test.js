"use strict";
// Lounge draft -> eBay dry run (lib/intake/ebayDraft.ts). Every fixture is made up and lives here.
const test = require("node:test");
const assert = require("node:assert");
const { loadTsModule } = require("../scripts/helpers/load-ts");
const { buildEbayDryRun, dryRunEbayDraft } = loadTsModule("lib/intake/ebayDraft.ts");
const { categoryRules, resolvePolicies } = require("../lib/ebayPublishInputs");
const { tradingConditionId } = require("../lib/channels/ebayGroupListing");

const POLICIES = { fulfillment_policy_id: "SHIP", payment_policy_id: "PAY", return_policy_id: "RET", merchant_location_key: "HOME", names: { shipping: "Flat", payment: "Pay", returns: "30 days" }, needs_weight: false };
const CAR_RULES = {
  aspects: [
    { name: "Brand", required: true, multi: false, listOnly: false, values: ["Hot Wheels", "Matchbox"] },
    { name: "Scale", required: false, multi: false, listOnly: true, values: ["1:64", "1:43"] },
    { name: "Features", required: false, multi: true, listOnly: false, values: ["Limited Edition", "Opening Doors"] },
  ],
  conditions: [{ id: "1000", name: "New", needs: [] }, { id: "3000", name: "Used", needs: [] }, { id: "7000", name: "For parts or not working", needs: [] }],
};
const CARD_CONDITION = { id: "40001", name: "Card Condition", values: [{ id: "400010", name: "Near mint or better" }, { id: "400015", name: "Lightly played (Excellent)" }, { id: "400016", name: "Moderately played (Very good)" }] };
const CARD_RULES = {
  aspects: [{ name: "Game", required: true, multi: false, listOnly: false, values: ["Pokémon TCG"] }, { name: "Set", required: false, multi: false, listOnly: false, values: [] }, { name: "Card Number", required: false, multi: false, listOnly: false, values: [] }],
  conditions: [
    { id: "2750", name: "Graded", needs: [
      { id: "27501", name: "Professional Grader", values: [{ id: "275010", name: "Professional Sports Authenticator (PSA)" }, { id: "275013", name: "Beckett Grading Services (BGS)" }] },
      { id: "27502", name: "Grade", values: [{ id: "275020", name: "10" }, { id: "275022", name: "9" }] },
    ] },
    { id: "4000", name: "Ungraded", needs: [CARD_CONDITION] },
  ],
};

function item(draft = {}, over = {}) {
  return {
    id: "abcd1234-0000", tenantId: "t1", photos: ["https://img.test/1.jpg", "https://img.test/2.jpg"], stage: "review", status: "approved",
    draft: { title: "Hot Wheels Red Line Camaro", description: "Red car, light wear on the roof.", condition: "used", category: "Diecast Cars", ebayCategoryId: "222", specifics: { Brand: "Hot Wheels", Scale: "1:64" }, ...draft },
    price: { suggested: 12.5, basis: "real-data", note: "" }, sku: "IN-ABCD1234", log: [], error: null, createdAt: "", updatedAt: "", ...over,
  };
}
const run = (it, facts = {}) => buildEbayDryRun(it, { rules: CAR_RULES, policies: POLICIES, ...facts });
const fields = (out) => out.problems.map((p) => p.field);
const card = (draft) => item({ title: "Kyogre Holo 036/159", category: "CCG Individual Cards", ebayCategoryId: "183454", specifics: { Game: "Pokémon TCG" }, ...draft });

test("an approved draft becomes the exact eBay item and offer, without any network call", async (t) => {
  t.mock.method(global, "fetch", async (url) => { throw new Error(`unexpected call ${url}`); });
  const out = await run(item());
  assert.deepEqual(out.problems, []);
  assert.equal(out.ok, true);
  assert.deepEqual(out.payload, {
    inventory_item: {
      condition: "USED_EXCELLENT", // eBay's API word for condition 3000, plain "Used"
      product: { title: "Hot Wheels Red Line Camaro", description: "Red car, light wear on the roof.", aspects: { Brand: ["Hot Wheels"], Scale: ["1:64"] }, imageUrls: ["https://img.test/1.jpg", "https://img.test/2.jpg"] },
      availability: { shipToLocationAvailability: { quantity: 1 } },
    },
    offer: {
      sku: "IN-ABCD1234", marketplaceId: "EBAY_US", format: "FIXED_PRICE", availableQuantity: 1, categoryId: "222", listingDescription: "Red car, light wear on the roof.",
      listingPolicies: { fulfillmentPolicyId: "SHIP", paymentPolicyId: "PAY", returnPolicyId: "RET" },
      pricingSummary: { price: { value: "12.50", currency: "USD" } }, merchantLocationKey: "HOME",
    },
  });
  assert.equal(out.show.condition, "Used");
  assert.deepEqual(out.show.details, [{ name: "Brand", value: "Hot Wheels" }, { name: "Scale", value: "1:64" }]);
  assert.equal(global.fetch.mock.callCount(), 0);
});

test("Joshua's own price wins over the suggested one", async () => {
  assert.equal((await run(item({}, { manualPrice: 20 }))).payload.offer.pricingSummary.price.value, "20.00");
});

test("every gap is listed at once in plain words, and nothing half-built comes back", async () => {
  const out = await run(item({ title: "", description: "", ebayCategoryId: null, condition: null }, { photos: ["http://img.test/1.jpg"], price: { suggested: null, basis: "none", note: "" }, status: "needs_ok" }), { rules: null });
  assert.deepEqual(fields(out), ["approval", "photos", "title", "description", "price", "category", "condition"]);
  assert.equal(out.payload, null);
  assert.equal(out.ok, false);
  for (const p of out.problems) assert.doesNotMatch(p.text, /_|undefined|null|HTTP/);
});

test("a detail eBay requires is named when it is missing or not one eBay takes", async () => {
  const missing = await run(item({ specifics: { Scale: "1:64" } }));
  assert.deepEqual(missing.problems, [{ field: "details", detail: "Brand", text: 'eBay needs "Brand" in this category. For example: Hot Wheels, Matchbox.' }]);
  assert.equal(missing.payload, null);
  const strict = { ...CAR_RULES, aspects: [{ name: "Scale", required: true, multi: false, listOnly: true, values: ["1:64", "1:43"] }] };
  const bad = await run(item({ specifics: { Scale: "tiny" } }), { rules: strict });
  assert.match(bad.problems[0].text, /does not take "tiny"\. Pick one: 1:64, 1:43/);
});

test("details use eBay's spelling, split real lists, fill Brand from the draft and drop what eBay refuses", async () => {
  const out = await run(item({ brand: "Matchbox", specifics: { scale: "1:18", features: "limited edition, Opening Doors", Material: "Metal, Plastic", Story: "x".repeat(51) } }));
  assert.deepEqual(out.payload.inventory_item.product.aspects, { Features: ["Limited Edition", "Opening Doors"], Material: ["Metal, Plastic"], Brand: ["Matchbox"] });
  assert.equal(out.notes.length, 2);
  assert.match(out.notes[0], /Left out "Scale"/);
});

test("the draft's condition word becomes one the category takes, never a better one", async () => {
  const conditionOf = async (condition, conditions = CAR_RULES.conditions) => {
    const out = await run(item({ condition }), { rules: { ...CAR_RULES, conditions } });
    return out.payload ? out.payload.inventory_item.condition : out.problems[0].text;
  };
  assert.equal(await conditionOf("new"), "NEW");
  assert.equal(await conditionOf("used"), "USED_EXCELLENT");
  assert.equal(await conditionOf("for-parts"), "FOR_PARTS_OR_NOT_WORKING");
  assert.equal(await conditionOf("like-new"), "USED_EXCELLENT"); // no "like new" here: steps down, not up
  assert.equal(await conditionOf("like-new", [{ id: "2750", name: "Like New", needs: [] }]), "LIKE_NEW");
  assert.equal(await conditionOf("new without tags", [...CAR_RULES.conditions, { id: "1500", name: "New other", needs: [] }]), "NEW_OTHER");
  assert.equal(await conditionOf("new without tags"), 'eBay does not take "new without tags" in this category. It takes: New, Used, For parts or not working.');
  assert.equal(await conditionOf("used", [{ id: "2750", name: "Like New", needs: [] }, { id: "5000", name: "Good", needs: [] }]), 'eBay does not take "used" in this category. It takes: Like New, Good.');
  assert.equal(tradingConditionId("like-new"), 2750);
});

test("a raw card needs its card condition; a graded one needs grader and grade", async () => {
  const bare = await run(card({}), { rules: CARD_RULES });
  assert.equal(bare.problems.length, 1);
  assert.equal(bare.problems[0].detail, "Card Condition");
  assert.match(bare.problems[0].text, /Pick one: Near mint or better, Lightly played/);

  const raw = await run(card({ card: { name: "Kyogre", set: "Crown Zenith", number: "036/159", year: "2023" }, specifics: { Game: "Pokémon TCG", "Card Condition": "Near Mint" } }), { rules: CARD_RULES });
  assert.equal(raw.payload.inventory_item.condition, "USED_VERY_GOOD");
  assert.deepEqual(raw.payload.inventory_item.conditionDescriptors, [{ name: "40001", values: ["400010"] }]);
  assert.deepEqual(raw.payload.inventory_item.product.aspects, { Game: ["Pokémon TCG"], Set: ["Crown Zenith"], "Card Number": ["036/159"] });

  const slab = await run(card({ condition: "like-new", specifics: { Game: "Pokémon TCG", Graded: "Yes", "Professional Grader": "PSA", Grade: "10", "Certification Number": "555" } }), { rules: CARD_RULES });
  assert.equal(slab.payload.inventory_item.condition, "LIKE_NEW");
  assert.deepEqual(slab.payload.inventory_item.conditionDescriptors, [{ name: "27501", values: ["275010"] }, { name: "27502", values: ["275020"] }]);
  assert.doesNotMatch(JSON.stringify(slab.payload), /555/); // another seller's slab number
});

test("the Base Set 2 Charizard is refused wherever its facts are, other Charizards are not", async () => {
  const blocked = [
    { title: "Charizard Holo 4/130" },
    { title: "Pokemon Charizard Holo", card: { name: "Charizard", set: "Base Set 2", number: "4/130", year: "2000" } },
    { title: "Pokemon holo card", specifics: { Character: "Charizard", Set: "Base Set 2", "Card Number": "4" } },
  ];
  for (const draft of blocked) {
    const out = await run(card(draft), { rules: CARD_RULES });
    assert.deepEqual(fields(out), ["blocked"]);
    assert.equal(out.payload, null);
  }
  const fine = await run(card({ title: "Charizard Holo 4/102", card: { name: "Charizard", set: "Base Set", number: "4/102", year: "1999" }, specifics: { Game: "Pokémon TCG", "Card Condition": "Lightly Played" } }), { rules: CARD_RULES });
  assert.deepEqual(fine.problems, []);
});

test("eBay account and lookup trouble stops the listing and says what to fix", async () => {
  const text = async (facts) => (await run(item(), facts)).problems.map((p) => p.text).join(" ");
  assert.equal(await text({ policies: null, policiesError: new Error("eBay account is missing: return_policy_id, merchant_location_key") }), "Your eBay account still needs a return policy and an address to ship from.");
  assert.equal(await text({ policies: { ...POLICIES, return_policy_id: "" } }), "Your eBay account still needs a return policy.");
  assert.match(await text({ policies: { ...POLICIES, needs_weight: true } }), /"Flat" charges by weight/);
  assert.match(await text({ rules: null, rulesError: Object.assign(new Error("x"), { statusCode: 400 }) }), /does not take listings in category 222/);
  assert.match(await text({ rules: null, rulesError: new Error("eBay item details lookup failed (HTTP 503)") }), /nothing was checked/);
});

test("the full dry run only reads from eBay: rules with the app token, policies with his own", async (t) => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  Object.assign(process.env, { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "secret", EBAY_ENVIRONMENT: "production" });
  const calls = [];
  const replies = [
    [/oauth2\/token$/, { access_token: "APP" }],
    [/get_default_category_tree_id/, { categoryTreeId: "0" }],
    [/get_item_aspects_for_category\?category_id=9001$/, { aspects: [
      { localizedAspectName: "Brand", aspectConstraint: { aspectRequired: true, aspectMode: "FREE_TEXT", itemToAspectCardinality: "SINGLE" }, aspectValues: [{ localizedValue: "Hot Wheels" }] },
      { localizedAspectName: "Features", aspectConstraint: { aspectRequired: false, aspectMode: "SELECTION_ONLY", itemToAspectCardinality: "MULTI" } },
    ] }],
    [/get_item_condition_policies/, { itemConditionPolicies: [{ categoryId: "9001", itemConditions: [
      { conditionId: "3000", conditionDescription: "Used" },
      { conditionId: "4000", conditionDescription: "Ungraded", conditionDescriptors: [
        { conditionDescriptorId: "40001", conditionDescriptorName: "Card Condition", conditionDescriptorConstraint: { usage: "REQUIRED" }, conditionDescriptorValues: [{ conditionDescriptorValueId: "400010", conditionDescriptorValueName: "Near mint or better" }] },
        { conditionDescriptorId: "40002", conditionDescriptorName: "Extra", conditionDescriptorConstraint: {} },
      ] },
    ] }] }],
    [/fulfillment_policy/, { fulfillmentPolicies: [{ fulfillmentPolicyId: "SHIP", name: "By weight", shippingOptions: [{ costType: "CALCULATED" }] }] }],
    [/payment_policy/, { paymentPolicies: [{ paymentPolicyId: "PAY", name: "Pay" }] }],
    [/return_policy/, { returnPolicies: [{ returnPolicyId: "RET", name: "30 days" }] }],
    [/inventory\/v1\/location$/, { locations: [{ merchantLocationKey: "HOME" }] }],
  ];
  t.mock.method(global, "fetch", async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", auth: init.headers.Authorization });
    const hit = replies.find(([re]) => re.test(String(url)));
    if (!hit) throw new Error(`unexpected call ${url}`);
    return new Response(JSON.stringify(hit[1]), { status: 200 });
  });

  const out = await dryRunEbayDraft(item({ ebayCategoryId: "9001", specifics: {} }), { policies: () => resolvePolicies("SELLER") });
  assert.deepEqual(fields(out), ["details", "shipping"]);
  assert.match(out.problems[1].text, /"By weight" charges by weight/);
  assert.deepEqual(calls.filter((c) => c.method !== "GET").map((c) => c.url), ["https://api.ebay.com/identity/v1/oauth2/token"]);
  assert.ok(calls.filter((c) => /taxonomy|metadata/.test(c.url)).every((c) => c.auth === "Bearer APP"));
  assert.ok(calls.filter((c) => /account|location/.test(c.url)).every((c) => c.auth === "Bearer SELLER"));

  const before = calls.length;
  const rules = await categoryRules("9001");
  assert.equal(calls.length, before); // remembered, so opening drafts does not hammer eBay
  assert.deepEqual(rules.conditions[1].needs, [{ id: "40001", name: "Card Condition", values: [{ id: "400010", name: "Near mint or better" }] }]);
  assert.deepEqual(rules.aspects[1], { name: "Features", required: false, multi: true, listOnly: true, values: [] });
});
