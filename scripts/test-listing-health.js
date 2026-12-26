"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { connectionSummary } = require("../lib/connectionKeeperAlerts");
const { inventory, leakScan, economics, crossGaps } = require("../lib/buddy/listingHealth");
const { loadTraffic, proposeGaps, confirmGap } = require("../lib/buddy/listingReview");
const { loadTsModule } = require("./helpers/load-ts");
const { buildCrossListDrafts } = loadTsModule("lib/crossListEngine/adaptListing.ts");
const { runTool } = loadTsModule("lib/buddy/tools.ts");
const now = Date.parse("2026-12-12T11:00:00Z");
const p = {
  id: "1",
  sku: "CARD",
  title: "Blue collector card",
  category: "Trading cards",
  price: 25,
  cost: 5,
  status: "active",
  quantity: 2,
  reserved_quantity: 1,
  image_url: "https://fixture.test/card.jpg",
  updated_at: "2026-12-11",
};
const listing = {
  product_id: p.id,
  listing_id: "123456789",
  marketplace: "ebay",
  status: "active",
  created_at: "2026-10-01",
  views_as_of: "2026-12-12",
  listed_price: 25,
};

test("Shelfline maps each status and only exposes fixed reconnect paths and safe snapshot fields", () => {
  const rows = [
    ["ebay", "missing_scope"],
    ["social-pinterest", "expiring_soon"],
    ["amazon", "ok"],
    ["stripe", "missing_key"],
    ["etsy", "expired"],
    ["https://bad.test", "ok"],
  ].map(([id, status]) => ({
    id,
    status,
    checked_at: "2026-12-12T10:00:00Z",
    detail: "SECRET",
    label: "SECRET",
    reconnectUrl: "https://bad.test",
  }));
  const feed = connectionSummary(rows, { APP_URL: "https://boss.test/anything" });
  assert.deepEqual(feed.counts, { OK: 1, expiring: 1, broken: 2, missing: 1 });
  assert.equal(feed.items[0].lastChecked, "2026-12-12T10:00:00.000Z");
  assert.equal(feed.items[0].reconnectUrl, "https://boss.test/key-station?site=ebay&mode=reconnect");
  assert.equal(feed.items[1].reconnectUrl, "https://boss.test/key-station?site=pinterest&mode=reconnect");
  assert.doesNotMatch(JSON.stringify(feed), /SECRET|bad.test/);
});
test("loss finder uses live channel price and net postage; the penny floor includes price-dependent fees", () => {
  const loss = { ...listing, listed_price: 10, seller_shipping_cost: 4 };
  assert.equal(economics(p, loss).net, -0.3);
  const { approvals, floors } = leakScan(inventory([p], [loss]), now);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].type, "below_cost");
  assert.match(approvals[0].summary, /\$0.30/);
  const floor = floors.get("CARD");
  assert.ok(economics(p, loss, floor).net >= 0);
  assert.ok(economics(p, loss, floor - 0.01).net < 0);
  assert.equal(approvals[0].action, undefined);
  assert.equal(economics({ ...p, cost: null }, loss), null);
  const [proposal] = leakScan(inventory([{ ...p, published: true, price: 2 }], []), now).approvals;
  assert.equal(proposal.action.type, "set_price");
  assert.ok(proposal.action.to > 2);
});
test("zero views requires a recent complete window, not missing metrics, a recent post or no sales", () => {
  for (const patch of [
    {},
    { views_30d: null },
    { views_30d: 1 },
    { views_30d: 0, posted_at: "2026-12-03" },
    { views_30d: 0, views_as_of: "2026-11-01" },
    { views_30d: 0, status: "ended" },
  ]) {
    assert.deepEqual(leakScan(inventory([p], [{ ...listing, ...patch }]), now).approvals, []);
  }
  assert.equal(
    leakScan(inventory([p], [{ ...listing, views_30d: 0 }]), now).approvals[0].type,
    "stale_listing",
  );
});
test("eBay analytics requests 30 complete days and only accepts returned applicable metrics", async () => {
  const rows = inventory([p], [listing]);
  const response = {
    startDate: "20261112",
    endDate: "20261211",
    records: [
      { dimensionValues: [{ value: listing.listing_id }], metricValues: [{ value: "0", applicable: false }] },
    ],
  };
  const request = async (url) => {
    assert.match(new URL(url).searchParams.get("filter"), /20261112\.\.20261211/);
    return { ok: true, json: async () => response };
  };
  const connector = {
    _getAccessToken: async (tenant, analytics) => {
      assert.equal(tenant, "owner");
      assert.equal(analytics, true);
      return "fixture";
    },
  };
  await loadTraffic(rows, "owner", now, request, connector);
  assert.equal(leakScan(rows, now).approvals.length, 0);
  response.records[0].metricValues[0].applicable = true;
  await loadTraffic(rows, "owner", now, request, connector);
  assert.equal(leakScan(rows, now).approvals[0].type, "stale_listing");
});
test("distinguishes a normal synced cross-list from duplicate channel IDs and duplicate stock across channels", () => {
  const second = { ...listing, marketplace: "whatnot", listing_id: "456" };
  assert.deepEqual(
    leakScan(inventory([{ ...p, ebay_listing_id: listing.listing_id }], [listing, second]), now).approvals,
    [],
  );
  assert.equal(
    leakScan(inventory([p], [listing, { ...second, marketplace: "ebay" }]), now).approvals[0].type,
    "duplicate_listing",
  );
  const duplicate = leakScan(
    inventory([p, { ...p, id: "2", sku: "COPY" }], [listing, { ...second, product_id: "2" }]),
    now,
  );
  assert.match(duplicate.approvals[0].summary, /CARD on ebay.*COPY on whatnot/);
  assert.ok(duplicate.unsafe.has("COPY"));
});
test("gap planner uses recent paid category demand and excludes existing, queued, unprofitable and unlisted destinations", () => {
  const order = {
    order_status: "paid",
    marketplace: "facebook",
    sold_at: "2026-12-02",
    order_items: [{ sku: p.sku, quantity: 2 }],
  };
  const orders = [order, { ...order, marketplace: "etsy", order_status: "cancelled" }];
  const rows = inventory([p], [listing, { ...listing, marketplace: "whatnot", status: "draft" }]);
  const gaps = crossGaps(rows, orders, new Set(), now);
  assert.deepEqual(
    gaps.map((g) => g.platform),
    ["facebook"],
  );
  assert.match(gaps[0].reason, /2 units/);
  assert.deepEqual(crossGaps(rows, orders, new Set([p.sku]), now), []);
  assert.deepEqual(crossGaps(inventory([p], []), orders, new Set(), now), []);
  assert.deepEqual(crossGaps(inventory([{ ...p, cost: 24 }], [listing]), orders, new Set(), now), []);
});
test("one explicit yes posts only the reviewed destination; changed stock, new listings and replays fail closed", async () => {
  const date = "2026-12-12",
    rows = inventory([p], [listing]);
  const { approvals } = await proposeGaps(
    { rows, unsafe: new Set() },
    [
      {
        order_status: "paid",
        marketplace: "facebook",
        sold_at: new Date().toISOString(),
        order_items: [{ sku: p.sku }],
      },
    ],
    date,
    buildCrossListDrafts,
    async (product, platform) =>
      (
        await runTool(
          "propose_post",
          { sku: product.sku, platforms: [platform] },
          { listProducts: async () => [product] },
        )
      ).action,
  );
  assert.equal(approvals.length, 2);
  const proposal = { ...approvals[0], step: "cross_post" };
  const manual = { ...approvals[1], step: "cross_post" };
  assert.match(manual.draft.manual, /Whatnot/);
  assert.deepEqual(proposal.action.platforms, ["facebook"]);
  assert.equal(proposal.draft.quantity, 1);
  let stock = p,
    listings = [listing],
    claimed = false,
    calls = 0;
  const db = {
    from(table) {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        order() {
          return this;
        },
        single() {
          return { data: { report: { approvals: [proposal, manual] } } };
        },
        range() {
          return { data: table === "products" ? [stock] : table === "marketplace_listings" ? listings : [] };
        },
        insert() {
          if (claimed) return { error: { code: "23505" } };
          claimed = true;
          return {};
        },
        update() {
          return this;
        },
        match() {
          return {};
        },
      };
    },
  };
  const publish = async (product, platform) => {
    calls++;
    assert.equal(platform, "facebook");
    assert.equal(product.quantity, 1);
    return { success: true, listingId: "123" };
  };
  assert.deepEqual(await confirmGap(db, "owner", manual.action, buildCrossListDrafts, publish, date), {
    savedDraft: true,
  });
  assert.equal(calls, 0);
  claimed = false;
  const confirm = () => confirmGap(db, "owner", proposal.action, buildCrossListDrafts, publish, date);
  stock = { ...p, price: 22 };
  assert.equal(await confirm(), null);
  stock = p;
  listings.push({ ...listing, marketplace: "facebook" });
  assert.equal(await confirm(), null);
  listings.pop();
  assert.equal(calls, 0);
  assert.equal((await confirm()).success, true);
  assert.equal(await confirm(), null);
  assert.equal(calls, 1);
});
