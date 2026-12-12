// Group listings: several inventory items become ONE eBay listing — each item a
// buyer-selectable choice (its own photo, price and count), or one lot at one price.
// Everything here is local: payloads are built and checked with no network, no credentials
// and no writes; the live path runs against a fake eBay that records what it was asked to do.
// Nothing in this file posts anything anywhere.
const test = require("node:test");
const assert = require("node:assert");
const {
  validateGroup,
  wouldEnd,
  linkPatches,
  buildItemXml,
  previewGroupPost,
  tradingConditionId,
  money,
} = require("../lib/channels/ebayGroupListing");
const { EbayConnector } = require("../lib/channels/apiConnectors");

const choices = () => ({
  mode: "choices",
  title: "Transformers Wave 1 — pick a figure",
  description: "Choose your figure from the list below.",
  condition: "New",
  category_id: "261067",
  items: [
    { sku: "tf-a", title: "Optimus", price: 24.99, quantity: 2, image_url: "https://img.test/a.jpg" },
    { sku: "tf-b", title: "Megatron", price: 19.99, quantity: 1, image_url: "https://img.test/b.jpg" },
  ],
});

test("each option keeps every image in its eBay VariationSpecificPictureSet", () => {
  const input = choices();
  input.items[0].image_urls = ["https://img.test/a-1.jpg", "https://img.test/a-2.jpg", "https://img.test/a-3.jpg"];
  input.items[1].image_urls = ["https://img.test/b-1.jpg", "https://img.test/b-2.jpg"];
  const checked = validateGroup(input);
  assert.equal(checked.ok, true, checked.errors.join("; "));
  const xml = buildItemXml(checked.normalized);
  const sets = xml.split("<VariationSpecificPictureSet>").slice(1).map((s) => s.split("</VariationSpecificPictureSet>")[0]);
  const optimus = sets.find((s) => s.includes("<Value>Optimus</Value>"));
  const megatron = sets.find((s) => s.includes("<Value>Megatron</Value>"));
  assert.ok(optimus.includes("a-1.jpg") && optimus.includes("a-2.jpg") && optimus.includes("a-3.jpg"));
  assert.ok(megatron.includes("b-1.jpg") && megatron.includes("b-2.jpg"));
});

const lot = () => ({
  mode: "lot",
  title: "Transformers Wave 1 — full lot",
  description: "All five figures together, as shown.",
  condition: "New",
  category_id: "261067",
  lot_price: 89.99,
  items: [
    { sku: "tf-a", title: "Optimus", quantity: 5, image_url: "https://img.test/a.jpg" },
    { sku: "tf-b", title: "Megatron", quantity: 3, image_url: "https://img.test/b.jpg" },
  ],
});

test("validateGroup: a choices group normalises to condition ids, prices and per-item stock", () => {
  const { ok, errors, normalized } = validateGroup(choices());
  assert.deepStrictEqual(errors, []);
  assert.ok(ok);
  assert.strictEqual(normalized.mode, "choices");
  assert.strictEqual(normalized.condition_id, 1000); // "New"
  assert.strictEqual(normalized.items[0].price, "24.99");
  assert.strictEqual(normalized.items[1].price, "19.99");
  assert.strictEqual(normalized.items[0].quantity, 2);
  assert.strictEqual(normalized.items[0].title, "Optimus");
  assert.strictEqual(normalized.lot_price, undefined); // a choices listing has no lot price
});

test("validateGroup: a lot takes the scarcest member as its lot count and needs one photo", () => {
  const { ok, errors, normalized } = validateGroup(lot());
  assert.deepStrictEqual(errors, []);
  assert.ok(ok);
  assert.strictEqual(normalized.lot_price, "89.99");
  assert.strictEqual(normalized.lot_quantity, 3); // min(5, 3) complete lots
  assert.strictEqual(normalized.items[0].price, null); // members carry no individual price
});

test("validateGroup: every problem is reported at once", () => {
  const { ok, errors } = validateGroup({
    mode: "choices",
    title: "",
    description: "",
    condition: "kind of new maybe",
    category_id: "",
    items: [
      { sku: "tf-a", title: "", price: -1, quantity: 0, image_url: "" },
      { sku: "tf-a", title: "Dup", price: 0, quantity: 99, image_url: "https://img.test/x.jpg" },
      { sku: "tf-b", title: "Dup", price: 0, quantity: 1, image_url: "", existing_quantity: 0 },
      { sku: "tf-c", title: "Other", price: 1, quantity: 1, image_url: "https://img.test/c.jpg", existing_group_mode: "in-group" },
    ],
  });
  assert.strictEqual(ok, false);
  const text = errors.join(" | ");
  assert.match(text, /title is required/);
  assert.match(text, /description is required/);
  assert.match(text, /condition .* not recognised/);
  assert.match(text, /category is required/);
  assert.match(text, /duplicate SKU tf-a/);
  assert.match(text, /tf-b.*price greater than 0/); // qty 1 but stock 0 → out of stock wins first? see below
  assert.match(text, /out of stock/);
  assert.match(text, /already part of another group listing/);
});

test("validateGroup: a member cannot list more than it holds, and titles respect eBay's 80", () => {
  const g = choices();
  g.items[0].existing_quantity = 2; // only 2 exist
  g.items[0].quantity = 5;
  g.items[1].existing_quantity = 1;
  g.items[1].quantity = 1;
  g.title = "x".repeat(81);
  const { errors } = validateGroup(g);
  assert.ok(errors.some((e) => /only 2 in stock/.test(e)), errors.join("; "));
  assert.ok(errors.some((e) => /80/.test(e)), errors.join("; "));
});

test("validateGroup: existing stock is enforced when the caller passed the product's state", () => {
  const g = choices();
  g.items[0].existing_quantity = 1;
  const { errors } = validateGroup(g);
  assert.ok(errors.some((e) => /only 1 in stock/.test(e)), errors.join("; "));
});

test("money rounds the way money should", () => {
  assert.strictEqual(money(24.99), "24.99");
  assert.strictEqual(money(24.994), "24.99");
  assert.strictEqual(money(24.995), "25.00");
  assert.strictEqual(money("19.9"), "19.90");
  assert.strictEqual(money("abc"), null);
});

test("tradingConditionId maps the readable names and never guesses an unknown one", () => {
  assert.strictEqual(tradingConditionId("New"), 1000);
  assert.strictEqual(tradingConditionId("Used"), 3000);
  assert.strictEqual(tradingConditionId("Seller Refurbished"), 2500);
  assert.strictEqual(tradingConditionId("for parts or not working"), 7000);
  assert.strictEqual(tradingConditionId("New in box"), 1000); // starts with new
  assert.strictEqual(tradingConditionId("mint"), null);
  assert.strictEqual(tradingConditionId(undefined), null);
});

test("buildItemXml: a choices listing carries a variation per item, its own photo, price and SKU", () => {
  const { normalized } = validateGroup(choices());
  const xml = buildItemXml(normalized, {
    fulfillment_policy_id: "F-1", payment_policy_id: "P-1", return_policy_id: "R-1",
  }, { item_location: "New Bedford, MA", postal_code: "02740", country: "US" });

  // One variation per item, each with its SKU, price and count
  assert.strictEqual((xml.match(/<Variation>/g) || []).length, 2);
  assert.match(xml, /<SKU>tf-a<\/SKU><StartPrice>24\.99<\/StartPrice><Quantity>2<\/Quantity>/);
  assert.match(xml, /<SKU>tf-b<\/SKU><StartPrice>19\.99<\/StartPrice><Quantity>1<\/Quantity>/);
  // The buyer's choice dimension, with both values offered
  assert.match(xml, /<NameValueList><Name>Option<\/Name><Value>Optimus<\/Value><Value>Megatron<\/Value>/);
  // Each choice's photo + the item-level gallery
  assert.match(xml, /<VariationSpecificPictureSet>[\s\S]*?<Value>Optimus<\/Value>[\s\S]*?<PictureURL>https:\/\/img\.test\/a\.jpg<\/PictureURL>/);
  assert.match(xml, /<GalleryURL>https:\/\/img\.test\/a\.jpg<\/GalleryURL>/);
  // A variation listing must NOT carry a listing-level Quantity
  assert.ok(!/<Quantity>[0-9]+<\/Quantity><\/Item>/.test(xml));
  // Business policies + location
  assert.match(xml, /<ShippingProfileID>F-1<\/ShippingProfileID>/);
  assert.match(xml, /<Location>New Bedford, MA<\/Location><PostalCode>02740<\/PostalCode>/);
  assert.match(xml, /<Country>US<\/Country>/);
  // Standard listing shape
  assert.match(xml, /<ListingType>FixedPriceItem<\/ListingType>/);
  assert.match(xml, /<ListingDuration>GTC<\/ListingDuration>/);
  assert.match(xml, /<StartPrice>19\.99<\/StartPrice>/); // item-level price = lowest choice
});

test("buildItemXml: a lot has ONE price and one quantity, and no variations", () => {
  const { normalized } = validateGroup(lot());
  const xml = buildItemXml(normalized, {}, {});
  assert.ok(!xml.includes("<Variations>"));
  assert.match(xml, /<StartPrice>89\.99<\/StartPrice><Quantity>3<\/Quantity>/);
  assert.ok(!xml.includes("<SellerProfiles>"), "no policies were supplied, so none are claimed");
});

test("previewGroupPost: a full dry-run plan with nothing posted and policies listed as missing", () => {
  const { normalized } = validateGroup(choices());
  wouldEnd(normalized); // wouldEnd is exercised through the plan below
  normalized.items[0].existing_listing_id = "111";
  normalized.items[1].existing_listing_id = "222";
  const preview = previewGroupPost(normalized, {});
  assert.strictEqual(preview.dry_run, true);
  assert.strictEqual(preview.published, false);
  assert.strictEqual(preview.ready_for_live, false);
  assert.deepStrictEqual(preview.missing, ["policies.fulfillment_policy_id", "policies.payment_policy_id", "policies.return_policy_id"]);
  assert.strictEqual(preview.plan.choices.length, 2);
  assert.deepStrictEqual(preview.plan.would_end, [
    { sku: "tf-a", listing_id: "111" },
    { sku: "tf-b", listing_id: "222" },
  ]);
  assert.ok(preview.payloads.add_fixed_price_item.includes("<Variations>"));
  assert.ok(preview.would_call.some((c) => c.includes("AddFixedPriceItem")));
  assert.ok(!preview.would_call.some((c) => c.includes("end") && !c.includes("after")), "nothing ends before the link");
});

test("linkPatches: every member points at the new listing with its own baseline", () => {
  const { normalized } = validateGroup(choices());
  assert.deepStrictEqual(linkPatches(normalized, 999), [
    { sku: "tf-a", patch: { ebay_listing_id: "999", last_ebay_quantity: 2 } },
    { sku: "tf-b", patch: { ebay_listing_id: "999", last_ebay_quantity: 1 } },
  ]);
  const lotNorm = validateGroup(lot()).normalized;
  assert.deepStrictEqual(linkPatches(lotNorm, 888), [
    { sku: "tf-a", patch: { ebay_listing_id: "888", last_ebay_quantity: 3 } },
    { sku: "tf-b", patch: { ebay_listing_id: "888", last_ebay_quantity: 3 } },
  ]);
});

// ---- the connector: dry run, the two gates, and the fake eBay ----

function fakeTrading() {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const name = opts.headers["X-EBAY-API-CALL-NAME"];
    calls.push({ url: String(url), name, body: opts.body });
    return {
      ok: true,
      status: 200,
      text: async () =>
        `<${name}Response xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><ItemID>391234567890</ItemID></${name}Response>`,
    };
  };
  return { calls, fetchImpl };
}

function connectorWith(fetchImpl) {
  const c = new EbayConnector();
  c._getAccessToken = async () => "token-abc";
  return c;
}

test("connector dry run: a full preview with zero network calls", async () => {
  const { calls, fetchImpl } = fakeTrading();
  const c = connectorWith(fetchImpl);
  const out = await c.createGroupListing(choices(), {}, { dryRun: true, tenantId: "t1", fetchImpl });
  assert.strictEqual(out.dry_run, true);
  assert.strictEqual(out.published, false);
  assert.ok(out.payloads.add_fixed_price_item.includes("<Variations>"));
  assert.deepStrictEqual(calls, []);
});

test("connector: without confirm PUBLISH_LIVE nothing is posted, however many flags are set", async () => {
  const { calls, fetchImpl } = fakeTrading();
  const c = connectorWith(fetchImpl);
  const out = await c.createGroupListing(choices(), {}, { dryRun: false, confirm: "yes", tenantId: "t1", fetchImpl });
  assert.strictEqual(out.published, false);
  assert.match(out.note, /PUBLISH_LIVE/);
  assert.deepStrictEqual(calls, []);
  const out2 = await c.createGroupListing(choices(), {}, { dryRun: false, tenantId: "t1", fetchImpl });
  assert.strictEqual(out2.published, false);
  assert.deepStrictEqual(calls, []);
});

test("connector live: verify first (creates nothing), then add — policies read from the account", async () => {
  const { calls, fetchImpl } = fakeTrading();
  const c = connectorWith(fetchImpl);
  const out = await c.createGroupListing(choices(), {}, {
    dryRun: false,
    confirm: "PUBLISH_LIVE",
    tenantId: "t1",
    fetchImpl,
    resolvePolicies: async () => ({
      fulfillment_policy_id: "F-9", payment_policy_id: "P-9", return_policy_id: "R-9",
      item_location: "New Bedford, MA", postal_code: "02740", country: "US",
    }),
  });
  assert.deepStrictEqual(calls.map((k) => k.name), ["VerifyAddFixedPriceItem", "AddFixedPriceItem"]);
  // Both calls carry the SAME item — verify checks exactly what will be posted
  const verifyItem = /<Item>[\s\S]*<\/Item>/.exec(calls[0].body)[0];
  const addItem = /<Item>[\s\S]*<\/Item>/.exec(calls[1].body)[0];
  assert.strictEqual(verifyItem, addItem);
  // The account's own policies and location are in the payload, not the browser's copy
  assert.match(addItem, /<ShippingProfileID>F-9<\/ShippingProfileID>/);
  assert.match(addItem, /<Location>New Bedford, MA<\/Location>/);
  assert.strictEqual(out.published, true);
  assert.strictEqual(out.listingId, "391234567890");
  assert.strictEqual(out.url, "https://www.ebay.com/itm/391234567890");
  assert.strictEqual(out.plan.choices.length, 2);
  assert.strictEqual(out.dry_run, false);
});

test("connector: a verification failure stops before Add — eBay rejected it, nothing created", async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const name = opts.headers["X-EBAY-API-CALL-NAME"];
    calls.push(name);
    const ack = name === "VerifyAddFixedPriceItem" ? "Failure" : "Success";
    return { ok: true, status: 200, text: async () => `<${name}Response><Ack>${ack}</Ack><Errors><LongMessage>bad payload</LongMessage></Errors></${name}Response>` };
  };
  const c = connectorWith(fetchImpl);
  await assert.rejects(
    () => c.createGroupListing(choices(), {}, {
      dryRun: false, confirm: "PUBLISH_LIVE", tenantId: "t1", fetchImpl,
      resolvePolicies: async () => ({ fulfillment_policy_id: "F", payment_policy_id: "P", return_policy_id: "R" }),
    }),
    (err) => err.code === "ebay_rejected" && err.step === "VerifyAddFixedPriceItem"
  );
  assert.deepStrictEqual(calls, ["VerifyAddFixedPriceItem"], "Add was never called");
});

test("connector: an invalid group is rejected before any token or network is touched", async () => {
  const { calls, fetchImpl } = fakeTrading();
  const c = connectorWith(fetchImpl);
  c._getAccessToken = async () => { throw new Error("must not be asked for a token"); };
  await assert.rejects(
    () => c.createGroupListing({ mode: "choices", items: [{ sku: "only-one" }] }, {}, { dryRun: false, confirm: "PUBLISH_LIVE", tenantId: "t1", fetchImpl }),
    (err) => err.code === "invalid_group"
  );
  assert.deepStrictEqual(calls, []);
});

test("connector endListing: one EndFixedPriceItem call with the item id", async () => {
  const { calls, fetchImpl } = fakeTrading();
  const c = connectorWith(fetchImpl);
  const out = await c.endListing("t1", 555, { fetchImpl });
  assert.deepStrictEqual(calls.map((k) => k.name), ["EndFixedPriceItem"]);
  assert.match(calls[0].body, /<ItemID>555<\/ItemID><EndingReason>NotAvailable<\/EndingReason>/);
  assert.deepStrictEqual(out, { ok: true, listingId: "555" });
});
