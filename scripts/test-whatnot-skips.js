const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const whatnotSync = require("../lib/whatnotSync");

// data/ is gitignored, so the taxonomy file may not exist in a fresh clone.
// Load it defensively and build the category id set from the categories themselves,
// matching the approach in lib/whatnotSync.js (loadTaxonomy / categoryIdExists).
let taxonomy = { categories: [] };
try {
  taxonomy = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "whatnot-taxonomy.json"), "utf8"));
} catch {
  // file absent: no categories available; taxonomy-dependent tests below are skipped
}
const categoryIdSet = new Set((taxonomy.categories || []).map((c) => String(c.id)));

test("every taxonomy category id exists and is unique", () => {
  const ids = (taxonomy.categories || []).map((c) => Number(c.id));
  assert.equal(ids.length, new Set(ids).size, "duplicate category ids");
});

// ---- CATEGORY MAPPING TESTS (the 11 previously-skipped categories) ----
test("notebooks & binders map to Other Home & Garden [629]", () => {
  assert.equal(whatnotSync.categoryFor("College Ruled Notebooks", "Home & Garden > School Supplies > Notebooks & Binders"), "629");
});

test("golf clubs map to Golf Clubs [1180]", () => {
  assert.equal(whatnotSync.categoryFor("Men's Golf Clubs Set", "Sporting Goods > Golf > Golf Clubs & Equipment > Golf Clubs"), "1180");
});

test("mouthwash maps to Other Beauty [620]", () => {
  assert.equal(whatnotSync.categoryFor("Mouthwash 16 oz", "Health & Beauty > Oral Care > Mouthwash"), "620");
});

test("flasks map to Kitchen & Dining [624]", () => {
  assert.equal(whatnotSync.categoryFor("Stainless Steel Flask", "Home & Garden > Kitchen, Dining & Bar > Bar Tools & Accessories > Flasks"), "624");
});

test("disney figurine maps to Other Disneyana [310]", () => {
  assert.equal(whatnotSync.categoryFor("Vintage Disney Figurine", "Collectibles > Disneyana > Contemporary > Figurines > Other Contemp Disney Figurines"), "310");
});

test("toothbrushes map to Other Beauty [620]", () => {
  assert.equal(whatnotSync.categoryFor("Standard Toothbrush 2-pack", "Health & Beauty > Oral Care > Standard Toothbrushes"), "620");
});

test("feminine care maps to Other Beauty [620]", () => {
  assert.equal(whatnotSync.categoryFor("Feminine Care Multipack", "Health & Beauty > Health Care > Feminine Care > Other Feminine Care"), "620");
});

test("generic fallback: Health & Beauty -> Other Beauty [620]", () => {
  if ((taxonomy.categories || []).length === 0) return; // taxonomy file absent (data/ is gitignored)
  assert.equal(whatnotSync.categoryFor("Health Supplement", "Health & Beauty > Vitamins > Supplements"), "620");
});

test("generic fallback: Home & Garden -> Other Home & Garden [629]", () => {
  if ((taxonomy.categories || []).length === 0) return; // taxonomy file absent (data/ is gitignored)
  assert.equal(whatnotSync.categoryFor("Garden Hose", "Home & Garden > Outdoor > Watering"), "629");
});

test("generic fallback: Collectibles -> Other Disneyana [310]", () => {
  if ((taxonomy.categories || []).length === 0) return; // taxonomy file absent (data/ is gitignored)
  assert.equal(whatnotSync.categoryFor("Vintage Collectible", "Collectibles > Advertising > Other"), "310");
});

test("generic fallback: Sporting Goods -> Golf Clubs [1180]", () => {
  if ((taxonomy.categories || []).length === 0) return; // taxonomy file absent (data/ is gitignored)
  assert.equal(whatnotSync.categoryFor("Tennis Racket", "Sporting Goods > Tennis > Racquets"), "1180");
});

test("unknown category returns null (no fallback invented)", () => {
  assert.equal(whatnotSync.categoryFor("Weird Item", "Unknown Category > Sub > Item"), null);
});

test("category id exists in taxonomy for all mapped rules", () => {
  if ((taxonomy.categories || []).length === 0) {
    // taxonomy file absent (data/ is gitignored); nothing to verify against
    return;
  }
  const allMappedIds = ["629", "1180", "620", "624", "310", "14"];
  const set = categoryIdSet;
  for (const id of allMappedIds) {
    assert.ok(set.has(id), `category id ${id} not in taxonomy`);
  }
});

// ---- DEFAULT WEIGHT TESTS ----
const { defaultWeightFor } = require("../lib/whatnotWeightDefaults");

test("default weight returns per-category value", () => {
  assert.equal(defaultWeightFor("620"), 4); // Other Beauty
  assert.equal(defaultWeightFor("1180"), 24); // Golf Clubs
  assert.equal(defaultWeightFor("624"), 12); // Kitchen & Dining
});

test("default weight falls back to 6 ounces for unknown category", () => {
  assert.equal(defaultWeightFor("9999"), 6);
});

test("default weight falls back to 6 ounces for null category", () => {
  assert.equal(defaultWeightFor(null), 6);
});

// ---- CREATE MISSING ITEMS: missing weight uses default + flagged ----
test("missing weight item gets default weight and weightEstimated flag (dry run)", async () => {
  const created = [];
  const skipped = [];
  const failed = [];
  const whatnot = {
    createListing: async () => ({ listingId: "wn-1", url: "https://whatnot.example/1" }),
    request: async () => ({ json: { data: [], next_cursor: null } }),
  };
  const syncState = { items: {}, skipped: [] };
  const listings = [
    {
      ebayListingId: "2001",
      sku: "ebay-2001",
      title: "Bleach London Shampoo & Conditioner Set",
      price: 15,
      quantity: 2,
      imageUrls: ["https://x.supabase.co/photo1.jpg"],
    },
  ];
  const getItem = async (id) => ({
    Title: "Bleach London Shampoo & Conditioner Set",
    Description: "A shampoo and conditioner set.",
    PrimaryCategory: { CategoryName: "Health & Beauty > Oral Care > Mouthwash" },
    ShippingPackageDetails: {}, // no weight
  });

  const result = await whatnotSync.createMissingWhatnotItems({
    whatnot,
    syncState,
    listings,
    getItem,
    live: false,
    saveSync: () => {},
    logChange: () => {},
  });

  assert.equal(result.created.length, 1);
  assert.equal(result.created[0].ounces, 4); // default for Other Beauty
  assert.equal(result.created[0].weightEstimated, true);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.failed.length, 0);
});

test("item with real weight is not flagged weightEstimated", async () => {
  const whatnot = {
    createListing: async () => ({ listingId: "wn-2", url: "https://whatnot.example/2" }),
    request: async () => ({ json: { data: [], next_cursor: null } }),
  };
  const syncState = { items: {}, skipped: [] };
  const listings = [
    {
      ebayListingId: "3002",
      sku: "ebay-3002",
      title: "Men's Golf Clubs Set",
      price: 100,
      quantity: 1,
      imageUrls: ["https://x.supabase.co/photo2.jpg"],
    },
  ];
  const getItem = async (id) => ({
    Title: "Men's Golf Clubs Set",
    Description: "Golf clubs.",
    PrimaryCategory: { CategoryName: "Sporting Goods > Golf > Golf Clubs & Equipment > Golf Clubs" },
    ShippingPackageDetails: { WeightMajor: { "#text": "3" }, WeightMinor: { "#text": "8" } }, // 56 oz
  });

  const result = await whatnotSync.createMissingWhatnotItems({
    whatnot,
    syncState,
    listings,
    getItem,
    live: false,
    saveSync: () => {},
    logChange: () => {},
  });

  assert.equal(result.created.length, 1);
  assert.equal(result.created[0].ounces, 56); // real weight: 3*16 + 8 = 56
  assert.equal(result.created[0].weightEstimated, false);
});

// ---- DIGITAL ITEMS STAY SKIPPED ----
test("digital ebook stays skipped", async () => {
  const whatnot = {
    createListing: async () => ({ listingId: "wn-3", url: "https://whatnot.example/3" }),
    request: async () => ({ json: { data: [], next_cursor: null } }),
  };
  const syncState = { items: {}, skipped: [] };
  const listings = [
    {
      ebayListingId: "1001",
      sku: "ebay-1001",
      title: "Digital Marketing Ebook",
      price: 9,
      quantity: 1,
      imageUrls: ["https://x.supabase.co/photo3.jpg"],
    },
  ];
  const getItem = async (id) => ({
    Title: "Digital Marketing Ebook",
    Description: "A PDF ebook.",
    PrimaryCategory: { CategoryName: "Computers > Ebooks" },
    ShippingPackageDetails: { WeightMajor: { "#text": "0" }, WeightMinor: { "#text": "1" } },
  });

  const result = await whatnotSync.createMissingWhatnotItems({
    whatnot,
    syncState,
    listings,
    getItem,
    digitalSkus: ["ebay-1001"],
    live: false,
    saveSync: () => {},
    logChange: () => {},
  });

  assert.equal(result.created.length, 0);
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0].reason, /digital item/);
});

// ---- CHARIZARD STILL BLOCKED ----
test("Base Set 2 Charizard 4/130 is blocked from creation", async () => {
  const whatnot = {
    createListing: async () => ({ listingId: "wn-4", url: "https://whatnot.example/4" }),
    request: async () => ({ json: { data: [], next_cursor: null } }),
  };
  const syncState = { items: {}, skipped: [] };
  const listings = [
    {
      ebayListingId: "charizard-1",
      sku: "ebay-charizard-1",
      title: "Base Set 2 Charizard 4/130",
      price: 500,
      quantity: 1,
      imageUrls: ["https://x.supabase.co/photo4.jpg"],
    },
  ];
  const getItem = async (id) => ({
    Title: "Base Set 2 Charizard 4/130",
    Description: "A Pokemon card.",
    PrimaryCategory: { CategoryName: "Collectibles > Card Games > Pokemon" },
    ShippingPackageDetails: { WeightMajor: { "#text": "1" }, WeightMinor: { "#text": "0" } },
  });

  const result = await whatnotSync.createMissingWhatnotItems({
    whatnot,
    syncState,
    listings,
    getItem,
    live: false,
    saveSync: () => {},
    logChange: () => {},
  });

  assert.equal(result.created.length, 0);
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0].reason, /blocked/);
});
