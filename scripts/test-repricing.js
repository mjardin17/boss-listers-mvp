"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { inventory, economics, crossGaps } = require("../lib/buddy/listingHealth");
const { signals, validMargin, priceProposal } = require("../lib/buddy/repricing");
const { plan, fresh, pricing } = require("../lib/buddy/pricingReview");
const { parseSoldList } = require("../lib/ownSoldHistory");
const { weeklyProfit, weeklyStep } = require("../lib/buddy/weeklyProfit");
const { STEP_ORDER } = require("../lib/morningRun");
const now = Date.parse("2026-12-14T11:00Z");
const p = {
  id: "a",
  sku: "blue",
  title: "Blue Racer Car",
  category: "Diecast",
  price: 25,
  cost: 6,
  quantity: 3,
  reserved_quantity: 1,
  status: "active",
  updated_at: "2026-12-01",
  created_at: "2026-09-01",
  published: true,
};
const listing = {
  id: "e",
  product_id: "a",
  listing_id: "123456789",
  marketplace: "ebay",
  status: "active",
  listed_price: 24,
  seller_shipping_cost: 3,
  created_at: "2026-10-01",
};
const line = { sku: "blue", title: "Racer Blue Car", quantity: 2, subtotal: 40 };
const order = {
  marketplace: "ebay",
  order_status: "paid",
  sold_at: "2026-12-09T00:00Z",
  order_items: [line],
};
const history = signals({
  now,
  orders: [order, { ...order, order_status: "refunded" }, { ...order, sold_at: "2026-03-01" }],
  ebay: [
    { title: "Racer Car Blue", price: 18 },
    { title: "Blue Racer Car Poster", price: 80 },
  ],
});
test("paid sales, matched sold titles, and delivered asks are separate signals; sourcing runs first", () => {
  assert.ok(STEP_ORDER.indexOf("sourcing_finder") < STEP_ORDER.indexOf("relist_price_drop"));
  assert.equal(history(p).units, 2);
  assert.equal(history(p).through, 0.4);
  assert.equal(history(p).soldMedian, 18);
  const h = signals({
    now,
    sources: [
      {
        title: p.title,
        soldComps: { median: 22, count: 5 },
        offers: [
          { title: p.title, price: 19, shippingCost: 1 },
          { title: p.title, price: 7, shippingCost: null },
          { title: "Other", price: 9, shippingCost: 0 },
        ],
      },
    ],
  })(p);
  assert.equal(h.ask, 20);
  assert.equal(h.soldMedian, 22);
  const q = priceProposal(p, listing, h, 10, now);
  assert.equal(q.to, 20.4);
  assert.match(q.reason, /5 sold comps/);
  assert.match(q.reason, /74 days/);
  assert.equal(priceProposal(p, { ...listing, posted_at: "2026-12-11" }, h, 10, now).to, 21.6);
  assert.equal(priceProposal(p, listing, { ...h, through: 0.75 }, 10, now).to, 22.68);
});
test("SoldList total is divided by units, not treated as a single item", () => {
  const sales = parseSoldList({
    OrderTransactionArray: {
      OrderTransaction: {
        Transaction: { Item: { Title: p.title }, TotalTransactionPrice: 48, QuantityPurchased: 3 },
      },
    },
  });
  assert.equal(sales[0].price, 16);
});
test("minimum margin uses new fees and shipping, no quote without cost or configured margin", () => {
  for (const n of [null, undefined, -1, 100, NaN, "0", 10.001]) assert.equal(validMargin(n), false);
  const h = history(p);
  for (const pct of [0, 12.34, 35, 50, 65]) {
    const q = priceProposal({ ...p, cost: 20 }, listing, h, pct, now);
    assert.ok(q.to >= q.floor);
    assert.ok(q.estimatedProfit >= (q.to * pct) / 100 - 1e-8);
  }
  assert.equal(priceProposal(p, listing, h, 99, now), null);
  assert.equal(priceProposal({ ...p, cost: null }, listing, h, 10, now), null);
  assert.equal(plan(inventory([p], [listing]), history, null, now).proposals.length, 0);
});
test("one proposal per listing, daily plan is dry and changing stock, price or costs invalidates approval", () => {
  const rows = inventory([p], [listing]);
  const { proposals } = plan(rows, history, 20, now);
  assert.equal(proposals.length, 2);
  assert.equal(proposals.filter((x) => x.manual).length, 1);
  const q = proposals.find((x) => x.platform === "ebay");
  assert.ok(fresh(rows.get("a"), q, 20));
  assert.equal(q.from, 24);
  assert.equal(p.price, 25);
  assert.equal(listing.listed_price, 24);
  for (const patch of [{ listed_price: 21 }, { seller_shipping_cost: 45 }, { status: "sold" }])
    assert.ok(!fresh(inventory([p], [{ ...listing, ...patch }]).get("a"), q, 20));
  assert.ok(!fresh(rows.get("a"), q, 25));
  assert.ok(!fresh(null, q, 20));
  assert.ok(!fresh({ ...rows.get("a"), p: { ...p, cost: 90 } }, q, 20));
});
test("expired and ended stock gets one refreshed draft, not a cross-gap or a live listing", () => {
  for (const status of ["expired", "ended"]) {
    const old = { ...listing, status, listed_quantity: 0 };
    const product = { ...p, ebay_listing_id: listing.listing_id };
    const rows = inventory([product], [old], [{ ...old, state: "published" }]);
    const q = plan(rows, history, 20, now).proposals.find((x) => x.kind === "relist");
    assert.equal(q.newTitle, "Racer Car Blue - Diecast");
    assert.equal(q.quantity, 2);
    assert.ok(q.manual);
    assert.ok(!crossGaps(rows, [order], new Set(), now).some((x) => x.platform === "ebay"));
    assert.ok(fresh(rows.get("a"), q, 20));
    for (const listings of [
      [old, listing],
      [{ ...old, status: "sold" }],
      [{ ...old, sold_at: "2026-12-01" }],
    ])
      assert.ok(
        !plan(inventory([product], listings), history, 20, now).proposals.some((x) => x.kind === "relist"),
      );
    assert.equal(inventory([{ ...p, quantity: 1 }], [old]).size, 0);
    assert.equal(
      plan(inventory([{ ...p, status: "ended" }], [old]), history, 20, now).proposals[0].kind,
      "relist",
    );
  }
});
test("feed drops internal keys; decisions use the stored amount, not client data", async (t) => {
  const before = process.env.PLATFORM_OWNER_TENANT_ID;
  process.env.PLATFORM_OWNER_TENANT_ID = "owner";
  t.after(() => {
    if (before === undefined) delete process.env.PLATFORM_OWNER_TENANT_ID;
    else process.env.PLATFORM_OWNER_TENANT_ID = before;
  });
  const proposal = plan(inventory([p], []), history, 20, now).proposals[0];
  let calls = 0;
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
        maybeSingle() {
          return { data: { margin_pct: 20 } };
        },
        single() {
          return { data: { proposal } };
        },
        range() {
          return {
            data:
              table === "products"
                ? [p]
                : table === "pricing_proposals"
                  ? [{ proposal, state: "pending", id: "abc" }]
                  : [],
          };
        },
      };
    },
    rpc(name, args) {
      calls++;
      assert.equal(name, "decide_price");
      assert.deepEqual(args, { t: "owner", d: "2026-12-14", proposal_id: "abc", approve: true });
      return { data: "applied" };
    },
  };
  const api = pricing("owner", db, "2026-12-14");
  const feed = await api.snapshot();
  assert.equal(feed.items[0].key, undefined);
  assert.equal(feed.items[0].updatedAt, undefined);
  assert.equal(calls, 0);
  await assert.rejects(api.decide("abc", "configure"));
  assert.deepEqual(await api.decide("abc", "approve"), { state: "applied" });
  assert.equal(calls, 1);
});
test("Monday local week across DST: recorded expenses, multiple units, exclusions, groups and tracked ad ROI", async () => {
  const date = "2026-11-02",
    tz = "America/New_York";
  const sale = {
    ...order,
    marketplace_order_id: "sale1",
    sold_at: "2026-10-26T04:00Z",
    order_items: [{ ...line, unit_cost: 5, seller_fees: 2, seller_shipping_cost: 3 }],
  };
  const loss = {
    ...sale,
    marketplace: "outpost",
    sold_at: "2026-11-02T04:59:59Z",
    order_items: [{ sku: "red", unit_price: 2, unit_cost: 4, seller_fees: 1, seller_shipping_cost: 0 }],
  };
  const report = weeklyProfit(
    date,
    tz,
    [
      loss,
      { ...sale, order_status: "cancelled" },
      { ...sale, sold_at: "2026-11-02T05:00Z" },
      { ...sale, sold_at: "2026-10-26T03:59Z" },
      { ...sale, order_items: [{ sku: "unknown", subtotal: 20 }] },
      sale,
    ],
    [p, { sku: "red", category: "Cards" }],
    [
      { event_key: "sale:sale1", created_at: "2026-11-02T11:00Z", sales: 1, margin: 12 },
      { created_at: sale.sold_at, spend: 5 },
      { created_at: "2026-11-02T05:00Z", spend: 7 },
    ],
  );
  assert.equal(report.profit, 22);
  assert.equal(report.afterAds, 17);
  assert.equal(report.excluded, 1);
  assert.equal(report.estimated, 0);
  assert.equal(report.best.name, "blue");
  assert.equal(report.worst.profit, -3);
  assert.equal(report.byCategory[0].name, "Diecast");
  assert.equal(report.byChannel[1].name, "store");
  assert.deepEqual(report.ads, { spend: 5, sales: 1, profit: 7, roiPct: 140 });
  assert.equal((await weeklyStep(null, null, "2026-11-03", tz)).status, "skipped");
  const fallback = weeklyProfit("2026-12-14", tz, [order], [p], []);
  assert.equal(fallback.estimated, 1);
  assert.equal(fallback.ads.roiPct, null);
  assert.equal(fallback.profit, economics(p, { marketplace: "ebay" }, 20).net * 2);
});
