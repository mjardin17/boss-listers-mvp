const test = require("node:test");
const assert = require("node:assert");
const { buildGoogleMerchantFeed, GOOGLE_COLUMNS } = require("../lib/googleMerchantFeed");
const { partitionCatalog, productPageUrl, storeOrigin } = require("../lib/catalogItems");

const item = (over) => ({
  sku: "ebay-1",
  slug: "blue-toy-car-1",
  title: "Blue toy car",
  description: null,
  price: "19.99",
  image_url: "https://i.ebayimg.com/a.jpg",
  condition: "New",
  available: 2,
  category: "Toys",
  shipping_cost: 4.5,
  ...over,
});
const opts = { productUrl: (p) => `https://shop.example.com/item/${p.slug}`, brand: "Jardins Outpost" };
const rows = (csv) => csv.trim().split("\n").slice(1);

test("one line per item, in the columns Merchant Center asks for", () => {
  const out = buildGoogleMerchantFeed([item()], opts);
  assert.strictEqual(out.csv.split("\n")[0], GOOGLE_COLUMNS.join(","));
  assert.strictEqual(rows(out.csv)[0], "ebay-1,Blue toy car,Blue toy car,https://shop.example.com/item/blue-toy-car-1,https://i.ebayimg.com/a.jpg,in_stock,19.99 USD,new,Jardins Outpost,no,Toys,US:::4.50 USD,,,,");
  assert.deepStrictEqual(out.skipped, []);
});

test("sold out items stay in the feed as out_of_stock", () => {
  assert.match(rows(buildGoogleMerchantFeed([item({ available: 0 })], opts).csv)[0], /,out_of_stock,/);
});

test("a link to eBay is left out of the file", () => {
  const out = buildGoogleMerchantFeed([item()], { ...opts, productUrl: () => "https://www.ebay.com/itm/123" });
  assert.strictEqual(out.included, 0);
  assert.match(out.skipped[0].why, /own website/);
  const http = buildGoogleMerchantFeed([item()], { ...opts, productUrl: () => "http://shop.example.com/x" });
  assert.match(http.skipped[0].why, /https/);
});

test("missing facts are skipped and never filled in", () => {
  const out = buildGoogleMerchantFeed([
    item(),
    item({ sku: "no-photo", image_url: "" }),
    item({ sku: "no-price", price: 0 }),
    item({ sku: "odd-condition", condition: "Unknown" }),
    item({ sku: "no-title", title: " " }),
    item({ sku: "jeans", title: "Levi 501 jeans", category: "Jeans" }),
  ], opts);
  assert.strictEqual(rows(out.csv).length, 1);
  assert.deepStrictEqual(out.skipped.map((row) => row.sku), ["no-photo", "no-price", "odd-condition", "no-title", "jeans"]);
  assert.match(out.skipped.find((row) => row.sku === "jeans").why, /color, size, gender, and age group/);
  assert.match(out.skipped.find((row) => row.sku === "odd-condition").why, /not new, used or refurbished/);
});

test("apparel facts already on the listing are copied, and a free shipping type is a recorded zero", () => {
  const out = buildGoogleMerchantFeed([item({
    sku: "jeans-full",
    title: "Levi 501 jeans",
    category: "Jeans",
    condition: "Used",
    shipping_type: "free",
    shipping_cost: null,
    color: "Indigo",
    size: "32x30",
    gender: "male",
    age_group: "adult",
  })], opts);
  const line = rows(out.csv)[0];
  assert.match(line, /,used,Jardins Outpost,no,Jeans,US:::0\.00 USD,Indigo,32x30,male,adult$/);
  assert.strictEqual(out.skipped.length, 0);
});

test("commas and formulas cannot break the file or run as a spreadsheet formula", () => {
  const out = buildGoogleMerchantFeed([item({ title: 'Car, "fast" one\nred' })], opts);
  assert.ok(rows(out.csv)[0].includes('"Car, ""fast"" one red"'));
  const formula = buildGoogleMerchantFeed([item({ title: "=SUM(A1)" })], opts);
  assert.ok(rows(formula.csv)[0].startsWith("ebay-1,'=SUM(A1)"));
});

test("brand is required so the route cannot emit a blank manufacturer by accident", () => {
  assert.throws(() => buildGoogleMerchantFeed([item()], { ...opts, brand: " " }), /brand/);
});

test("catalog rows without a product page are skipped, and the store origin stays https", () => {
  const parted = partitionCatalog([
    { sku: "a", status: "active", slug: "hat", title: "Hat", price: 5, quantity: 1 },
    { sku: "b", status: "active", title: "No slug", price: 5, quantity: 1 },
    { sku: "c", status: "ended", slug: "old", title: "Old", price: 5, quantity: 1 },
  ]);
  assert.deepStrictEqual(parted.products.map((row) => row.sku), ["a"]);
  assert.deepStrictEqual(parted.skipped, [{ sku: "b", why: "no product page" }]);
  assert.strictEqual(parted.omittedInactive, 1);
  assert.strictEqual(productPageUrl(parted.products[0], "https://shop.example.com"), "https://shop.example.com/product/hat");
  assert.strictEqual(storeOrigin({ STORE_PUBLIC_URL: "http://insecure.example" }), "https://jardinsoutpost.pages.dev");
  assert.strictEqual(storeOrigin({ STORE_PUBLIC_URL: "https://jardinsoutpost.pages.dev/shop" }), "https://jardinsoutpost.pages.dev");
});
