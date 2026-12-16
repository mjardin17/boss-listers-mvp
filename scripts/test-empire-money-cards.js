const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  buildMoneyReport,
  buildCardOrdersReport,
  parseReportDays,
} = require("../lib/empireMoneyCards");
const { trueOrderProfit } = require("../lib/trueProfit");
const { checkEmpireKey } = require("../lib/empireContract");
const { requireEmpireKey } = require("../lib/requireEmpireKey");

const NOW = new Date("2026-12-16T18:00:00.000Z");
const day = "2026-12-16T14:00:00.000Z";
function profitRow({
  id = "order-1", site = "ebay", currency = "USD", status = "paid", gross = 25, cost = 8,
  refund = 0, fees = 2, shipping = 3, shippingIncome = 0.5, sku = "SKU-A", category = null,
} = {}) {
  const line = { sku, title: "Sample item", quantity: 1, subtotal: gross, unit_cost: cost };
  const finance = site === "ebay" ? {
    sold: true,
    feesKnown: fees != null,
    finalValueFee: fees == null ? 0 : fees,
    otherFee: 0,
    refunded: refund > 0,
    refundAmount: refund,
    hasEbayLabel: false,
    ebayLabelCost: 0,
  } : null;
  const row = trueOrderProfit({
    order: {
      id, marketplace_order_id: id, marketplace: site, currency, order_status: status,
      sold_at: day, total_price: gross, raw_data: { shippingAmount: shippingIncome }, order_items: [line],
    },
    finance,
    shippoCost: shipping,
    costBySku: new Map(),
  });
  if (site !== "ebay") {
    // Non-eBay marketplaces have no fee source in the shared profit reader; tests leave that input unknown.
    row.strict.feesKnown = fees != null;
    row.strict.feesCents = fees == null ? null : Math.round(fees * 100);
    row.strict.netKnown = row.strict.grossKnown && row.strict.itemCostKnown && row.strict.refundKnown && row.strict.feesKnown && row.strict.shippingKnown && row.strict.shippingIncomeCents != null;
    row.strict.netCents = row.strict.netKnown ? row.strict.grossCents + row.strict.shippingIncomeCents - row.strict.refundCents - row.strict.feesCents - row.strict.shippingCents - row.strict.itemCostCents : null;
  }
  if (category) row.category = category;
  return row;
}
function report(rows, sourceStatus = {}) {
  return buildMoneyReport({
    profit: { rows, sourceStatus, dataReadAt: "2026-12-16T18:01:00.000Z" },
    days: 30,
    now: NOW,
    timezone: "UTC",
  });
}

test("same Empire key guard refuses missing and wrong keys with the existing error shape", () => {
  const env = { EMPIRE_SHARED_KEY: "configured-test-value" };
  assert.equal(checkEmpireKey({}, env).status, 401);
  assert.equal(checkEmpireKey({ "x-empire-key": "different-test-value" }, env).status, 401);
  const oldKey = process.env.EMPIRE_SHARED_KEY;
  process.env.EMPIRE_SHARED_KEY = "configured-test-value";
  const sent = [];
  const res = { status(code) { this.code = code; return this; }, json(body) { sent.push({ code: this.code, body }); } };
  assert.equal(requireEmpireKey({ headers: { "x-empire-key": "different-test-value" } }, res), false);
  assert.deepEqual(sent[0], { code: 401, body: { ok: false, error: "Wrong X-Empire-Key" } });
  if (oldKey === undefined) delete process.env.EMPIRE_SHARED_KEY;
  else process.env.EMPIRE_SHARED_KEY = oldKey;
});

test("both public paths are GET-only and reuse the shared cached profit/order loader and Empire key gate", () => {
  for (const route of ["money", "card-orders"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "pages", "api", "empire", `${route}.js`), "utf8");
    assert.match(source, /requireEmpireKey/);
    assert.match(source, /req\.method !== "GET"/);
    assert.match(source, /loadTrueProfit/);
    assert.doesNotMatch(source, /\.from\(["']orders["']\)/, "routes must reuse the shared orders reader");
    assert.doesNotMatch(source, /new EbayConnector|\.insert\(|\.update\(|\.upsert\(/, "routes are read-only and do not call selling sites");
  }
});

test("days defaults to 30 and rejects 0, 999, decimals, and invalid strings", () => {
  assert.equal(parseReportDays(undefined), 30);
  assert.equal(parseReportDays("1"), 1);
  assert.equal(parseReportDays("90"), 90);
  for (const invalid of ["0", "999", "1.5", "x"]) assert.equal(parseReportDays(invalid), null);
  assert.throws(() => buildMoneyReport({ days: 0 }), /1 to 90/);
  assert.throws(() => buildCardOrdersReport({ days: 999 }), /1 to 90/);
});

test("no orders is an explicit successful empty report, not fabricated currency totals", () => {
  const out = report([]);
  assert.equal(out.ok, true);
  assert.equal(out.period.currencies.USD, undefined);
  assert.deepEqual(out.period.currencies, {});
  assert.deepEqual(out.today.currencies, {});
  const cards = buildCardOrdersReport({ orders: [], days: 30, now: NOW, timezone: "UTC" });
  assert.deepEqual(cards.cardOrders, []);
});

test("full and partial refunds are retained as their recorded amounts and money uses cents", () => {
  const full = profitRow({ id: "full", gross: 25.129, refund: 25.13, fees: 2.015, cost: 8, shipping: 3, shippingIncome: 0.25 });
  const partial = profitRow({ id: "partial", gross: 50, refund: 10.25, fees: 4.55, cost: 20, shipping: 5, shippingIncome: 1.25 });
  const out = report([full, partial]);
  const usd = out.period.currencies.USD;
  assert.equal(usd.refunds.value, 35.38);
  assert.equal(usd.grossSales.value, 75.13);
  assert.equal(usd.netProfit.value, -1.32);
  assert.equal(usd.netProfit.partial, undefined);
});

test("missing cost, missing fee, and missing label cost never become zero; known-order profit is partial", () => {
  const known = profitRow({ id: "known", gross: 20, cost: 5, fees: 1, shipping: 2, shippingIncome: 0 });
  const noCost = trueOrderProfit({
    order: { marketplace_order_id: "no-cost", marketplace: "ebay", currency: "USD", order_status: "paid", sold_at: day, raw_data: { shippingAmount: 0 }, order_items: [{ sku: "MISSING-COST", quantity: 1, subtotal: 10 }] },
    finance: { sold: true, feesKnown: true, finalValueFee: 1, otherFee: 0, refundAmount: 0, hasEbayLabel: true, ebayLabelCost: 1 },
    shippoCost: null,
    costBySku: new Map(),
  });
  const noFee = profitRow({ id: "no-fee", gross: 10, cost: 2, fees: null, shipping: 2 });
  const noLabel = trueOrderProfit({
    order: { marketplace_order_id: "no-label", marketplace: "ebay", currency: "USD", order_status: "paid", sold_at: day, raw_data: { shippingAmount: 0 }, order_items: [{ sku: "SKU-C", quantity: 1, subtotal: 10, unit_cost: 2 }] },
    finance: { sold: true, feesKnown: true, finalValueFee: 1, otherFee: 0, refundAmount: 0, hasEbayLabel: false, ebayLabelCost: 0 },
    shippoCost: null,
  });
  const out = report([known, noCost, noFee, noLabel]);
  const usd = out.period.currencies.USD;
  assert.equal(usd.itemCost.value, null);
  assert.match(usd.itemCost.reason, /missing for 1 order/);
  assert.deepEqual(usd.costMissing, { count: 1, skus: ["MISSING-COST"], orders: [{ orderId: "no-cost", site: "ebay", skus: ["MISSING-COST"] }] });
  assert.equal(usd.netProfit.value, 12);
  assert.equal(usd.netProfit.partial, true);
  assert.equal(usd.netProfit.omittedOrders, 3);
  assert.equal(usd.marketplaceFees.value, null);
  assert.equal(usd.shippingPaid.value, null);
});

test("currencies are never combined, and a fee-source failure does not hide other sites", () => {
  const usd = profitRow({ id: "usd", site: "ebay", currency: "USD", gross: 10, cost: 2, fees: null, shipping: 1, shippingIncome: 0 });
  const cad = profitRow({ id: "cad", site: "ebay", currency: "CAD", gross: 20, cost: 3, fees: null, shipping: 1, shippingIncome: 0 });
  const etsy = profitRow({ id: "etsy", site: "etsy", currency: "USD", gross: 30, cost: 4, fees: null, shipping: 1, shippingIncome: 0 });
  const out = report([usd, cad, etsy], { ebayFees: { ok: false, reason: "Cached eBay fee records could not be read." } });
  assert.deepEqual(Object.keys(out.period.currencies).sort(), ["CAD", "USD"]);
  assert.equal(out.period.currencies.USD.grossSales.value, 40);
  assert.equal(out.period.currencies.CAD.grossSales.value, 20);
  assert.equal(out.period.currencies.USD.bySite.etsy.grossSales.value, 30);
  assert.equal(out.period.currencies.USD.marketplaceFees.value, null);
  assert.equal(out.sources.ebayFees.ok, false);
  assert.equal(out.sources.bySite.ebay.marketplaceFees.ok, false);
  assert.equal(out.sources.bySite.etsy.orders.ok, true);
});

test("card orders require the app's Trading Cards category, not title words; split order items", () => {
  const out = buildCardOrdersReport({
    now: NOW,
    timezone: "UTC",
    days: 30,
    orders: [{
      id: "made-up-order-22", site: "ebay", currency: "USD", soldAt: day, shipByDate: "2026-12-18",
      status: "paid", trackingSaved: false,
      buyer_name: "PRIVATE_BUYER_SENTINEL", ship_address_city: "PRIVATE_ADDRESS_SENTINEL", notes: "PRIVATE_MESSAGE_SENTINEL",
      items: [
        { sku: "CARD-A", title: "Dragon sample", quantity: 1, subtotal: 12.34, category: "Trading Cards" },
        { sku: "CARD-B", title: "Another card", quantity: 2, unitPrice: 5, category: " trading cards " },
        { sku: "BOX-A", title: "Card storage box", quantity: 1, subtotal: 4, category: "Collectibles" },
      ],
    }],
    sourceStatus: { orders: { ok: true }, products: { ok: true }, dataReadAt: "2026-12-16T18:01:00.000Z" },
  });
  assert.equal(out.cardOrders.length, 2);
  assert.deepEqual(out.cardOrders.map((item) => item.sku), ["CARD-A", "CARD-B"]);
  assert.deepEqual(out.cardOrders.map((item) => item.salePrice), [12.34, 10]);
  assert.equal(out.cardOrders[0].shipped, false);
  assert.equal(out.cardOrders[0].trackingSaved, false);
  const answer = JSON.stringify(out);
  for (const sentinel of ["PRIVATE_BUYER_SENTINEL", "PRIVATE_ADDRESS_SENTINEL", "PRIVATE_MESSAGE_SENTINEL", "buyer_name", "ship_address_city", "notes"]) {
    assert.equal(answer.includes(sentinel), false, `buyer detail leaked: ${sentinel}`);
  }
});

test("a no-card title is not enough, a real category card includes order shipping state", () => {
  const out = buildCardOrdersReport({
    now: NOW,
    timezone: "UTC",
    orders: [{ id: "o-1", site: "ebay", currency: "USD", soldAt: day, shipByDate: null, shippedAt: day, trackingSaved: true, status: "shipped", items: [{ sku: "S1", title: "Card game binder", subtotal: 11, category: "Books" }] }],
  });
  assert.deepEqual(out.cardOrders, []);
  const actual = buildCardOrdersReport({
    now: NOW,
    timezone: "UTC",
    orders: [{ id: "o-2", site: "ebay", currency: "USD", soldAt: day, shippedAt: day, trackingSaved: true, status: "shipped", items: [{ sku: "S2", title: "Unrelated title", subtotal: 8.75, category: "Trading Cards" }] }],
  });
  assert.equal(actual.cardOrders[0].shipped, true);
  assert.equal(actual.cardOrders[0].trackingSaved, true);
});

test("old orders with null currency column read currency from raw_data when present, else stay UNKNOWN", () => {
  const fromRaw = trueOrderProfit({
    order: {
      id: "old-raw", marketplace_order_id: "old-raw", marketplace: "ebay", currency: null,
      order_status: "paid", sold_at: day, total_price: 30,
      raw_data: { pricingSummary: { total: { value: "30.00", currency: "USD" } }, shippingAmount: 0 },
      order_items: [{ sku: "S1", quantity: 1, subtotal: 30, unit_cost: 10 }],
    },
    finance: { sold: true, feesKnown: true, finalValueFee: 3, otherFee: 0, refundAmount: 0, hasEbayLabel: true, ebayLabelCost: 4 },
    shippoCost: null,
  });
  assert.equal(fromRaw.currency, "USD");
  const noCurr = trueOrderProfit({
    order: {
      id: "old-none", marketplace_order_id: "old-none", marketplace: "ebay", currency: null,
      order_status: "paid", sold_at: day, total_price: 15, raw_data: {}, order_items: [{ sku: "S2", quantity: 1, subtotal: 15 }],
    },
  });
  assert.equal(noCurr.currency, null);
  const rep = report([fromRaw, noCurr]);
  assert.equal(rep.period.currencies.USD.grossSales.value, 30);
  assert.equal(rep.period.currencies.UNKNOWN.grossSales.value, null);
  assert.match(rep.period.currencies.UNKNOWN.grossSales.reason, /Order currency was not recorded/);
});
