const test = require("node:test");
const assert = require("node:assert");
const gv = require("../lib/googleVisibility");

const listing = { site: "ebay", listingId: "326147901116", title: "Pokemon TCG Crown Zenith Oddish 001/159", price: 4.99, imageUrl: "https://i.ebayimg.com/a.jpg", url: "https://www.ebay.com/itm/326147901116" };

function fakeFetch(byEngine) {
  return async (url) => {
    const engine = new URL(url).searchParams.get("engines");
    const value = byEngine[engine];
    if (value instanceof Error) return { ok: true, json: async () => ({ results: [], unresponsive_engines: [[engine, value.message]] }) };
    return { ok: true, json: async () => ({ results: value || [], unresponsive_engines: [] }) };
  };
}

test("listing ids are read from eBay and Etsy links", () => {
  assert.strictEqual(gv.listingIdFromUrl("https://www.ebay.com/itm/326147901116"), "326147901116");
  assert.strictEqual(gv.listingIdFromUrl("https://www.ebay.com/itm/Some-Title/326147901116?hash=1"), "326147901116");
  assert.strictEqual(gv.listingIdFromUrl("https://www.etsy.com/listing/123456/tote"), "123456");
  assert.strictEqual(gv.listingIdFromUrl("https://www.ebay.com/shop/oddish"), null);
});

test("prices are read from Google snippets", () => {
  assert.strictEqual(gv.priceFromText("Buy it now US $4.99 free shipping"), 4.99);
  assert.strictEqual(gv.priceFromText("$1,250.00 or best offer"), 1250);
  assert.strictEqual(gv.priceFromText("no price here"), null);
});

test("a listing found in Search and Images with the right price has no flags", async () => {
  const fetchImpl = fakeFetch({
    "google cse": [{ title: "Other", url: "https://www.ebay.com/itm/111111111" }, { title: "Oddish | eBay", url: listing.url, content: "US $4.99" }],
    "google cse images": [{ title: "Oddish", url: listing.url, img_src: "https://i.ebayimg.com/g.jpg" }],
  });
  const r = await gv.checkListing(listing, { fetchImpl });
  assert.strictEqual(r.google.web.found, true);
  assert.strictEqual(r.google.web.rank, 2);
  assert.strictEqual(r.google.images.image, "https://i.ebayimg.com/g.jpg");
  assert.strictEqual(r.google.shopping.status, "not_checked");
  assert.deepStrictEqual(r.flags, []);
});

test("a listing Google does not show is flagged as missing", async () => {
  const r = await gv.checkListing(listing, { fetchImpl: fakeFetch({}) });
  assert.deepStrictEqual(r.flags, ["Not found in Google Search", "Photo not found in Google Images"]);
  assert.strictEqual(gv.summarize([r]).missing, 1);
});

test("a different price on Google and a missing photo are flagged", async () => {
  const fetchImpl = fakeFetch({ "google cse": [{ title: "Oddish", url: listing.url, content: "$9.99" }], "google cse images": [{ url: listing.url }] });
  const r = await gv.checkListing({ ...listing, imageUrl: null }, { fetchImpl });
  assert.deepStrictEqual(r.flags, ["The listing has no photo", "Google shows $9.99 but the listing is $4.99"]);
  assert.strictEqual(gv.summarize([r]).priceWrong, 1);
});

test("when Google blocks both searches it says so instead of calling the item missing", async () => {
  const blocked = new Error("access denied");
  const r = await gv.checkListing(listing, { fetchImpl: fakeFetch({ "google cse": blocked, "google cse images": blocked }) });
  assert.deepStrictEqual(r.flags, ["Google could not be checked this time"]);
  const s = gv.summarize([r]);
  assert.strictEqual(s.missing, 0);
  assert.strictEqual(s.errors, 1);
});

test("each run checks never-checked items first and drops ended listings", () => {
  const a = { site: "ebay", listingId: "1" }, b = { site: "ebay", listingId: "2" }, c = { site: "ebay", listingId: "3" };
  const prev = [{ site: "ebay", listingId: "1", checkedAt: "2026-12-01T00:00:00Z" }, { site: "ebay", listingId: "9", checkedAt: "2026-12-01T00:00:00Z" }];
  assert.deepStrictEqual(gv.pickBatch([a, b, c], prev, 2).map((x) => x.listingId), ["2", "3"]);
  const merged = gv.mergeResults(prev, [{ site: "ebay", listingId: "2", checkedAt: "x" }], new Set(["ebay:1", "ebay:2"]));
  assert.deepStrictEqual(merged.map((x) => x.listingId).sort(), ["1", "2"]);
});
