// Variation listings: ONE parent listing with buyer-selectable options — each option its
// own name, SKU, price, quantity, photos, condition and optional attributes; buying
// options (pick one / pick several / quantity per option / preset bundles); drafts saved
// as real inventory rows; the oversell block; and the marketplace compatibility table.
// Everything here is local: drafts run against an in-memory store, the eBay XML is built
// by the real builder with no network, no credentials and no writes.
// Nothing in this file posts anything anywhere.
const test = require("node:test");
const assert = require("node:assert");
const {
  prepareDraft,
  validatePublish,
  saveDraft,
  loadDraft,
  listDrafts,
  deleteDraft,
  defaultBuying,
} = require("../lib/variationDrafts");
const { suggestGroup, isSellable, extractSetKey } = require("../lib/listingSuggest");
const { MARKETPLACES, variationCompatibility, SUPPORT_LABEL } = require("../lib/marketplaceVariations");
const {
  validateGroup,
  buildItemXml,
  previewGroupPost,
} = require("../lib/channels/ebayGroupListing");

// ---------------------------------------------------------------------------
// In-memory stand-in for the drafts route's Supabase adapter (same interface:
// find / upsert / listChildren / listShells / remove).
// ---------------------------------------------------------------------------
function fakeDb() {
  const rows = new Map();
  const byParent = (parentSku) =>
    [...rows.values()]
      .filter((r) => r.parent_sku === parentSku)
      .sort((a, b) => (a.variation_position ?? 0) - (b.variation_position ?? 0));
  return {
    rows,
    async find(sku) {
      return rows.get(sku) || null;
    },
    async upsert(row) {
      rows.set(row.sku, { ...(rows.get(row.sku) || {}), ...row });
      return row.sku;
    },
    async listChildren(parentSku) {
      return byParent(parentSku);
    },
    async listShells() {
      return [...rows.values()].filter((r) => r.listing_config && r.listing_config.kind);
    },
    async remove(sku) {
      rows.delete(sku);
      return sku;
    },
  };
}

const photo = (n) => `https://img.test/opt-${n}.jpg`;

function fiveOptions(overrides = {}) {
  const base = [
    ["Body Lotion", "lotion", 8.99, 4],
    ["Body Wash", "wash", 7.99, 6],
    ["Body Spray", "spray", 12.99, 2],
    ["Body Cream", "cream", 14.99, 3],
    ["Body Scrub", "scrub", 11.49, 5],
  ];
  return {
    parent: {
      title: "Bath & Body Works Vanilla Cashmere",
      description: "Pick your Vanilla Cashmere option below.",
      condition: "New",
      category_id: "118616",
    },
    variations: base.map(([name, slug, price, quantity], i) => ({
      name,
      price: String(price),
      quantity: String(quantity),
      image_urls: [photo(i + 1)],
      condition: "New",
      attributes: { scent: "Vanilla Cashmere" },
      ...overrides[name],
    })),
    buying: { multiPick: true, bundles: [2, 3], lotSwitch: true },
  };
}

// ---------------------------------------------------------------------------
// Buying options + draft validation
// ---------------------------------------------------------------------------

test("defaultBuying: pick one, no bundles, whole-lot switch offered", () => {
  assert.deepStrictEqual(defaultBuying(), { multiPick: false, bundles: [], lotSwitch: true });
});

test("prepareDraft: 5 options keep their own prices, quantities and photos; SKUs auto-made", () => {
  const prepared = prepareDraft(fiveOptions());
  assert.strictEqual(prepared.ok, true, prepared.errors.join("; "));
  assert.strictEqual(prepared.variations.length, 5);
  const prices = prepared.variations.map((v) => v.price);
  assert.deepStrictEqual(prices, ["8.99", "7.99", "12.99", "14.99", "11.49"]); // need not match
  assert.deepStrictEqual(prepared.variations.map((v) => v.quantity), [4, 6, 2, 3, 5]);
  prepared.variations.forEach((v) => {
    assert.ok(v.sku && v.sku.length >= 4, "each option gets its own SKU");
    assert.strictEqual(v.image_urls.length, 1, "each option keeps its own photo");
  });
  assert.strictEqual(new Set(prepared.variations.map((v) => v.sku)).size, 5, "SKUs are unique");
  // preset bundles: integers 2-10 only, deduped and sorted
  assert.deepStrictEqual(prepared.buying.bundles, [2, 3]);
  assert.strictEqual(prepared.buying.multiPick, true);
});

test("prepareDraft: bad bundles and duplicate SKUs are rejected or cleaned", () => {
  const dirty = fiveOptions();
  dirty.buying = { multiPick: "yes", bundles: [1, 2, 3, 11, "2", null] };
  const prepared = prepareDraft(dirty);
  assert.deepStrictEqual(prepared.buying.bundles, [2, 3], "only 2-10 kept, deduped, sorted");
  assert.strictEqual(prepared.buying.multiPick, false, "multiPick must be a real true");

  const dup = fiveOptions();
  dup.variations[0].sku = "dup-a";
  dup.variations[1].sku = "dup-a";
  const bad = prepareDraft(dup);
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("unique")), "duplicate option SKUs rejected");
});

test("validatePublish: a saved 5-option draft with matching stock passes", async () => {
  const prepared = prepareDraft(fiveOptions());
  const draft = { ...prepared, stockBySku: new Map(prepared.variations.map((v) => [v.sku, Number(v.quantity)])) };
  const result = validatePublish(draft);
  assert.deepStrictEqual(result.errors, []);
  assert.strictEqual(result.ok, true);
});

test("validatePublish: the oversell block stops listing more than stock on hand", () => {
  const prepared = prepareDraft(fiveOptions());
  // stock on hand: lotion has 4, spray only 1 (we are trying to list 2)
  const stock = new Map(prepared.variations.map((v) => [v.sku, Number(v.quantity)]));
  stock.set(prepared.variations[2].sku, 1);
  const result = validatePublish({ ...prepared, stockBySku: stock });
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes("only 1 in stock")), result.errors.join("; "));
});

test("validatePublish: needs 2+ switched-on options, unique names, real prices and photos", () => {
  const prepared = prepareDraft(fiveOptions());

  const oneActive = { ...prepared, variations: prepared.variations.map((v, i) => ({ ...v, active: i === 0 })) };
  assert.ok(validatePublish(oneActive).errors.some((e) => e.includes("switched on")));

  const dupeName = { ...prepared, variations: prepared.variations.map((v, i) => ({ ...v, name: i === 1 ? prepared.variations[0].name : v.name })) };
  assert.ok(validatePublish(dupeName).errors.some((e) => e.includes("used twice")));

  const free = { ...prepared, variations: prepared.variations.map((v) => ({ ...v, price: "0" })) };
  assert.ok(validatePublish(free).errors.some((e) => e.includes("price greater than 0")));

  const bare = { ...prepared, variations: prepared.variations.map((v) => ({ ...v, image_urls: [] })) };
  assert.ok(validatePublish(bare).errors.some((e) => e.includes("photo")));

  const noTitle = { ...prepared, parent: { ...prepared.parent, title: "  " } };
  assert.ok(validatePublish(noTitle).errors.some((e) => e.includes("title")));

  const zeroQty = { ...prepared, variations: prepared.variations.map((v, i) => (i === 0 ? { ...v, quantity: 0 } : v)) };
  assert.ok(validatePublish(zeroQty).errors.some((e) => e.includes("cannot go live")), "an active option with 0 stock cannot go live");
});

// ---------------------------------------------------------------------------
// Save / reopen / edit / delete (real rows through the same route adapter shape)
// ---------------------------------------------------------------------------

test("save + reopen: a 5-option draft round-trips with prices, stock, photos, attributes", async () => {
  const db = fakeDb();
  const input = fiveOptions();
  const saved = await saveDraft(db, input);
  assert.strictEqual(saved.options, 5);
  assert.ok(saved.parent_sku);

  const opened = await loadDraft(db, saved.parent_sku);
  assert.ok(opened, "the draft reopens");
  assert.strictEqual(opened.status, "draft");
  assert.strictEqual(opened.variations.length, 5);
  assert.deepStrictEqual(opened.variations.map((v) => v.price), ["8.99", "7.99", "12.99", "14.99", "11.49"]);
  assert.deepStrictEqual(opened.variations.map((v) => v.quantity), [4, 6, 2, 3, 5]);
  opened.variations.forEach((v, i) => {
    assert.strictEqual(v.image_urls[0], photo(i + 1), "each option keeps its own photo");
    assert.strictEqual(v.attributes.scent, "Vanilla Cashmere");
    assert.strictEqual(v.active, true);
  });
  assert.deepStrictEqual(opened.buying, { multiPick: true, bundles: [2, 3], lotSwitch: true });

  // The parent shell is a real row, held out of live stock, tagged as a variation draft.
  const parent = await db.find(saved.parent_sku);
  assert.strictEqual(parent.status, "draft");
  assert.strictEqual(parent.quantity, 0, "the shell itself holds no sellable stock");
  assert.strictEqual(parent.listing_config.kind, "variation");
  assert.strictEqual(parent.listing_config.buying.multiPick, true);

  const shells = await listDrafts(db, "tenant-x");
  assert.ok(shells.some((s) => s.parent_sku === saved.parent_sku && s.kind === "variation"));
});

test("edit: re-saving changes prices and quantities in place; reorder sticks", async () => {
  const db = fakeDb();
  const saved = await saveDraft(db, fiveOptions());

  const again = fiveOptions();
  again.parent.sku = saved.parent_sku;
  again.variations[0].price = "9.49";      // price edit
  again.variations[0].quantity = "1";      // quantity edit
  again.variations.reverse();              // reorder (scrub first)
  const resaved = await saveDraft(db, again);
  assert.strictEqual(resaved.parent_sku, saved.parent_sku, "same draft, not a second one");
  assert.strictEqual(db.rows.size, 6, "no duplicate rows created");

  const opened = await loadDraft(db, saved.parent_sku);
  assert.strictEqual(opened.variations[0].name, "Body Scrub", "reorder respected");
  assert.strictEqual(opened.variations.find((v) => v.name === "Body Lotion").price, "9.49");
  assert.strictEqual(opened.variations.find((v) => v.name === "Body Lotion").quantity, 1);
  // untouched options kept their values
  assert.strictEqual(opened.variations.find((v) => v.name === "Body Spray").price, "12.99");
});

test("delete: removes the shell and every option; refuses anything published", async () => {
  const db = fakeDb();
  const saved = await saveDraft(db, fiveOptions());

  const result = await deleteDraft(db, saved.parent_sku);
  assert.strictEqual(result.deleted, 6);
  assert.strictEqual(await db.find(saved.parent_sku), null);
  assert.strictEqual((await loadDraft(db, saved.parent_sku)), null);

  await assert.rejects(() => deleteDraft(db, "nope"), (err) => err.statusCode === 404);

  // A published row cannot be edited or deleted as a draft.
  const pub = fakeDb();
  const pubSaved = await saveDraft(pub, fiveOptions());
  const childSku = (await pub.listChildren(pubSaved.parent_sku))[0].sku;
  await pub.upsert({ sku: childSku, status: "active", listing_config: { kind: "variation" } });
  await assert.rejects(
    () => saveDraft(pub, { ...fiveOptions(), parent: { ...fiveOptions().parent, sku: pubSaved.parent_sku } }),
    (err) => err.statusCode === 409 && err.code === "already_published"
  );
  await assert.rejects(() => deleteDraft(pub, pubSaved.parent_sku), (err) => err.statusCode === 409);
});

// ---------------------------------------------------------------------------
// Solo vs group suggestion (works it out from real stock)
// ---------------------------------------------------------------------------

const cardRow = (sku, set, extra = {}) => ({
  sku,
  title: `${set} card`,
  price: 5,
  quantity: 2,
  image_url: null,
  status: "active",
  parent_sku: null,
  card_details: { set },
  ...extra,
});

test("suggestGroup: same set in stock → one group listing with exactly those items", () => {
  const me = cardRow("card-1", "2024 Topps Chrome");
  const sibling = cardRow("card-2", "2024 Topps Chrome");
  const otherSet = cardRow("card-3", "2023 Bowman Chrome");
  const out = suggestGroup(me, [sibling, otherSet]);
  assert.strictEqual(out.mode, "group");
  assert.strictEqual(out.siblings.length, 1);
  assert.strictEqual(out.siblings[0].sku, "card-2", "only the same set comes along");
  assert.match(out.reason, /same set/i);
});

test("suggestGroup: nothing else from the set in stock → solo", () => {
  const me = cardRow("card-1", "2024 Topps Chrome");
  const otherSet = cardRow("card-3", "2023 Bowman Chrome");
  const out = suggestGroup(me, [otherSet]);
  assert.strictEqual(out.mode, "solo");
  assert.strictEqual(out.siblings.length, 0);
  assert.match(out.reason, /no other in-stock item shares this set/i);
});

test("isSellable: excludes drafts, parents, sold-out and out-of-stock rows", () => {
  assert.strictEqual(isSellable(cardRow("a", "S")), true);
  assert.strictEqual(isSellable(cardRow("a", "S", { status: "draft" })), false, "drafts are not stock");
  assert.strictEqual(isSellable(cardRow("a", "S", { parent_sku: "shell-1" })), false, "options are not standalone items");
  assert.strictEqual(isSellable(cardRow("a", "S", { quantity: 0 })), false);
  assert.strictEqual(isSellable(cardRow("a", "S", { listing_config: { kind: "variation" } })), false);
});

test("extractSetKey: reads the set from card details or a title marker", () => {
  assert.strictEqual(extractSetKey(cardRow("a", "2024 Topps Chrome")).kind, "set");
  const toy = { title: "Transformers Generations Wave 1 Megatron", card_details: null, category: "Toys" };
  assert.ok(extractSetKey(toy), "a wave marker in the title is a set key");
});

// ---------------------------------------------------------------------------
// Marketplace compatibility (sourced — no invented API abilities)
// ---------------------------------------------------------------------------

test("marketplaces: every requested site is listed with a real support verdict + source", () => {
  const table = variationCompatibility();
  for (const id of ["ebay", "etsy", "poshmark", "mercari", "depop", "whatnot", "tiktok-shop", "amazon", "shopify", "woocommerce", "facebook", "instagram", "bonanza"]) {
    const entry = table.find((t) => t.id === id);
    assert.ok(entry, `missing marketplace row: ${id}`);
    assert.ok(["native", "separate-listings", "manual"].includes(entry.support), `${id}: bad verdict ${entry.support}`);
    assert.ok(entry.ours, `${id}: must state what OUR posting does there`);
    assert.ok(entry.note, `${id}: must explain`);
    if (entry.support !== "separate-listings") {
      assert.ok(/^https?:\/\//.test(entry.source), `${id}: platform-capability verdicts must cite a source URL`);
    }
    assert.ok(SUPPORT_LABEL[entry.support], `${id}: label exists`);
  }
  assert.strictEqual(table.find((t) => t.id === "ebay").support, "native", "eBay takes the parent with its options");
  assert.strictEqual(table.find((t) => t.id === "mercari").support, "manual", "no public US API — do not pretend");
  assert.strictEqual(table.find((t) => t.id === "poshmark").support, "manual", "no public API — do not pretend");
  assert.strictEqual(table.find((t) => t.id === "depop").support, "separate-listings", "one listing = one size there");
  assert.strictEqual(MARKETPLACES.length, table.length, "compat table covers the whole table");
});

// ---------------------------------------------------------------------------
// The real eBay builder handles the variation parent (dry-run only)
// ---------------------------------------------------------------------------

const variationPayload = () => ({
  mode: "choices",
  parent_sku: "vanilla-cashmere-ABC123",
  title: "Bath & Body Works Vanilla Cashmere — pick your option",
  description: "Choose your Vanilla Cashmere option below.",
  condition: "New",
  category_id: "118616",
  items: [
    { sku: "vanilla-cashmere-ABC123-lotion", title: "Body Lotion", price: 8.99, quantity: 4, image_url: photo(1) },
    { sku: "vanilla-cashmere-ABC123-wash", title: "Body Wash", price: 7.99, quantity: 6, image_url: photo(2) },
    { sku: "vanilla-cashmere-ABC123-spray", title: "Body Spray", price: 12.99, quantity: 2, image_url: photo(3) },
    { sku: "vanilla-cashmere-ABC123-cream", title: "Body Cream", price: 14.99, quantity: 3, image_url: photo(4) },
    { sku: "vanilla-cashmere-ABC123-scrub", title: "Body Scrub", price: 11.49, quantity: 5, image_url: photo(5) },
  ],
});

test("validateGroup + buildItemXml: 5 options become 5 variations, each with its own price, stock and photo", () => {
  const { ok, errors, normalized } = validateGroup(variationPayload());
  assert.deepStrictEqual(errors, []);
  assert.ok(ok);
  assert.strictEqual(normalized.condition_id, 1000);

  const xml = buildItemXml(normalized, {
    fulfillment_policy_id: "F-1", payment_policy_id: "P-1", return_policy_id: "R-1",
  }, { item_location: "New Bedford, MA", postal_code: "02740", country: "US" });

  assert.strictEqual((xml.match(/<Variation>/g) || []).length, 5, "one variation per option");
  // own price + own stock per option — prices need not match
  assert.match(xml, /<SKU>vanilla-cashmere-ABC123-lotion<\/SKU><StartPrice>8\.99<\/StartPrice><Quantity>4<\/Quantity>/);
  assert.match(xml, /<SKU>vanilla-cashmere-ABC123-spray<\/SKU><StartPrice>12\.99<\/StartPrice><Quantity>2<\/Quantity>/);
  assert.match(xml, /<SKU>vanilla-cashmere-ABC123-scrub<\/SKU><StartPrice>11\.49<\/StartPrice><Quantity>5<\/Quantity>/);
  // all five buyer-facing option names
  for (const name of ["Body Lotion", "Body Wash", "Body Spray", "Body Cream", "Body Scrub"]) {
    assert.ok(xml.includes(`<Value>${name}</Value>`), `missing option ${name}`);
  }
  // each option's own photo reaches its variation picture set
  assert.strictEqual((xml.match(/<VariationSpecificPictureSet>/g) || []).length, 5);
  // a variation listing must NOT carry a listing-level Quantity
  assert.ok(!/<Quantity>[0-9]+<\/Quantity><\/Item>/.test(xml));
  assert.match(xml, /<ShippingProfileID>F-1<\/ShippingProfileID>/);
});

test("previewGroupPost: dry-run plan for the variation parent — nothing posted", () => {
  const { normalized } = validateGroup(variationPayload());
  const preview = previewGroupPost(normalized, {});
  assert.strictEqual(preview.dry_run, true);
  assert.strictEqual(preview.published, false, "a preview never posts");
  assert.strictEqual(preview.plan.item_count, 5);
  assert.strictEqual(preview.plan.mode, "choices");
  assert.strictEqual(preview.plan.title, "Bath & Body Works Vanilla Cashmere — pick your option");
  assert.strictEqual(preview.plan.choices.length, 5);
  preview.plan.choices.forEach((item) => {
    assert.ok(item.sku && item.price != null && Number.isInteger(item.quantity), "each option priced and counted");
  });
  assert.ok(preview.payloads.add_fixed_price_item.includes("<Variations>"));
  assert.ok(preview.would_call.some((c) => c.includes("AddFixedPriceItem")));
});

test("previewGroupPost: a lot option (whole set at one price) still works for variation stock", () => {
  const lotish = {
    mode: "lot",
    title: "Vanilla Cashmere — the whole set",
    description: "All five options together.",
    condition: "New",
    category_id: "118616",
    lot_price: 44.99,
    items: variationPayload().items.map((i) => ({ sku: i.sku, title: i.title, quantity: i.quantity, image_url: i.image_url })),
  };
  const { normalized } = validateGroup(lotish);
  const preview = previewGroupPost(normalized, {});
  assert.strictEqual(preview.plan.mode, "lot");
  assert.strictEqual(preview.plan.lot.price, "44.99");
  assert.strictEqual(preview.plan.lot.quantity, 2, "scarcest option caps the lot count");
  const xml = buildItemXml(normalized, {}, {});
  assert.ok(!xml.includes("<Variations>"), "a lot is one listing without options");
});
