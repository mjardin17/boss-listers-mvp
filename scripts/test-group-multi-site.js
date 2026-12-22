// Multi-site group/variation listings: posting one listing whose buyer picks an
// option to Etsy, TikTok Shop and Whatnot (native), one listing per option on
// the sites that cannot carry options (separate-listings), the oversell block,
// and the cross-site stock drop (a sale on one site lowers the count the next
// automatic sync pushes to every other site). Everything is local: payloads are
// built and checked with no network, no credentials and no writes; the sync
// steps run against injected fakes. Nothing in this file posts anything anywhere.
const test = require("node:test");
const assert = require("node:assert");
const { validateOptionGroup, groupImages } = require("../lib/channels/optionGroup");
const { EtsyConnector } = require("../lib/channels/apiConnectors");
const { TikTokShopConnector } = require("../lib/channels/TikTokShopConnector");
const { WhatnotConnector } = require("../lib/channels/WhatnotConnector");
const { MultiPlatformPoster } = require("../lib/multiPlatformPoster");
const {
  etsySalesStep,
  etsyQuantityStep,
  tiktokSalesStep,
  tiktokQuantityStep,
  applyPlatformSale,
} = require("../scripts/inventory-count-sync");

const group = () => ({
  mode: "choices",
  title: "Body Lotion Gift Set — pick a size",
  description: "Choose your size.",
  parent_sku: "LOT-LIQUID-1",
  items: [
    { sku: "liq-a", title: "Body Lotion 2 oz", price: 8.5, quantity: 2, image_url: "https://img.test/a.jpg", existing_quantity: 2 },
    { sku: "liq-b", title: "Body Lotion 6 oz", price: 14.0, quantity: 3, image_url: "https://img.test/b.jpg", existing_quantity: 5 },
  ],
});

// ── The shared validator, including the oversell block ─────────────────────

test("validateOptionGroup accepts an honest group and normalizes it", () => {
  const out = validateOptionGroup(group(), { site: "Etsy", maxOptions: 70, optionNameMax: 50 });
  assert.strictEqual(out.ok, true, out.errors.join("; "));
  assert.strictEqual(out.items.length, 2);
  assert.strictEqual(out.items[0].price, 8.5);
});

test("the oversell block: an option listed above its stock fails the whole group", () => {
  const g = group();
  g.items[1].quantity = 6; // only 5 on hand
  const out = validateOptionGroup(g, { site: "Etsy" });
  assert.strictEqual(out.ok, false);
  assert.match(out.errors.join(" "), /only 5 in stock, cannot list 6/);
});

test("the oversell block: an out-of-stock option fails the whole group", () => {
  const g = group();
  g.items[0].existing_quantity = 0;
  const out = validateOptionGroup(g, { site: "TikTok Shop" });
  assert.strictEqual(out.ok, false);
  assert.match(out.errors.join(" "), /out of stock/);
});

test("duplicate SKUs, missing prices and too many options are refused", () => {
  const dup = group();
  dup.items[1].sku = "liq-a";
  assert.strictEqual(validateOptionGroup(dup).ok, false);

  const free = group();
  free.items[0].price = 0;
  assert.strictEqual(validateOptionGroup(free).ok, false);

  const many = group();
  many.items = Array.from({ length: 101 }, (_, i) => ({ sku: `s${i}`, title: `Option ${i}`, price: 1, quantity: 1 }));
  const out = validateOptionGroup(many, { site: "TikTok Shop", maxOptions: 100 });
  assert.strictEqual(out.ok, false);
  assert.match(out.errors.join(" "), /at most 100 options/);
});

test("groupImages keeps only https photos, de-duplicated, at the cap", () => {
  const items = [
    { image_url: "https://img.test/1.jpg" },
    { image_url: "https://img.test/1.jpg" },
    { image_url: "http://insecure.test/2.jpg" },
    { image_url: "" },
    { image_url: "https://img.test/3.jpg" },
  ];
  assert.deepStrictEqual(groupImages(items, 2), ["https://img.test/1.jpg", "https://img.test/3.jpg"]);
});

// ── Etsy: one listing, custom property 513, per-option offerings ───────────

test("Etsy payload: inventory PUT carries property 513 and per-option price/qty/sku", () => {
  const g = group();
  const check = validateOptionGroup(g, { site: "Etsy" });
  const payload = EtsyConnector.buildInventoryPayload(g, check.items);
  assert.deepStrictEqual(payload.price_on_property, [513]);
  assert.deepStrictEqual(payload.quantity_on_property, [513]);
  assert.deepStrictEqual(payload.sku_on_property, [513]);
  assert.strictEqual(payload.products.length, 2);
  const first = payload.products[0];
  assert.strictEqual(first.sku, "liq-a");
  assert.strictEqual(first.property_values[0].property_id, 513);
  assert.strictEqual(first.property_values[0].property_name, "Option");
  assert.deepStrictEqual(first.property_values[0].values, ["Body Lotion 2 oz"]);
  assert.deepStrictEqual(first.offerings, [{ price: 8.5, quantity: 2, is_enabled: true }]);
});

test("Etsy payload: a lot is ONE product with no variation property", () => {
  const g = { ...group(), mode: "lot", lot_price: 25 };
  const check = validateOptionGroup(g, { site: "Etsy" });
  const payload = EtsyConnector.buildInventoryPayload(g, check.items);
  assert.strictEqual(payload.products.length, 1);
  assert.deepStrictEqual(payload.products[0].property_values, []);
  assert.strictEqual(payload.products[0].offerings[0].price, 25);
  assert.strictEqual(payload.products[0].offerings[0].quantity, 2); // the scarcest member
  assert.deepStrictEqual(payload.price_on_property, []);
});

test("Etsy createGroupListing: dry run makes no network calls and plans every step", async () => {
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (...args) => {
    calls.push(args[0]);
    throw new Error("network must not be used in a dry run");
  };
  try {
    const out = await new EtsyConnector().createGroupListing(group(), { dryRun: true });
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.dry_run, true);
    assert.strictEqual(out.published, false);
    assert.strictEqual(calls.length, 0, "a preview must not touch the network");
    assert.ok(out.would_call.some((w) => /seller-taxonomy/.test(w)));
    assert.ok(out.would_call.some((w) => /shipping-profiles/.test(w)));
    assert.strictEqual(out.payload.updateListingInventory.json.products.length, 2);
    // draft price is integer pennies of the cheapest option
    assert.strictEqual(out.payload.createDraftListing.form.price, "850");
  } finally {
    global.fetch = realFetch;
  }
});

test("Etsy createGroupListing: live without the confirm phrase posts nothing", async () => {
  const out = await new EtsyConnector().createGroupListing(group(), { dryRun: false });
  assert.strictEqual(out.published, false);
  assert.match(out.note, /PUBLISH_LIVE/);
});

test("Etsy pickTaxonomyNode matches the title to a real node and returns null when nothing fits", () => {
  const nodes = [
    { id: 1, name: "Home and Living", level: 1 },
    { id: 2, name: "Bath and Beauty", level: 2 },
    { id: 3, name: "Furniture", level: 2 },
  ];
  const hit = EtsyConnector.pickTaxonomyNode(nodes, "Vintage Bath Soap Dish");
  assert.strictEqual(hit.id, 2);
  assert.strictEqual(EtsyConnector.pickTaxonomyNode(nodes, "Quantum Flux Capacitor"), null);
});

// ── TikTok Shop: one product, skus[] with the same single attribute ────────

test("TikTok payload: every SKU carries the same Option attribute with its own price and stock", () => {
  const g = { ...group(), category_id: "900001" };
  const check = validateOptionGroup(g, { site: "TikTok Shop" });
  const body = TikTokShopConnector.buildGroupProductBody(g, check.items, ["https://img.test/a.jpg"], { warehouseId: "w1" });
  assert.strictEqual(body.category_id, "900001");
  assert.strictEqual(body.external_product_id, "LOT-LIQUID-1");
  assert.strictEqual(body.skus.length, 2);
  for (const sku of body.skus) {
    assert.strictEqual(sku.sales_attributes.length, 1);
    assert.strictEqual(sku.sales_attributes[0].name, "Option");
    assert.strictEqual(sku.sales_attributes[0].value_name.length > 0, true);
    assert.strictEqual(sku.inventory[0].warehouse_id, "w1");
    assert.match(sku.price.amount, /^\d+\.\d{2}$/, "TikTok wants a decimal string");
    assert.strictEqual(sku.price.currency, "USD");
  }
  assert.strictEqual(body.skus[0].seller_sku, "liq-a");
  assert.strictEqual(body.skus[0].price.amount, "8.50");
  assert.strictEqual(body.skus[1].price.amount, "14.00");
});

test("TikTok payload: option photos appear on every SKU only when every option has one", () => {
  const g = { ...group(), category_id: "900001" };
  const withImages = TikTokShopConnector.buildGroupProductBody(g, g.items, [], { warehouseId: "w1", skuImageUris: { "liq-a": "u1", "liq-b": "u2" } });
  assert.strictEqual(withImages.skus[0].sales_attributes[0].sku_img.uri, "u1");
  const without = TikTokShopConnector.buildGroupProductBody(g, g.items, [], { warehouseId: "w1", skuImageUris: {} });
  assert.strictEqual(without.skus[0].sales_attributes[0].sku_img, undefined);
});

test("TikTok createGroupListing: dry run plans the category, photos, warehouse and product; seller SKUs may not contain spaces", async () => {
  const out = await new TikTokShopConnector().createGroupListing(group(), { dryRun: true });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.dry_run, true);
  assert.strictEqual(out.payload.createProduct.body.skus.length, 2);
  assert.ok(out.would_call.some((w) => /categories/.test(w)));

  const spaced = group();
  spaced.items[0].sku = "bad sku";
  await assert.rejects(
    () => new TikTokShopConnector().createGroupListing(spaced, { dryRun: true }),
    /cannot contain spaces/,
  );
});

// ── Whatnot: one product, options → one variant per value ──────────────────

test("Whatnot payload: options [{name: Option, values: […]}] with external_id = parent sku", () => {
  const g = { ...group(), mode: "choices" };
  const check = validateOptionGroup(g, { site: "Whatnot" });
  const body = WhatnotConnector.buildCreateBody(g, check.items, {
    categoryId: "618",
    dimension_profile: { dimensions: { height: 1, length: 6, unit: "inch", width: 4 }, weight: { unit: "ounce", value: 4 } },
  });
  assert.strictEqual(body.category.id, "618");
  assert.strictEqual(body.external_id, "LOT-LIQUID-1");
  assert.deepStrictEqual(body.options, [{ name: "Option", values: ["Body Lotion 2 oz", "Body Lotion 6 oz"] }]);
  assert.strictEqual(body.media.length, 2);
});

test("Whatnot createGroupListing: dry run plans create → variants → price → stock → on sale", async () => {
  const out = await new WhatnotConnector().createGroupListing(group(), { dryRun: true });
  assert.strictEqual(out.ok, true, out.error);
  assert.strictEqual(out.dry_run, true);
  assert.strictEqual(out.payload.createProduct.body.options[0].name, "Option");
  assert.strictEqual(out.payload.priceVariants.length, 2);
  assert.strictEqual(out.payload.setInventory.length, 2);
  assert.ok(out.would_call.some((w) => /merchandising/.test(w)));
});

test("Whatnot createGroupListing: an unmappable title is refused in the preview, never guessed", async () => {
  const out = await new WhatnotConnector().createGroupListing({ ...group(), title: "Zxq Widget Set" }, { dryRun: true });
  assert.strictEqual(out.ok, false);
  assert.match(out.error, /category/i);
});

// ── The poster: native vs separate-listings, oversell block, honest errors ─

test("poster: Etsy/TikTok/Whatnot come back native; Depop/Facebook come back one listing per option", async () => {
  const poster = new MultiPlatformPoster();
  const g = group();
  const results = await poster.postGroupToPlatforms("t", g, ["etsy", "tiktok-shop", "whatnot", "depop", "facebook"], { live: false });
  assert.strictEqual(results.etsy.mode, "native");
  assert.strictEqual(results.etsy.dryRun, true);
  assert.strictEqual(results.etsy.success, false); // a dry run is never reported as posted
  assert.strictEqual(results["tiktok-shop"].mode, "native");
  assert.strictEqual(results.whatnot.mode, "native");
  assert.strictEqual(results.depop.mode, "separate-listings");
  assert.strictEqual(results.depop.options.length, 2);
  assert.ok(results.depop.options.every((o) => o.dryRun === true));
  assert.strictEqual(results.facebook.mode, "separate-listings");
});

test("poster: the oversell block stops EVERY platform before anything is attempted", async () => {
  const poster = new MultiPlatformPoster();
  const g = group();
  g.items[1].quantity = 99; // only 5 on hand
  const touched = [];
  poster.etsy.createGroupListing = async () => { touched.push("etsy"); };
  poster.tiktok.createGroupListing = async () => { touched.push("tiktok"); };
  poster.whatnot.createGroupListing = async () => { touched.push("whatnot"); };
  poster.depop.createListing = async () => { touched.push("depop"); };
  const results = await poster.postGroupToPlatforms("t", g, ["etsy", "tiktok-shop", "whatnot", "depop"], { live: true });
  assert.deepStrictEqual(touched, [], "no connector may run when the oversell block fires");
  for (const p of ["etsy", "tiktok-shop", "whatnot", "depop"]) {
    assert.strictEqual(results[p].success, false);
    assert.match(results[p].error, /only 5 in stock/);
  }
});

test("poster: separate-listings posts one listing per option with the option's own SKU and an explicit dryRun", async () => {
  const poster = new MultiPlatformPoster();
  const calls = [];
  poster.depop.createListing = async (product, opts) => {
    calls.push({ product, opts });
    return { ok: true, id: `dep-${product.sku}` };
  };
  const results = await poster.postGroupToPlatforms("t", group(), ["depop"], { live: true });
  assert.strictEqual(calls.length, 2);
  assert.deepStrictEqual(calls.map((c) => c.product.sku), ["liq-a", "liq-b"]);
  assert.strictEqual(calls[0].product.parent_sku, "LOT-LIQUID-1");
  assert.strictEqual(calls[0].opts.dryRun, false, "Depop's default is live — dryRun must always be explicit");
  assert.strictEqual(calls[0].opts.confirm, "PUBLISH_LIVE");
  assert.strictEqual(results.depop.success, true);
  assert.deepStrictEqual(results.depop.options.map((o) => o.listingId), ["dep-liq-a", "dep-liq-b"]);
});

test("poster: a live native post needs the connector's confirm; retired and unknown sites fail honestly", async () => {
  const poster = new MultiPlatformPoster();
  const results = await poster.postGroupToPlatforms("t", group(), ["etsy", "shopify", "mercari"], { live: true });
  assert.strictEqual(results.etsy.success, false, "no confirm reaches the connector, so nothing is counted as posted");
  assert.match(results.shopify.error, /retired/i);
  assert.match(results.mercari.error, /cannot carry buyer-selectable options/);
});

// ── The sync: sales lower the one count, quantities follow it back ─────────

test("applyPlatformSale lowers the sold row, and lowers EVERY member for a lot", async () => {
  const products = [
    { sku: "p1", quantity: 4 },
    { sku: "child-a", quantity: 3, parent_sku: "p1" },
    { sku: "child-b", quantity: 2, parent_sku: "p1" },
  ];
  const lowered = [];
  const changeDb = async ({ sku, sold }) => {
    const row = products.find((r) => r.sku === sku);
    const from = row.quantity;
    row.quantity = Math.max(0, from - sold);
    lowered.push(sku);
    return { ok: true, from, to: row.quantity };
  };
  const sales = { lowered: [], held: [], failed: [] };

  await applyPlatformSale({ products, changeDb, sku: "p1", sold: 1, externalId: "etsy:1", note: "lot", sales, ref: "1" });
  assert.deepStrictEqual(lowered, ["child-a", "child-b"], "a lot sale removes one of every member");
  assert.strictEqual(products[1].quantity, 2);
  assert.strictEqual(products[2].quantity, 1);

  await applyPlatformSale({ products, changeDb, sku: "nope", sold: 1, externalId: "etsy:2", note: "x", sales, ref: "2" });
  assert.strictEqual(lowered.length, 2, "a SKU that is not ours is not an error and lowers nothing");
});

test("Etsy sales step: flag off → nothing; flag on → paid receipts lower the count once, never twice", async () => {
  const products = [{ sku: "liq-a", quantity: 5 }];
  const config = { etsySalesLowerStock: false };
  assert.strictEqual(await etsySalesStep({ tenantId: "t", products, config, rest: {} }), null);

  const receipt = {
    receipt_id: 777,
    was_canceled: false,
    last_modified: 1_800_000_000,
    transactions: [{ sku: "liq-a", quantity: 2 }],
  };
  let reads = 0;
  const deps = {
    etsy: { listReceipts: async () => { reads += 1; return [receipt]; } },
    state: { minLastModified: 1_700_000_000, seen: [] },
    changeDb: async ({ sku, sold }) => {
      const row = products.find((r) => r.sku === sku);
      const from = row.quantity;
      row.quantity = from - sold;
      return { ok: true, from, to: row.quantity };
    },
  };
  const out = await etsySalesStep({ tenantId: "t", products, config: { etsySalesLowerStock: true }, rest: {}, deps });
  assert.strictEqual(out.sales.ordersRead, 1);
  assert.strictEqual(products[0].quantity, 3, "the count dropped by the units sold");
  assert.deepStrictEqual(out.sales.lowered.map((l) => l.sku), ["liq-a"]);

  // Same receipt again (seen list): nothing counts twice.
  const again = await etsySalesStep({ tenantId: "t", products, config: { etsySalesLowerStock: true }, rest: {}, deps });
  assert.strictEqual(again.sales.ordersRead, 0);
  assert.strictEqual(products[0].quantity, 3);
  assert.strictEqual(reads, 2, "the second run re-reads the receipts but the seen list counts nothing twice");
});

test("Etsy sales step: an unpaid or canceled receipt never lowers anything", async () => {
  const products = [{ sku: "liq-a", quantity: 5 }];
  const deps = {
    etsy: {
      listReceipts: async () => [
        { receipt_id: 1, was_canceled: true, last_modified: 100, transactions: [{ sku: "liq-a", quantity: 1 }] },
        { receipt_id: 2, was_canceled: false, last_modified: 100, transactions: [] },
      ],
    },
    state: { minLastModified: 0, seen: [] },
    changeDb: async () => { throw new Error("must not be called"); },
  };
  const out = await etsySalesStep({ tenantId: "t", products, config: { etsySalesLowerStock: true }, rest: {}, deps });
  assert.strictEqual(out.sales.lowered.length, 0);
  assert.strictEqual(products[0].quantity, 5);
});

test("TikTok sales step: counts paid orders once, skips UNPAID/CANCELLED, holds lines without a SKU", async () => {
  const products = [{ sku: "liq-b", quantity: 4 }];
  const orders = [
    { order_id: "o1", order_status: "AWAITING_SHIPMENT", create_time: 100, line_items: [{ seller_sku: "liq-b", quantity: 1 }] },
    { order_id: "o2", order_status: "UNPAID", create_time: 101, line_items: [{ seller_sku: "liq-b", quantity: 1 }] },
    { order_id: "o3", order_status: "CANCELLED", create_time: 102, line_items: [{ seller_sku: "liq-b", quantity: 1 }] },
    { order_id: "o4", order_status: "COMPLETED", create_time: 103, line_items: [{ sku_name: "Body Lotion 6 oz", quantity: 1 }] },
    { order_id: "o5", order_status: "IN_TRANSIT", create_time: 104, line_items: [{}] },
  ];
  const deps = {
    tiktok: { searchOrders: async () => orders },
    state: { since: 0, seen: [] },
    changeDb: async ({ sku, sold }) => {
      const row = products.find((r) => r.sku === sku);
      const from = row.quantity;
      row.quantity = from - sold;
      return { ok: true, from, to: row.quantity };
    },
  };
  const out = await tiktokSalesStep({ tenantId: "t", products, config: { tiktokSalesLowerStock: true }, rest: {}, deps });
  assert.strictEqual(out.sales.ordersRead, 5);
  assert.strictEqual(products[0].quantity, 3, "only the AWAITING_SHIPMENT order counted");
  assert.strictEqual(out.sales.held.length, 1, "a line with no SKU is held, never guessed");

  const again = await tiktokSalesStep({ tenantId: "t", products, config: { tiktokSalesLowerStock: true }, rest: {}, deps });
  assert.strictEqual(again.sales.ordersRead, 0, "handled order ids never count twice");
});

test("Etsy quantity step: pushes each member's count to the recorded listing (lot pushes the min)", async () => {
  const pushes = [];
  const deps = {
    etsy: {
      setInventoryQuantities: async (tenantId, listingId, updates) => {
        pushes.push({ listingId, updates });
        return { ok: true, pushed: updates, held: [] };
      },
    },
  };
  const products = [
    { sku: "liq-a", quantity: 2, listing_config: { platforms: { etsy: { listing_id: "E1" } } } },
    { sku: "liq-b", quantity: 3, listing_config: { platforms: { etsy: { listing_id: "E1" } } } },
    { sku: "lot-1", quantity: 9, listing_config: { platforms: { etsy: { listing_id: "E2", lot: true, sku: "LOT-1" } } } },
    { sku: "lot-a", quantity: 4, parent_sku: "lot-1" },
    { sku: "lot-b", quantity: 1, parent_sku: "lot-1" },
    { sku: "untouched", quantity: 5 },
  ];
  const out = await etsyQuantityStep({ tenantId: "t", products, deps });
  assert.strictEqual(pushes.length, 2);
  const choicePush = pushes.find((p) => p.listingId === "E1");
  assert.deepStrictEqual(choicePush.updates, [
    { sku: "liq-a", quantity: 2 },
    { sku: "liq-b", quantity: 3 },
  ]);
  const lotPush = pushes.find((p) => p.listingId === "E2");
  assert.deepStrictEqual(lotPush.updates, [{ sku: "LOT-1", quantity: 9 }], "the lot listing's count is the lot row's count");
  assert.strictEqual(out.pushed.length, 3);
});

test("Etsy quantity step: nothing recorded → the step stays out of the way", async () => {
  assert.strictEqual(await etsyQuantityStep({ tenantId: "t", products: [{ sku: "x", quantity: 1 }], deps: { etsy: {} } }), null);
});

test("TikTok quantity step: INCREMENTAL deltas from our own baseline; no baseline → held, never guessed", async () => {
  const pushes = [];
  const deps = {
    tiktok: {
      getProductSkus: async () => ({ skuIdBySellerSku: { "liq-a": "s1" }, current: null }),
      getWarehouseId: async () => "w1",
      updateSkuQuantity: async (args) => { pushes.push(args); return { ok: true }; },
    },
    state: { products: {} },
  };
  const products = [
    { sku: "liq-a", quantity: 3, listing_config: { platforms: { "tiktok-shop": { listing_id: "TT1" } } } },
  ];

  // No baseline anywhere: held, nothing pushed.
  const held = await tiktokQuantityStep({ products, deps });
  assert.strictEqual(pushes.length, 0);
  assert.strictEqual(held.held.length, 1);
  assert.match(held.held[0].reason, /no baseline/);

  // With a baseline: the delta is the change, positive or negative.
  const deps2 = {
    tiktok: {
      getProductSkus: async () => ({ skuIdBySellerSku: { "liq-a": "s1" }, current: { "liq-a": 5 } }),
      getWarehouseId: async () => "w1",
      updateSkuQuantity: async (args) => { pushes.push(args); return { ok: true }; },
    },
    state: { products: {} },
  };
  const out = await tiktokQuantityStep({ products, deps: deps2 });
  assert.strictEqual(pushes.length, 1);
  assert.strictEqual(pushes[0].delta, -2, "5 on TikTok, 3 on hand → remove 2");
  assert.strictEqual(pushes[0].skuId, "s1");
  assert.strictEqual(pushes[0].warehouseId, "w1");
  assert.strictEqual(out.pushed[0].to, 3);
});

test("cross-site stock drop: an Etsy sale lowers the count, and TikTok is pushed down to match on the same run", async () => {
  // 1. The rows: one option, recorded on both sites from the group post.
  const products = [
    { sku: "liq-a", quantity: 5, listing_config: { platforms: { etsy: { listing_id: "E1" }, "tiktok-shop": { listing_id: "TT1" } } } },
  ];
  const lowered = [];
  const depsEtsy = {
    etsy: {
      listReceipts: async () => [
        { receipt_id: 42, was_canceled: false, last_modified: 100, transactions: [{ sku: "liq-a", quantity: 2 }] },
      ],
    },
    state: { minLastModified: 0, seen: [] },
    changeDb: async ({ sku, sold }) => {
      const row = products.find((r) => r.sku === sku);
      const from = row.quantity;
      row.quantity = from - sold;
      lowered.push({ sku, from, to: row.quantity });
      return { ok: true, from, to: row.quantity };
    },
  };
  await etsySalesStep({ tenantId: "t", products, config: { etsySalesLowerStock: true }, rest: {}, deps: depsEtsy });
  assert.deepStrictEqual(lowered, [{ sku: "liq-a", from: 5, to: 3 }]);

  // 2. The quantity legs run after the plan with the SAME (now lowered) rows.
  const tiktokPushes = [];
  const depsTikTok = {
    tiktok: {
      getProductSkus: async () => ({ skuIdBySellerSku: { "liq-a": "s1" }, current: { "liq-a": 5 } }),
      getWarehouseId: async () => "w1",
      updateSkuQuantity: async (args) => { tiktokPushes.push(args); return { ok: true }; },
    },
    state: { products: {} },
  };
  await tiktokQuantityStep({ products, deps: depsTikTok });
  assert.strictEqual(tiktokPushes.length, 1, "TikTok must be told about the drop");
  assert.strictEqual(tiktokPushes[0].delta, -2, "TikTok still shows 5, the count is 3 → remove 2");

  const etsyPushes = [];
  const depsEtsyQty = {
    etsy: {
      setInventoryQuantities: async (tenantId, listingId, updates) => {
        etsyPushes.push({ listingId, updates });
        return { ok: true, pushed: updates, held: [] };
      },
    },
  };
  await etsyQuantityStep({ tenantId: "t", products, deps: depsEtsyQty });
  assert.deepStrictEqual(etsyPushes[0].updates, [{ sku: "liq-a", quantity: 3 }], "Etsy's own listing follows the count down too");
});
