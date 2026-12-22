// The 15-minute sync: new eBay listings get saved, and the Etsy/TikTok sales checks can really
// start. Everything is fake: no network, no database, no selling site.
const test = require("node:test");
const assert = require("node:assert");
const { planNewListings, newListingsStep } = require("../lib/ebayNewListings");
const { etsySalesStep, tiktokSalesStep } = require("./inventory-count-sync");
const { EtsyConnector, TikTokShopConnector } = require("../lib/channels/apiConnectors");

const listing = (id, extra = {}) => ({ sku: `ebay-${id}`, title: `Item ${id}`, quantity: 1, price: 19.99, ebayListingId: String(id), variations: [], ...extra });
const saved = (id, extra = {}) => ({ sku: `ebay-${id}`, title: `Item ${id}`, quantity: 1, status: "active", ebay_listing_id: String(id), ...extra });

function fakeService(fail = {}) {
  const calls = [];
  return {
    calls,
    async syncEbayProducts(tenantId, items) {
      calls.push({ tenantId, skus: items.map((i) => i.sku) });
      const error = fail[items[0].sku];
      return error ? { created: 0, updated: 0, errors: [{ sku: items[0].sku, error }] } : { created: 1, updated: 0, errors: [] };
    },
  };
}

test("only listings BossListers has never saved are picked", () => {
  const plan = planNewListings({ listings: [listing(1), listing(2)], products: [saved(1, { quantity: 0, status: "ended" })] });
  assert.deepStrictEqual(plan.add.map((l) => l.sku), ["ebay-2"]);
  assert.deepStrictEqual(plan.held, []);
});

test("a listing that may already be saved under another row is held, not added twice", () => {
  const products = [
    { sku: "IN-1", title: "Grinch  Ornaments", status: "draft", ebay_listing_id: null },
    { sku: "MY-SKU", title: "Something else", status: "active", ebay_listing_id: null },
  ];
  const plan = planNewListings({ listings: [listing(5, { title: "grinch ornaments" }), listing(6, { sku: "MY-SKU" })], products });
  assert.deepStrictEqual(plan.add, []);
  assert.deepStrictEqual(plan.held.map((h) => h.sku), ["ebay-5", "MY-SKU"]);
});

test("an ended row with the same title does not block a relisted item", () => {
  const plan = planNewListings({ listings: [listing(7, { title: "Shorts" })], products: [{ sku: "OLD", title: "Shorts", status: "ended", ebay_listing_id: null }] });
  assert.deepStrictEqual(plan.add.map((l) => l.sku), ["ebay-7"]);
});

test("a listing with choices or a bad count is held, never guessed", () => {
  const plan = planNewListings({ listings: [listing(8, { variations: [{ sku: "a", quantity: 1 }] }), listing(9, { quantity: NaN })], products: [] });
  assert.deepStrictEqual(plan.add, []);
  assert.strictEqual(plan.held.length, 2);
});

test("the step saves each new listing once and reports a failure without stopping", async () => {
  const service = fakeService({ "ebay-2": "database said no" });
  const out = await newListingsStep({ tenantId: "t", listings: [listing(1), listing(2), listing(3)], products: [saved(1)], blocked: null, deps: { service } });
  assert.deepStrictEqual(out.added.map((a) => a.sku), ["ebay-3"]);
  assert.deepStrictEqual(out.failed, [{ sku: "ebay-2", reason: "database said no" }]);
  assert.deepStrictEqual(service.calls.map((c) => c.skus), [["ebay-2"], ["ebay-3"]]);
});

test("a blocked run adds nothing", async () => {
  const service = fakeService();
  const out = await newListingsStep({ tenantId: "t", listings: [listing(1)], products: [], blocked: "looks like a bad read", deps: { service } });
  assert.strictEqual(out, null);
  assert.strictEqual(service.calls.length, 0);
});

test("Etsy sales check builds the real connector (it was never loaded before)", async (t) => {
  const old = process.env.ETSY_KEYSTRING;
  process.env.ETSY_KEYSTRING = "test";
  t.after(() => { if (old === undefined) delete process.env.ETSY_KEYSTRING; else process.env.ETSY_KEYSTRING = old; });
  t.mock.method(EtsyConnector.prototype, "listReceipts", async () => []);
  const out = await etsySalesStep({ tenantId: "t", products: [], config: { etsySalesLowerStock: true }, deps: { state: { seen: [] }, changeDb: async () => ({ ok: true }) } });
  assert.deepStrictEqual(out.sales.failed, []);
});

test("TikTok sales check signs in as the tenant and reads that tenant's shop", async (t) => {
  const old = process.env.TIKTOK_SHOP_APP_KEY;
  process.env.TIKTOK_SHOP_APP_KEY = "test";
  t.after(() => { if (old === undefined) delete process.env.TIKTOK_SHOP_APP_KEY; else process.env.TIKTOK_SHOP_APP_KEY = old; });
  const tenants = [];
  const calls = [];
  t.mock.method(TikTokShopConnector.prototype, "_getAccessToken", async (tenantId) => { tenants.push(tenantId); return { token: "fake" }; });
  t.mock.method(TikTokShopConnector.prototype, "getShopCipher", async () => "cipher-1");
  t.mock.method(TikTokShopConnector, "_call", async (method, path, opts) => { calls.push({ path, cipher: opts.query.shop_cipher, token: opts.accessToken }); return { orders: [] }; });
  const out = await tiktokSalesStep({ tenantId: "tenant-9", products: [], config: { tiktokSalesLowerStock: true }, deps: { state: { seen: [], since: 5 }, changeDb: async () => ({ ok: true }) } });
  assert.deepStrictEqual(out.sales.failed, []);
  assert.deepStrictEqual(tenants, ["tenant-9"]);
  assert.deepStrictEqual(calls, [{ path: "/order/202309/orders/search", cipher: "cipher-1", token: "fake" }]);
});
