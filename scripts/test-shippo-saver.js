"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { orderPromiseDate, parcelFor, review, shippoPlanFor } = require("../lib/buddy/shippingSaver");

const product = (overrides = {}) => ({
  sku: "mug",
  weight_lb: 2,
  length_in: 9,
  width_in: 6,
  height_in: 4,
  shipping_type: "flat",
  shipping_cost: 7.5,
  ...overrides,
});

const order = (overrides = {}) => ({
  marketplace: "ebay",
  marketplace_order_id: "19-11111-11111",
  order_status: "paid",
  currency: "USD",
  tracking_number: null,
  carrier: null,
  buyer_name: "Ann Buyer",
  ship_address_line1: "9 Elm St",
  ship_address_city: "New Bedford",
  ship_address_state: "MA",
  ship_address_postal_code: "02740",
  ship_address_country: "US",
  raw_data: { shipByDate: "2026-12-15T00:00:00.000Z" },
  order_items: [{ sku: "mug", quantity: 1 }],
  ...overrides,
});

const SHIPMENT_FIXTURE = {
  object_id: "shp-1",
  status: "SUCCESS",
  rates: [
    {
      object_id: "rate-usps",
      provider: "USPS",
      amount: "8.10",
      currency: "USD",
      estimated_days: 2,
      servicelevel: { name: "Priority Mail" },
    },
    {
      object_id: "rate-ups",
      provider: "UPS",
      amount: "9.75",
      currency: "USD",
      estimated_days: 1,
      servicelevel: { name: "Ground" },
    },
    {
      object_id: "rate-fedex",
      provider: "FedEx",
      amount: "7.20",
      currency: "USD",
      estimated_days: 5,
      servicelevel: { name: "Ground" },
    },
    {
      object_id: "rate-eur",
      provider: "Deutsche Post",
      amount: "5.00",
      currency: "EUR",
      estimated_days: 6,
      servicelevel: { name: "Packet" },
    },
  ],
  messages: [],
};

const ENV = {
  SHIPPO_ADDRESS_FROM: JSON.stringify({
    name: "Josh",
    street1: "1 Main St",
    city: "New Bedford",
    state: "MA",
    zip: "02740",
    country: "US",
  }),
};

const financesFixture = () => ({
  transactions: [
    {
      transactionType: "SHIPPING_LABEL",
      bookingEntry: "DEBIT",
      orderId: "19-OLD-1",
      amount: { value: "8.99", currency: "USD" },
      transactionDate: "2026-12-01",
    },
  ],
});

function fakeDb({
  products = [
    product(),
    product({ sku: "poster", weight_lb: 2, length_in: null, width_in: null, height_in: null }),
  ],
  decided = [],
} = {}) {
  const inserted = [];
  return {
    inserted,
    from(table) {
      const builder = {
        data: table === "shipping_plans" ? decided : [],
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
          return { data: table === "products" ? products : builder.data };
        },
        upsert(rows) {
          inserted.push(...rows);
          return { data: rows, error: null };
        },
      };
      return builder;
    },
  };
}

function shippoRequest({ shipments = SHIPMENT_FIXTURE, postBodies = [] } = {}) {
  return async (url, init) => {
    const target = String(url);
    if (target.includes("api.goshippo.com/shipments")) {
      if (init?.body) postBodies.push(JSON.parse(init.body));
      return { ok: true, status: 200, text: async () => JSON.stringify(shipments) };
    }
    if (target.includes("api.goshippo.com/transactions"))
      throw new Error("no label is bought during planning");
    if (target.includes("/sell/finances/v1/transaction")) {
      return { ok: true, status: 200, json: async () => financesFixture() };
    }
    throw new Error(`unexpected request ${target}`);
  };
}

test("parcels come from the catalog and refuse what cannot be priced honestly", () => {
  const products = new Map([
    ["mug", product()],
    ["poster", product({ sku: "poster", weight_lb: null, length_in: null, width_in: null, height_in: null })],
  ]);
  const ok = parcelFor(order(), products);
  assert.deepEqual(ok.parcel, { weightLb: 2, lengthIn: 9, widthIn: 6, heightIn: 4 });
  assert.match(
    parcelFor(order({ order_items: [{ sku: "poster", quantity: 1 }] }), products).skip,
    /box size missing for poster — tell Buddy/,
  );
  assert.match(
    parcelFor(
      order({
        order_items: [
          { sku: "mug", quantity: 1 },
          { sku: "poster", quantity: 1 },
        ],
      }),
      products,
    ).skip,
    /several different items/,
  );
  assert.equal(orderPromiseDate(order()), "2026-12-15T00:00:00.000Z");
  assert.equal(orderPromiseDate({ ...order(), raw_data: null }), null);
});

test("the plan is a real Shippo rate that meets eBay's promise, with an honest eBay comparison", () => {
  const products = new Map([["mug", product()]]);
  const book = new Map([["usps|2|8.99", { carrier: "USPS", weightLb: 2, price: 8.99 }]]);
  const parcel = parcelFor(order(), products).parcel;
  const shipment = { shipmentId: "shp-1", rates: shippoPlanFixtureRates(), messages: [] };
  const picked = { rate: shipment.rates[1], promiseKnown: true, lateOptions: 1 };
  const plan = shippoPlanFor(order(), parcel, "2026-12-15T00:00:00.000Z", products, book, shipment, picked);
  assert.equal(plan.rateId, "rate-usps");
  assert.equal(plan.carrier, "USPS");
  assert.equal(plan.labelCost, 8.1);
  assert.equal(plan.promiseDate, "2026-12-15T00:00:00.000Z");
  assert.equal(plan.destination, "New Bedford, MA");
  assert.deepEqual(plan.parcel, { weightLb: 2, lengthIn: 9, widthIn: 6, heightIn: 4 });
  assert.equal(plan.savingVsEbay, 0.89);
  assert.equal(plan.saving, -0.6);
  assert.equal(plan.estimated, false);
  assert.equal(JSON.stringify(plan).includes("9 Elm St"), false);
  assert.equal(JSON.stringify(plan).includes("Ann Buyer"), false);
  assert.equal(JSON.stringify(plan).includes("02740"), false);
  assert.match(plan.reason, /USPS Priority Mail \$8\.10 real rate for 9×6×4 in, 2 days in transit/);
  assert.match(plan.reason, /eBay wants it delivered by 2026-12-15/);
  assert.match(plan.reason, /1 cheaper option arrives too late/);
  assert.match(plan.reason, /Saves \$0\.89 against the cheapest eBay label on record/);
  assert.match(plan.reason, /Approving buys this label with Shippo/);
});

function shippoPlanFixtureRates() {
  return [
    { id: "rate-fedex", provider: "FedEx", service: "Ground", amount: 7.2, days: 5 },
    { id: "rate-usps", provider: "USPS", service: "Priority Mail", amount: 8.1, days: 2 },
    { id: "rate-ups", provider: "UPS", service: "Ground", amount: 9.75, days: 1 },
  ];
}

test("review prices unshipped orders with live Shippo rates and asks for what is missing", async () => {
  const postBodies = [];
  const db = fakeDb();
  const out = await review(
    db,
    "owner",
    "2026-12-12",
    [
      order(),
      order({ marketplace_order_id: "19-2", order_items: [{ sku: "poster", quantity: 1 }] }),
      order({ marketplace_order_id: "19-3", ship_address_line1: null, buyer_name: "Ann Buyer" }),
      order({
        marketplace_order_id: "19-4",
        order_items: [
          { sku: "mug", quantity: 1 },
          { sku: "poster", quantity: 1 },
        ],
      }),
      order({ marketplace_order_id: "19-OLD-1", tracking_number: "94001", carrier: "USPS" }),
    ],
    {
      token: "tok",
      request: shippoRequest(),
      shippoToken: "ship-tok",
      shippoRequest: shippoRequest({ postBodies }),
      env: ENV,
      now: Date.parse("2026-12-12T12:00:00Z"),
    },
  );
  assert.equal(db.inserted.length, 1);
  const plan = db.inserted[0].plan;
  assert.equal(db.inserted[0].marketplace_order_id, "19-11111-11111");
  assert.equal(plan.rateId, "rate-usps");
  assert.equal(plan.labelCost, 8.1);
  assert.equal(plan.savingVsEbay, 0.89);
  assert.equal(postBodies.length, 1);
  assert.deepEqual(postBodies[0].parcel, {
    weight: 2,
    mass_unit: "lb",
    length: 9,
    width: 6,
    height: 4,
    distance_unit: "in",
  });
  assert.equal(postBodies[0].address_to.name, "Ann Buyer");
  assert.equal(postBodies[0].async, false);
  assert.match(out.detail, /1 unshipped order with a label plan/);
  assert.match(out.detail, /Approving a plan buys that label with Shippo/);
  assert.match(out.detail, /box size missing for poster — tell Buddy/);
  assert.match(out.detail, /order's shipping address is missing/);
  assert.match(out.detail, /several different items/);
  assert.deepEqual(out.approvals, [
    {
      type: "shipping_saver",
      title: "Shipping saver",
      summary: "Review 1 label plans. Approving buys the chosen label via Shippo.",
      href: "/buddy-live#shipping",
    },
  ]);
});

test("without Shippo the step falls back to the eBay label book and says so", async () => {
  const db = fakeDb();
  const out = await review(
    db,
    "owner",
    "2026-12-12",
    [order(), order({ marketplace_order_id: "19-OLD-1", tracking_number: "94001", carrier: "USPS" })],
    {
      token: "tok",
      request: async () => ({ ok: true, status: 200, json: async () => financesFixture() }),
    },
  );
  assert.equal(db.inserted.length, 1);
  assert.equal(db.inserted[0].plan.estimated, true);
  assert.match(out.detail, /Shippo is not connected, so these are estimates from your own eBay labels/);
});

test("a Shippo outage skips the order honestly and never fakes a rate", async () => {
  const db = fakeDb();
  const failing = async (url) => {
    if (String(url).includes("api.goshippo.com"))
      return {
        ok: false,
        status: 500,
        text: async () => JSON.stringify({ messages: [{ message: "Rate limit" }] }),
      };
    return { ok: true, status: 200, json: async () => financesFixture() };
  };
  const out = await review(db, "owner", "2026-12-12", [order()], {
    token: "tok",
    request: failing,
    shippoToken: "ship-tok",
    shippoRequest: failing,
    env: ENV,
  });
  assert.deepEqual(db.inserted, []);
  assert.match(out.detail, /Shippo rates unavailable: Shippo shipments failed: Rate limit/);
  assert.deepEqual(out.approvals, []);
});
