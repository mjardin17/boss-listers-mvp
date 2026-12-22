"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { completeListing } = require("../lib/buddy/photo");
const { STEP_ORDER } = require("../lib/morningRun");

const draft = {
  sku: "ITEM-1",
  title: "Red Wool Scarf",
  description: "Soft red scarf, visible weave.",
  price: 0,
  quantity: 1,
  condition: "Used",
  category: "Clothing",
};

test("photo draft prices from sold comps and holds the margin floor above them", () => {
  const listing = completeListing({
    draft,
    fields: { brand: "Norlender", color: "Red", size: "One size" },
    comps: { median: 22, count: 5, provider: "ebay-sold-api" },
    marginPct: 25,
    cost: 6,
  });
  assert.equal(listing.median, 22);
  assert.equal(listing.compsCount, 5);
  assert.equal(listing.floor != null && listing.floor < 22, true);
  assert.equal(listing.price, 22);
  assert.match(listing.reason, /5 sold comps, median \$22\.00/);
  assert.match(listing.reason, /Margin floor \$19\.36 at 25% holds/);
  assert.deepEqual(listing.crossListInput, {
    title: "Red Wool Scarf",
    description: "Soft red scarf, visible weave.",
    category: "Clothing",
    condition: "Used",
    brand: "Norlender",
    keyDetails: ["Brand: Norlender", "Color: Red", "Size: One size"],
  });
});

test("a weak comps median is raised to the floor, never below it", () => {
  const listing = completeListing({
    draft,
    fields: {},
    comps: { median: 12, count: 3 },
    marginPct: 25,
    cost: 6,
  });
  assert.equal(listing.price, listing.floor);
  assert.ok(listing.price > 12);
  assert.match(listing.reason, /price set at the 25% margin floor/);
});

test("no comps plus a known cost prices at the floor instead of inventing", () => {
  const listing = completeListing({ draft, fields: {}, comps: null, marginPct: 25, cost: 6 });
  assert.equal(listing.price, listing.floor);
  assert.ok(listing.price > 0);
  assert.match(listing.reason, /no verified sold comps/i);
  assert.match(listing.reason, /margin floor/);
});

test("no comps and no cost means no price and no invention", () => {
  const listing = completeListing({ draft, fields: {}, comps: null, marginPct: 25, cost: null });
  assert.equal(listing.price, null);
  assert.match(listing.reason, /will not invent a price/);
  assert.match(listing.reason, /Add what the item cost you/);
});

test("a configured margin with no cost asks for cost but still shows the comps median", () => {
  const listing = completeListing({
    draft,
    fields: {},
    comps: { median: 18, count: 2 },
    marginPct: 25,
    cost: null,
  });
  assert.equal(listing.price, 18);
  assert.equal(listing.floor, null);
  assert.match(listing.reason, /Add what the item cost you/);
});

test("without a saved margin the comps median is used and the card says no floor applied", () => {
  const listing = completeListing({
    draft,
    fields: {},
    comps: { median: 18.4, count: 4 },
    marginPct: null,
    cost: 6,
  });
  assert.equal(listing.price, 18.4);
  assert.equal(listing.floor, null);
  assert.match(listing.reason, /No saved margin, so no floor was applied/);
});

test("comps may report a range midpoint and zero comps count is handled", () => {
  const listing = completeListing({
    draft,
    fields: {},
    comps: { range: { midpoint: 31.25 }, count: 0 },
    marginPct: 25,
    cost: 6,
  });
  assert.equal(listing.median, 31.25);
  assert.equal(listing.compsCount, 0);
  const none = completeListing({
    draft,
    fields: {},
    comps: { count: 0, range: { midpoint: 0 } },
    marginPct: 25,
    cost: 6,
  });
  assert.equal(none.price, none.floor);
});

test("the photo listing step order exists and the pricing step runs first", () => {
  assert.ok(STEP_ORDER.indexOf("relist_price_drop") < STEP_ORDER.indexOf("shipping_saver"));
  assert.ok(STEP_ORDER.indexOf("buyer_replies") < STEP_ORDER.indexOf("bundle_offers"));
  assert.ok(STEP_ORDER.indexOf("bundle_offers") < STEP_ORDER.indexOf("repeat_buyers"));
});
