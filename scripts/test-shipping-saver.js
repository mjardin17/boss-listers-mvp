"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  bucketLb,
  buyerPaidShipping,
  fetchLabelPurchases,
  labelBook,
  plans,
  review,
} = require("../lib/buddy/shippingSaver");

const productBySku = new Map([
  ["scarf", { sku: "scarf", weight_lb: 1, shipping_type: "flat", shipping_cost: 5.99 }],
  ["mug", { sku: "mug", weight_lb: 2, shipping_type: "flat", shipping_cost: 7.5 }],
  ["poster", { sku: "poster", weight_lb: null, shipping_type: "calculated", shipping_cost: null }],
]);

const order = (overrides = {}) => ({
  marketplace: "ebay",
  marketplace_order_id: "19-11111-11111",
  order_status: "paid",
  currency: "USD",
  tracking_number: null,
  carrier: null,
  order_items: [{ sku: "scarf", quantity: 1 }],
  ...overrides,
});

test("weights bucket up to whole pounds and unknown weights are refused", () => {
  assert.equal(bucketLb(0.5), 1);
  assert.equal(bucketLb(1), 1);
  assert.equal(bucketLb(1.2), 2);
  assert.equal(bucketLb(0), null);
  const weight = plans({
    orders: [order({ order_items: [{ sku: "poster", quantity: 2 }] })],
    products: [...productBySku.values()],
    labels: [],
  });
  assert.deepEqual(weight.plans, []);
  assert.match(weight.skipped[0].reason, /unknown package weight/);
});

test("buyer-paid shipping only counts flat catalog rates", () => {
  assert.equal(
    buyerPaidShipping(order({ order_items: [{ sku: "scarf", quantity: 2 }] }), productBySku),
    11.98,
  );
  assert.equal(
    buyerPaidShipping(order({ order_items: [{ sku: "scarf" }, { sku: "poster" }] }), productBySku),
    null,
  );
});

test("the label book keeps the cheapest real purchase per carrier and weight", () => {
  const book = labelBook(
    [
      { orderId: "19-A", amount: 8.2, transactionDate: "2026-12-01" },
      { orderId: "19-A", amount: 7.1, transactionDate: "2026-12-02" },
      { orderId: "19-B", amount: 6.05, transactionDate: "2026-12-03" },
    ],
    new Map([
      ["19-A", { carrier: "USPS", weightLb: 2 }],
      ["19-B", { carrier: "UPS", weightLb: 2 }],
    ]),
  );
  assert.deepEqual(
    [...book.values()].map((o) => `${o.carrier}|${o.weightLb}|${o.price}`),
    ["USPS|2|7.1", "UPS|2|6.05"],
  );
});

test("plans pick the cheapest connected-carrier label and show the saving", () => {
  const { plans: found } = plans({
    orders: [
      order({ order_items: [{ sku: "mug", quantity: 1 }] }),
      order({
        marketplace_order_id: "19-22222-22222",
        tracking_number: "94001",
        carrier: "USPS",
        order_items: [{ sku: "mug", quantity: 1 }],
      }),
      order({
        marketplace_order_id: "19-44444-44444",
        tracking_number: "1Z999",
        carrier: "UPS",
        order_items: [{ sku: "mug", quantity: 1 }],
      }),
      order({ marketplace_order_id: "19-33333-33333", order_status: "refunded" }),
    ],
    products: [...productBySku.values()],
    labels: [
      { orderId: "19-22222-22222", amount: 8.2 },
      { orderId: "19-22222-22222", amount: 6.5 },
      { orderId: "19-44444-44444", amount: 9.75 },
    ],
  });
  assert.equal(found.length, 1);
  const plan = found[0].plan;
  assert.equal(plan.marketplaceOrderId, "19-11111-11111");
  assert.equal(plan.weightLb, 2);
  assert.equal(plan.carrier, "USPS");
  assert.equal(plan.labelCost, 6.5);
  assert.equal(plan.buyerPaidShipping, 7.5);
  assert.equal(plan.saving, 1);
  assert.equal(plan.savingVsUsual, 3.25);
  assert.deepEqual(plan.options, [
    { carrier: "USPS", price: 6.5 },
    { carrier: "UPS", price: 9.75 },
  ]);
  assert.match(plan.reason, /Cheapest label on record for 2 lb is USPS at \$6\.50/);
  assert.match(plan.reason, /your other carrier runs UPS \$9\.75/);
  assert.match(plan.reason, /estimate, not a buyable rate — connect Shippo/);
});

test("orders already decided are not re-proposed", () => {
  const { plans: found } = plans({
    orders: [order()],
    products: [...productBySku.values()],
    labels: [{ orderId: "19-OLD-1", amount: 8.2 }],
    decided: new Set(["19-11111-11111"]),
  });
  assert.deepEqual(found, []);
});

test("label purchases come from real Finances rows only", async () => {
  const rows = [
    {
      transactionType: "SHIPPING_LABEL",
      bookingEntry: "DEBIT",
      orderId: "19-OK-1",
      amount: { value: "5.56", currency: "USD" },
      transactionDate: "2026-12-10T14:37Z",
    },
    {
      transactionType: "SALE",
      bookingEntry: "CREDIT",
      orderId: "19-OK-2",
      amount: { value: "20", currency: "USD" },
      transactionDate: "2026-12-10T15:00Z",
    },
    {
      transactionType: "SHIPPING_LABEL",
      bookingEntry: "CREDIT",
      orderId: "19-OK-3",
      amount: { value: "5", currency: "USD" },
      transactionDate: "2026-12-10T15:01Z",
    },
    {
      transactionType: "SHIPPING_LABEL",
      bookingEntry: "DEBIT",
      orderId: "19-OK-4",
      amount: { value: "4", currency: "EUR" },
      transactionDate: "2026-12-10T15:02Z",
    },
    {
      transactionType: "SHIPPING_LABEL",
      bookingEntry: "DEBIT",
      orderId: "",
      amount: { value: "4", currency: "USD" },
      transactionDate: "2026-12-10T15:03Z",
    },
  ];
  let requested = "";
  const labels = await fetchLabelPurchases({
    token: "tok",
    request: async (url) => {
      requested = String(url);
      return { ok: true, status: 200, json: async () => ({ transactions: rows }) };
    },
  });
  assert.match(requested, /sell\/finances\/v1\/transaction/);
  assert.match(requested, /filter=transactionType%3A%7BSHIPPING_LABEL%7D/);
  assert.deepEqual(labels, [{ orderId: "19-OK-1", amount: 5.56, transactionDate: "2026-12-10T14:37Z" }]);
  const failing = fetchLabelPurchases({
    token: "tok",
    request: async () => ({ ok: false, status: 403, json: async () => ({}) }),
  });
  await assert.rejects(failing, /Finances label history unavailable/);
});

test("review stores pending plans and reports skips honestly", async () => {
  const inserted = [];
  const builders = {};
  const db = {
    from(table) {
      builders[table] ||= {
        data:
          table === "shipping_plans" ? [{ marketplace_order_id: "19-99999-99999", state: "declined" }] : [],
        select() {
          return builders[table];
        },
        eq() {
          return builders[table];
        },
        neq() {
          return builders[table];
        },
        order() {
          return builders[table];
        },
        range() {
          return { data: table === "products" ? [...productBySku.values()] : builders[table].data };
        },
        upsert(rows) {
          inserted.push(...rows);
          return { data: rows };
        },
      };
      return builders[table];
    },
  };
  const orders = [
    order({ order_items: [{ sku: "mug", quantity: 1 }] }),
    order({
      marketplace_order_id: "19-22222-22222",
      tracking_number: "94001",
      carrier: "USPS",
      order_items: [{ sku: "mug", quantity: 1 }],
    }),
    order({ marketplace_order_id: "19-33333-33333", order_items: [{ sku: "poster", quantity: 1 }] }),
  ];
  const out = await review(db, "owner", "2026-12-12", orders, {
    token: "tok",
    request: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        transactions: [
          {
            transactionType: "SHIPPING_LABEL",
            bookingEntry: "DEBIT",
            orderId: "19-22222-22222",
            amount: { value: "7.25", currency: "USD" },
            transactionDate: "2026-12-11",
          },
        ],
      }),
    }),
  });
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].marketplace_order_id, "19-11111-11111");
  assert.equal(inserted[0].plan.carrier, "USPS");
  assert.equal(inserted[0].plan.labelCost, 7.25);
  assert.equal(inserted[0].plan.buyerPaidShipping, 7.5);
  assert.equal(inserted[0].plan.saving, 0.25);
  assert.match(out.detail, /1 unshipped order with a cheapest-label plan/);
  assert.match(out.detail, /unknown package weight/);
  assert.deepEqual(out.approvals, [
    {
      type: "shipping_saver",
      title: "Shipping saver",
      summary: "Review 1 label plans. Nothing is bought.",
      href: "/buddy-live#shipping",
    },
  ]);
});

test("shipping saver skips with plain words when listing health data is unavailable, and buys nothing", async () => {
  const inserted = [];
  const db = {
    from(table) {
      const builder = {
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        order() {
          return builder;
        },
        range() {
          if (table === "products")
            return { data: null, error: { message: 'relation "products" does not exist' } };
          return { data: [] };
        },
        upsert(rows) {
          inserted.push(...rows);
          return { data: rows };
        },
      };
      return builder;
    },
  };
  const out = await review(db, "owner", "2026-12-12", [order()], {
    token: undefined,
    request: fetch,
  });
  assert.equal(out.status, "skipped");
  assert.match(out.detail, /listing health data is unavailable/i);
  assert.match(out.detail, /products table/i);
  assert.match(out.detail, /buys nothing/i);
  assert.equal(inserted.length, 0);
});

test("a failed label history read keeps the step honest without proposals", async () => {
  const db = {
    from(table) {
      const builder = {
        data: [],
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        neq() {
          return builder;
        },
        order() {
          return builder;
        },
        range() {
          return { data: [] };
        },
        upsert() {
          throw new Error("must not insert");
        },
      };
      return builder;
    },
  };
  const out = await review(db, "owner", "2026-12-12", [order()], {
    token: "tok",
    request: async () => ({ ok: false, status: 403, json: async () => ({}) }),
  });
  assert.match(out.detail, /label history unavailable/);
  assert.deepEqual(out.approvals, []);
});
