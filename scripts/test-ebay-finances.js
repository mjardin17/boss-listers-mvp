"use strict";
// eBay Finances: parsing, the paged read (mocked HTTP), a missing permission becoming a reconnect,
// the sync writing the cache and matching sold rows, and the owner's confirm/reject decision.
const test = require("node:test");
const assert = require("node:assert/strict");
const { fakeSupabase } = require("./support/fakeSupabase");
const F = require("../lib/ebayFinances");

const NOW = Date.parse("2026-12-14T12:00:00Z");
const money = (value) => ({ value: String(value), currency: "USD" });

const saleRow = (over = {}) => ({
  transactionId: "T-SALE-1",
  transactionType: "SALE",
  orderId: "O-1",
  transactionDate: "2026-12-10T12:00:00.000Z",
  amount: money(40),
  totalFeeAmount: money(6.2),
  totalFeeBasisAmount: money(40),
  orderLineItems: [
    {
      lineItemId: "L1",
      marketplaceFees: [
        { feeType: "FINAL_VALUE_FEE", amount: money(4.8) },
        { feeType: "AD_FEE", amount: money(1.4) },
      ],
    },
  ],
  ...over,
});

test("a sale splits into the final value fee and other fees", () => {
  const p = F.parseFinanceTransaction(saleRow());
  assert.equal(p.orderId, "O-1");
  assert.equal(p.finalValueFee, 4.8);
  assert.equal(p.otherFee, 1.4);
  assert.equal(p.totalFee, 6.2);
});

test("a sale with no per-line fee split counts the whole fee as final value", () => {
  const p = F.parseFinanceTransaction(saleRow({ orderLineItems: [] }));
  assert.equal(p.finalValueFee, 6.2);
  assert.equal(p.otherFee, 0);
});

test("a transaction without an ID is skipped", () => {
  assert.equal(F.parseFinanceTransaction({ transactionType: "SALE" }), null);
});

test("a shipping-label debit and its order are summarized, and a refund is marked", () => {
  const rows = [
    F.parseFinanceTransaction(saleRow()),
    F.parseFinanceTransaction({ transactionId: "T-L", transactionType: "SHIPPING_LABEL", orderId: "O-1", transactionDate: "2026-12-10T13:00:00Z", amount: money(7.5), bookingEntry: "DEBIT" }),
    F.parseFinanceTransaction({ transactionId: "T-R", transactionType: "REFUND", orderId: "O-2", transactionDate: "2026-12-11T13:00:00Z", amount: money(12), bookingEntry: "CREDIT" }),
  ];
  const s = F.summarizeFinanceByOrder(rows);
  assert.equal(s.get("O-1").finalValueFee, 4.8);
  assert.equal(s.get("O-1").ebayLabelCost, 7.5);
  assert.equal(s.get("O-2").refunded, true);
  assert.equal(s.get("O-2").refundAmount, 12);
});

test("the read pages through every type and sends the saved token", async () => {
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization });
    const q = decodeURIComponent(url);
    if (q.includes("transactionType:{SALE}") && q.includes("offset=0")) return { ok: true, status: 200, json: async () => ({ transactions: [saleRow()] }) };
    return { ok: true, status: 204, json: async () => ({}) };
  };
  const rows = await F.fetchFinanceRows({ token: "tok", since: "2026-08-16T00:00:00Z", request, base: "https://api.ebay.com" });
  assert.equal(rows.length, 1);
  assert.ok(calls.every((c) => c.auth === "Bearer tok"));
  assert.ok(calls.some((c) => decodeURIComponent(c.url).includes("transactionType:{NON_SALE_CHARGE}")));
});

test("every Finances read goes to the apiz address, where eBay answers", async () => {
  const hosts = new Set();
  const request = async (url) => {
    hosts.add(new URL(url).host);
    return { ok: true, status: 200, json: async () => ({ transactions: [] }) };
  };
  const { fetchLabelPurchases } = require("../lib/buddy/shippingSaver");
  await F.fetchFinanceRows({ token: "tok", since: "2026-08-16T00:00:00Z", request, env: {} });
  await fetchLabelPurchases({ token: "tok", since: "2026-08-16T00:00:00Z", request, env: {} });
  assert.deepEqual([...hosts], ["apiz.ebay.com"]);
  assert.equal(F.financesHost({ EBAY_ENVIRONMENT: "sandbox" }), "https://apiz.sandbox.ebay.com");
});

test("the 15-minute sync reads fees only when the saved copy is old, and never throws", async () => {
  const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();
  const run = async (state, sync = async () => ({ detail: "read" })) => {
    const db = fakeSupabase({ ebay_finance_sync: state ? [{ tenant_id: "t1", ...state }] : [] });
    return F.feesStep({ db, tenantId: "t1", getToken: async () => "tok", now: NOW, sync });
  };
  assert.equal((await run(null)).detail, "read");
  assert.equal(await run({ status: "ok", last_attempt_at: hoursAgo(5) }), null);
  assert.equal((await run({ status: "ok", last_attempt_at: hoursAgo(7) })).detail, "read");
  assert.equal(await run({ status: "unavailable", last_attempt_at: hoursAgo(0.5) }), null);
  assert.equal((await run({ status: "unavailable", last_attempt_at: hoursAgo(2) })).detail, "read");
  const refused = await run(null, async () => ({ status: "skipped", detail: "HTTP 500" }));
  assert.match(refused.failed[0].reason, /eBay fees: HTTP 500/);
  const broke = await run(null, async () => { throw new Error("boom"); });
  assert.match(broke.failed[0].reason, /boom/);
});

test("a refused Finances read is reported as a missing permission, not a crash", async () => {
  const request = async () => ({ ok: false, status: 403, json: async () => ({}) });
  await assert.rejects(
    F.fetchFinanceRows({ token: "tok", since: "2026-08-16T00:00:00Z", request, base: "https://api.ebay.com" }),
    (e) => e.code === "finances_scope",
  );
});

test("a missing Finances permission makes a one-tap reconnect and does not throw", async () => {
  const db = fakeSupabase({});
  const request = async () => ({ ok: false, status: 403, json: async () => ({}) });
  const out = await F.syncEbayFinances({ db, tenantId: "t1", token: "tok", request, base: "https://api.ebay.com", now: NOW });
  assert.equal(out.status, "skipped");
  assert.equal(out.approvals[0].type, "connection");
  assert.equal(out.approvals[0].href, "/connected-accounts?connect=ebay");
  const state = db.rows("ebay_finance_sync")[0];
  assert.equal(state.status, "needs_reconnect");
});

test("no eBay connection is a skip that asks to connect, with no network call", async () => {
  const db = fakeSupabase({});
  let called = false;
  const out = await F.syncEbayFinances({ db, tenantId: "t1", token: null, skipReason: "eBay is not connected.", request: async () => { called = true; }, now: NOW });
  assert.equal(called, false);
  assert.equal(out.status, "skipped");
  assert.equal(db.rows("ebay_finance_sync")[0].status, "needs_reconnect");
});

test("a good sync caches the transactions and matches one clear sold row automatically", async () => {
  const db = fakeSupabase({
    inventory_events: [{ id: 1, tenant_id: "t1", sku: "CARD-1", source: "reconcile", qty_before: 2, qty_after: 1, created_at: "2026-12-10T10:00:00Z" }],
    products: [{ tenant_id: "t1", sku: "CARD-1", title: "Charizard Base Set Holo", price: 40 }],
    orders: [
      {
        tenant_id: "t1",
        marketplace: "ebay",
        marketplace_order_id: "O-1",
        order_status: "paid",
        sold_at: "2026-12-10T15:00:00Z",
        order_items: [{ sku: "CARD-1", title: "Charizard Base Set Holo", quantity: 1, unit_price: 40, subtotal: 40 }],
      },
    ],
  });
  const request = async (url) => ({
    ok: true,
    status: 200,
    json: async () => ({ transactions: decodeURIComponent(url).includes("transactionType:{SALE}") ? [saleRow()] : [] }),
  });
  const out = await F.syncEbayFinances({ db, tenantId: "t1", token: "tok", request, base: "https://api.ebay.com", now: NOW });
  assert.match(out.detail, /1 sold row matched automatically/);
  assert.equal(db.rows("ebay_finance_transactions").length, 1);
  assert.equal(db.rows("ebay_finance_sync")[0].status, "ok");
  const match = db.rows("inventory_sale_matches")[0];
  assert.equal(match.confidence, "confident");
  assert.equal(match.marketplace_order_id, "O-1");
  assert.equal(out.approvals, undefined);
});

test("confirm and reject only change a match that is still unsure", async () => {
  const db = fakeSupabase({
    inventory_sale_matches: [{ id: "m1", tenant_id: "t1", confidence: "unsure", marketplace_order_id: "O-1" }],
  });
  const done = await F.decideSaleMatch(db, "t1", "m1", "confirm");
  assert.equal(done.confidence, "confirmed");
  await assert.rejects(F.decideSaleMatch(db, "t1", "m1", "reject"), (e) => e.statusCode === 409);
  await assert.rejects(F.decideSaleMatch(db, "t1", "m1", "maybe"), (e) => e.statusCode === 400);
});

test("sold-row matching is kept out of other tenants' rows", async () => {
  const db = fakeSupabase({
    inventory_sale_matches: [{ id: "m2", tenant_id: "other", confidence: "unsure", marketplace_order_id: "O-9" }],
  });
  await assert.rejects(F.decideSaleMatch(db, "t1", "m2", "confirm"), (e) => e.statusCode === 409);
  assert.equal(db.rows("inventory_sale_matches")[0].confidence, "unsure");
});
