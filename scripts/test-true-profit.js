"use strict";
// True profit per sale and per week: eBay fees, label costs (eBay and Shippo), buyer-paid shipping,
// item cost and refunds. Pure math, the cached-data loader, and the weekly report using real numbers.
const test = require("node:test");
const assert = require("node:assert/strict");
const { fakeSupabase } = require("./support/fakeSupabase");
const T = require("../lib/trueProfit");
const { weeklyProfit } = require("../lib/buddy/weeklyProfit");

const NOW = Date.parse("2026-12-14T12:00:00Z");
const ebayOrder = (over = {}) => ({
  marketplace: "ebay",
  marketplace_order_id: "O-1",
  order_status: "paid",
  sold_at: "2026-12-09T15:00:00Z",
  total_price: 47,
  order_items: [{ sku: "CARD-1", title: "Charizard", quantity: 1, unit_price: 40, subtotal: 40, unit_cost: 12 }],
  ...over,
});
const finance = { sold: true, finalValueFee: 4.8, otherFee: 1.4, tax: 0, ebayLabelCost: 7.5, refunded: false, refundAmount: 0 };

test("a complete eBay sale nets sale + buyer shipping - cost - fees - labels", () => {
  const r = T.trueOrderProfit({ order: ebayOrder(), finance });
  assert.equal(r.revenue, 40);
  assert.equal(r.buyerShipping, 7);
  assert.equal(r.itemCost, 12);
  assert.equal(r.ebayFees, 6.2);
  assert.equal(r.labelCost, 7.5);
  assert.equal(r.net, 21.3);
  assert.equal(r.complete, true);
  assert.deepEqual(r.missing, []);
});

test("eBay tax collected is not counted as buyer-paid shipping", () => {
  const r = T.trueOrderProfit({ order: ebayOrder({ total_price: 43.2 }), finance: { ...finance, tax: 3.2 } });
  assert.equal(r.buyerShipping, 0);
});

test("a missing Finances read leaves the fees out and says so, instead of guessing", () => {
  const r = T.trueOrderProfit({ order: ebayOrder(), finance: null });
  assert.equal(r.ebayFees, null);
  assert.equal(r.complete, false);
  assert.ok(r.missing.includes("eBay fees"));
});

test("a non-eBay order has Shippo labels but no marketplace fee data, so it is marked incomplete", () => {
  const r = T.trueOrderProfit({
    order: { marketplace: "payhip", marketplace_order_id: "P-1", total_price: 30, order_items: [{ sku: "BOOK-2", title: "Book", quantity: 1, subtotal: 30, unit_cost: 10 }] },
    shippoCost: 6,
  });
  assert.equal(r.labelCost, 6);
  assert.equal(r.net, 14);
  assert.equal(r.complete, false);
  assert.ok(r.missing.includes("marketplace fees"));
});

test("an item with no cost recorded is left out of the cost, not counted as zero silently", () => {
  const r = T.trueOrderProfit({ order: ebayOrder({ order_items: [{ sku: "X", title: "X", quantity: 1, subtotal: 40 }] }), finance });
  assert.ok(r.missing.includes("item cost"));
  assert.equal(r.complete, false);
});

test("a sale marked refunded is not income even when eBay's fee records are missing", () => {
  const r = T.trueOrderProfit({ order: { ...ebayOrder(), order_status: "refunded" }, finance: null });
  assert.equal(r.refunded, true);
  assert.equal(r.refundAmount, ebayOrder().total_price);
  assert.equal(r.complete, false);
  assert.ok(r.net <= 0);
});

test("a total is only called profit when nothing is missing", () => {
  assert.equal(T.periodText("Last 7 days", { net: 12.5, sales: 1, incomplete: 0 }), "Last 7 days: $12.50 true profit on 1 sale.");
  const unsure = T.periodText("Last 7 days", { net: 42.97, sales: 2, incomplete: 2 });
  assert.match(unsure, /\$42\.97 from 2 sales before unknown fees and costs\. Not profit yet: 2 of 2/);
});

test("a refund takes the refunded amount off the sale", () => {
  const r = T.trueOrderProfit({ order: ebayOrder(), finance: { ...finance, refunded: true, refundAmount: 40 } });
  assert.equal(r.refunded, true);
  assert.equal(r.refundAmount, 40);
  assert.equal(r.net, round(21.3 - 40));
});

function round(n) {
  return Math.round(n * 100) / 100;
}

test("weeks run Monday to Sunday in the owner's timezone", () => {
  // Sunday evening New York time is still the previous week, even though it is Monday in UTC.
  assert.equal(T.weekStartKey("2026-12-13"), "2026-12-07");
  assert.equal(T.weekStartKey("2026-12-14"), "2026-12-14");
  const rows = [
    { soldAt: "2026-12-07T12:00:00Z", revenue: 40, buyerShipping: 0, itemCost: 12, ebayFinalValueFee: 4.8, ebayOtherFees: 0, labelCost: 0, refundAmount: 0, net: 23.2, complete: true },
    { soldAt: "2026-12-07T03:00:00Z", revenue: 10, buyerShipping: 0, itemCost: 2, ebayFinalValueFee: 1, ebayOtherFees: 0, labelCost: 0, refundAmount: 0, net: 7, complete: false },
  ];
  const weeks = T.groupByWeek(rows, "America/New_York");
  assert.equal(weeks.length, 2);
  assert.equal(weeks[0].start, "2026-12-07");
  assert.equal(weeks[1].start, "2026-11-30");
  assert.equal(weeks[1].orders, 1);
  assert.equal(weeks[0].incomplete, 0);
});

test("the weekly report uses the real numbers for orders it has, and keeps the estimate for the rest", () => {
  const orders = [
    ebayOrder({ sold_at: "2026-12-09T15:00:00Z" }),
    {
      marketplace: "ebay",
      marketplace_order_id: "O-9",
      order_status: "paid",
      sold_at: "2026-12-10T15:00:00Z",
      total_price: 20,
      order_items: [{ sku: "CARD-9", title: "Other", quantity: 1, unit_price: 20, subtotal: 20, unit_cost: 5, seller_fees: 2, seller_shipping_cost: 1 }],
    },
  ];
  const truth = new Map([["ebay|O-1", { complete: true, buyerShipping: 7, fees: 6.2, labelCost: 7.5, refundAmount: 0, units: 1 }]]);
  const report = weeklyProfit("2026-12-14", "America/New_York", orders, [], [], truth);
  // O-1 uses real numbers: 40 + 7 - 12 - 6.2 - 7.5 = 21.3. O-9 keeps its recorded fees: 20 - 5 - 2 - 1 = 12.
  assert.equal(report.profit, 33.3);
  assert.equal(report.estimated, 0);
  const plain = weeklyProfit("2026-12-14", "America/New_York", orders, [], [], new Map());
  assert.ok(plain.profit !== report.profit);
});

test("loadTrueProfit reads only cached tables and joins fees, labels and costs per order", async () => {
  const db = fakeSupabase({
    tenants: [],
    orders: [
      ebayOrder({ tenant_id: "t1" }),
      { tenant_id: "t1", marketplace: "payhip", marketplace_order_id: "P-1", order_status: "paid", sold_at: "2026-12-08T15:00:00Z", total_price: 30, order_items: [{ sku: "BOOK-2", title: "Book", quantity: 1, subtotal: 30 }] },
      { tenant_id: "t1", marketplace: "ebay", marketplace_order_id: "C-1", order_status: "cancelled", sold_at: "2026-12-08T15:00:00Z", total_price: 5, order_items: [] },
    ],
    products: [
      { tenant_id: "t1", sku: "CARD-1", cost: 12 },
      { tenant_id: "t1", sku: "BOOK-2", cost: 10 },
    ],
    ebay_finance_transactions: [
      { tenant_id: "t1", transaction_id: "F1", order_id: "O-1", transaction_type: "SALE", booking_entry: "CREDIT", transaction_date: "2026-12-09T15:00:00Z", amount: 40, currency: "USD", total_fee: 6.2, fee_basis: 40, tax: 0, final_value_fee: 4.8, other_fee: 1.4, fee_lines: [] },
      { tenant_id: "t1", transaction_id: "F2", order_id: "O-1", transaction_type: "SHIPPING_LABEL", booking_entry: "DEBIT", transaction_date: "2026-12-09T16:00:00Z", amount: 7.5, currency: "USD", total_fee: null, fee_basis: null, tax: null, final_value_fee: 0, other_fee: 0, fee_lines: [] },
    ],
    label_purchases: [{ tenant_id: "t1", marketplace_order_id: "P-1", amount: 6, purchased_at: "2026-12-08T16:00:00Z" }],
    ebay_finance_sync: [{ tenant_id: "t1", status: "ok", detail: null }],
  });
  const out = await T.loadTrueProfit(db, "t1", { now: NOW });
  assert.equal(out.financeStatus, "ok");
  assert.equal(out.rows.length, 2, "the cancelled order is left out");
  const ebay = out.byKey.get("ebay|O-1");
  assert.equal(ebay.net, 21.3);
  assert.equal(ebay.complete, true);
  const payhip = out.byKey.get("payhip|P-1");
  assert.equal(payhip.labelCost, 6);
  assert.equal(payhip.net, 14);
  assert.equal(out.rows[0].orderId, "O-1", "newest first");
  const lines = T.trueLinesByKey(out.byKey);
  assert.equal(lines.get("ebay|O-1").fees, 6.2);
});

test("with no eBay Finances rows yet, the loader still returns the orders, marked as missing fees", async () => {
  const db = fakeSupabase({ orders: [ebayOrder({ tenant_id: "t1" })], products: [{ tenant_id: "t1", sku: "CARD-1", cost: 12 }] });
  const out = await T.loadTrueProfit(db, "t1", { now: NOW });
  assert.equal(out.financeStatus, "never");
  assert.equal(out.rows[0].complete, false);
});
