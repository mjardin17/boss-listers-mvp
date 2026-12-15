"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const labelBuyer = require("../lib/buddy/labelBuyer");
const { decide } = require("../lib/buddy/shippingSaver");

const OWNER = "owner-1";
const DATE = "2026-12-12";

const PLAN = {
  marketplace: "ebay",
  marketplaceOrderId: "19-11111-11111",
  carrier: "USPS",
  rateService: "Priority Mail",
  rateId: "rate-usps",
  labelCost: 9,
  savingVsEbay: 0.89,
  destination: "New Bedford, MA",
};

const planRow = (overrides = {}) => ({
  id: "plan-1",
  tenant_id: OWNER,
  run_date: DATE,
  state: "pending",
  plan: { ...PLAN },
  shippo: null,
  ...overrides,
});

const orderRow = (overrides = {}) => ({
  id: "ord-1",
  tenant_id: OWNER,
  marketplace: "ebay",
  marketplace_order_id: "19-11111-11111",
  order_status: "paid",
  tracking_number: null,
  carrier: null,
  ...overrides,
});

/** A small Supabase-shaped fake: chained filters, thenable builders. */
function fakeDb({
  plans = [planRow()],
  orders = [orderRow()],
  items = [],
  settings = null,
  purchases = [],
} = {}) {
  const state = {
    shipping_plans: plans,
    orders,
    order_items: items,
    shipping_settings: settings ? [settings] : [],
    label_purchases: purchases,
  };
  return {
    state,
    from(table) {
      const builder = {
        table,
        filters: [],
        payload: null,
        selecting: false,
        select() {
          builder.selecting = true;
          return builder;
        },
        eq(column, value) {
          builder.filters.push((row) => row[column] === value);
          return builder;
        },
        in(column, values) {
          builder.filters.push((row) => values.includes(row[column]));
          return builder;
        },
        neq(column, value) {
          builder.filters.push((row) => row[column] !== value);
          return builder;
        },
        update(payload) {
          builder.payload = payload;
          return builder;
        },
        upsert(row, options = {}) {
          if (options.onConflict) {
            const key = options.onConflict;
            const existing = state[table].find((r) => r[key] === row[key]);
            if (existing && options.ignoreDuplicates) return { data: [], error: null };
            if (existing) Object.assign(existing, row);
            else state[table].push({ ...row });
            return { data: [row], error: null };
          }
          state[table].push({ ...row });
          return { data: [row], error: null };
        },
        maybeSingle() {
          const matched = state[builder.table].filter((row) => builder.filters.every((f) => f(row)));
          return { data: matched[0] || null, error: null };
        },
        then(resolve) {
          const matched = state[builder.table].filter((row) => builder.filters.every((f) => f(row)));
          if (builder.payload) matched.forEach((row) => Object.assign(row, builder.payload));
          resolve({ data: matched.map((row) => ({ ...row })), error: null });
        },
      };
      return builder;
    },
  };
}

const shippoSuccess = (posts) => async (url, init) => {
  if (String(url).includes("api.goshippo.com/transactions")) {
    posts.push({ url: String(url), body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          object_id: "trn-9",
          status: "SUCCESS",
          tracking_number: "94001",
          tracking_url_provider: "https://t/94001",
          label_url: "https://l/94001.pdf",
        }),
    };
  }
  throw new Error(`unexpected request ${url}`);
};

const ebaySuccess = (posts) => async (url, init) => {
  if (String(url).includes("/ws/api.dll")) {
    posts.push({ url: String(url), body: String(init.body) });
    return {
      ok: true,
      status: 200,
      text: async () =>
        `<?xml version="1.0"?><CompleteSaleResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></CompleteSaleResponse>`,
    };
  }
  throw new Error(`unexpected request ${url}`);
};

test("approve buys the rate, uploads tracking to eBay and records the cost on the order", async () => {
  const posts = [];
  const db = fakeDb({
    items: [
      {
        id: "line-1",
        tenant_id: OWNER,
        order_id: "ord-1",
        sku: "mug",
        quantity: 1,
        seller_shipping_cost: null,
      },
      {
        id: "line-2",
        tenant_id: OWNER,
        order_id: "ord-1",
        sku: "mug",
        quantity: 2,
        seller_shipping_cost: null,
      },
    ],
  });
  const request = async (url, init) => {
    if (String(url).includes("api.goshippo.com")) return shippoSuccess(posts)(url, init);
    return ebaySuccess(posts)(url, init);
  };
  const out = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
    token: "tok",
    shippoToken: "ship-tok",
    request,
    shippoRequest: request,
  });
  assert.equal(out.state, "purchased");
  assert.equal(out.trackingNumber, "94001");
  assert.match(
    out.message,
    /Label bought via Shippo: USPS Priority Mail \$9\.00, tracking 94001, uploaded to the eBay order/,
  );
  assert.match(out.message, /That is \$0\.89 less than the same eBay label on record/);
  const shippoPost = posts.find((p) => p.url.includes("api.goshippo.com"));
  assert.deepEqual(shippoPost.body, { rate: "rate-usps", label_file_type: "PDF_4x6", async: false });
  const completeSale = posts.find((p) => p.url.includes("/ws/api.dll"));
  assert.match(completeSale.body, /<OrderID>19-11111-11111<\/OrderID>/);
  assert.match(completeSale.body, /<ShipmentTrackingNumber>94001<\/ShipmentTrackingNumber>/);
  assert.match(completeSale.body, /<ShippingCarrierUsed>USPS<\/ShippingCarrierUsed>/);
  assert.match(completeSale.body, /<Shipped>true<\/Shipped>/);
  const plan = db.state.shipping_plans[0];
  assert.equal(plan.state, "purchased");
  assert.equal(plan.plan.shippo.transactionId, "trn-9");
  assert.equal(plan.plan.shippo.trackingNumber, "94001");
  assert.deepEqual(
    db.state.label_purchases.map((row) => ({ ...row, purchased_at: undefined })),
    [
      {
        tenant_id: OWNER,
        plan_id: "plan-1",
        marketplace_order_id: "19-11111-11111",
        transaction_id: "trn-9",
        carrier: "USPS",
        amount: 9,
        tracking_number: "94001",
        run_date: DATE,
        purchased_at: undefined,
      },
    ],
  );
  assert.match(String(db.state.label_purchases[0].purchased_at || plan.plan.shippo.purchasedAt), /^20\d\d-/);
  const stored = db.state.orders[0];
  assert.equal(stored.tracking_number, "94001");
  assert.equal(stored.carrier, "USPS");
  assert.equal(stored.order_status, "shipped");
  assert.deepEqual(
    db.state.order_items.map((line) => line.seller_shipping_cost),
    [3, 6],
  );
});

test("a double tap buys nothing twice", async () => {
  const posts = [];
  const db = fakeDb();
  const request = async (url, init) => {
    if (String(url).includes("api.goshippo.com")) return shippoSuccess(posts)(url, init);
    return ebaySuccess(posts)(url, init);
  };
  await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
    token: "tok",
    shippoToken: "ship-tok",
    request,
    shippoRequest: request,
  });
  const second = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
    token: "tok",
    request: async () => {
      throw new Error("must not call any API");
    },
    shippoRequest: async () => {
      throw new Error("must not call any API");
    },
  });
  assert.equal(second.already, true);
  assert.match(
    second.message,
    /Already bought: USPS at \$9\.00, tracking 94001\. Nothing was bought again\./,
  );
  assert.equal(posts.filter((p) => p.url.includes("api.goshippo.com")).length, 1);
  assert.equal(db.state.label_purchases.length, 1);
});

test("a failed purchase is stored, leaves the order alone, and can be retried", async () => {
  const db = fakeDb({
    items: [
      {
        id: "line-1",
        tenant_id: OWNER,
        order_id: "ord-1",
        sku: "mug",
        quantity: 1,
        seller_shipping_cost: null,
      },
    ],
  });
  const failing = async (url) => {
    if (String(url).includes("api.goshippo.com/transactions"))
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            object_id: "trn-0",
            status: "ERROR",
            messages: [{ message: "Carrier account inactive" }],
          }),
      };
    throw new Error("no eBay call should happen");
  };
  const out = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
    token: "tok",
    shippoToken: "ship-tok",
    request: failing,
    shippoRequest: failing,
  });
  assert.equal(out.state, "failed");
  assert.match(
    out.message,
    /The Shippo purchase failed and nothing was recorded: Shippo label purchase failed: Carrier account inactive/,
  );
  assert.equal(db.state.shipping_plans[0].state, "failed");
  assert.equal(
    db.state.shipping_plans[0].plan.shippo.error,
    "Shippo label purchase failed: Carrier account inactive",
  );
  assert.deepEqual(db.state.label_purchases, []);
  assert.equal(db.state.order_items[0].seller_shipping_cost, null);
  const retry = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
    token: "tok",
    shippoToken: "ship-tok",
    request: async (url, init) => {
      if (String(url).includes("api.goshippo.com")) return shippoSuccess([])(url, init);
      return ebaySuccess([])(url, init);
    },
    shippoRequest: async (url, init) => {
      if (String(url).includes("api.goshippo.com")) return shippoSuccess([])(url, init);
      return ebaySuccess([])(url, init);
    },
  });
  assert.equal(retry.state, "purchased");
  assert.equal(db.state.label_purchases.length, 1);
});

test("the daily cap refuses a purchase that would pass it, and nothing was bought", async () => {
  const db = fakeDb({
    settings: { tenant_id: OWNER, daily_label_cap: 10 },
    purchases: [{ tenant_id: OWNER, transaction_id: "trn-old", amount: 2.5, run_date: DATE }],
  });
  let called = false;
  const request = async () => {
    called = true;
    throw new Error("must not call any API");
  };
  const out = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
    token: "tok",
    shippoToken: "ship-tok",
    request,
    shippoRequest: request,
  });
  assert.equal(out.state, "pending");
  assert.equal(out.refused, "cap");
  assert.match(
    out.message,
    /Daily label cap is \$10\.00 and \$2\.50 is already spent today; this \$9\.00 label would pass it/,
  );
  assert.match(out.message, /Nothing was bought/);
  assert.equal(called, false);
  assert.equal(db.state.shipping_plans[0].state, "pending");
  assert.equal(db.state.label_purchases.length, 1);
});

test("a failed tracking upload still records the bought label and says what to do", async () => {
  const posts = [];
  const db = fakeDb({
    items: [
      {
        id: "line-1",
        tenant_id: OWNER,
        order_id: "ord-1",
        sku: "mug",
        quantity: 1,
        seller_shipping_cost: null,
      },
    ],
  });
  const request = async (url, init) => {
    if (String(url).includes("api.goshippo.com")) return shippoSuccess(posts)(url, init);
    if (String(url).includes("/ws/api.dll"))
      return {
        ok: true,
        status: 200,
        text: async () =>
          `<?xml version="1.0"?><CompleteSaleResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Failure</Ack><Errors><LongMessage>Order already shipped</LongMessage></Errors></CompleteSaleResponse>`,
      };
    throw new Error(`unexpected request ${url}`);
  };
  const out = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
    token: "tok",
    shippoToken: "ship-tok",
    request,
    shippoRequest: request,
  });
  assert.equal(out.state, "purchased");
  assert.match(out.message, /Tracking upload failed \(Order already shipped\) — add it in Seller Hub\./);
  assert.equal(db.state.shipping_plans[0].plan.shippo.trackingUploadError, "Order already shipped");
  assert.equal(db.state.label_purchases.length, 1);
  assert.equal(Number(db.state.label_purchases[0].amount), 9);
  assert.equal(db.state.orders[0].tracking_number, "94001");
  assert.equal(db.state.orders[0].order_status, "shipped");
  assert.match(String(db.state.shipping_plans[0].plan.shippo.purchasedAt), /^20\d\d-/);
});

test("an order that already has tracking is refused before any money moves", async () => {
  const db = fakeDb({ orders: [orderRow({ tracking_number: "1ZOLD" })] });
  const out = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
    token: "tok",
    shippoToken: "ship-tok",
    request: async () => {
      throw new Error("must not call any API");
    },
    shippoRequest: async () => {
      throw new Error("must not call any API");
    },
  });
  assert.equal(out.state, "failed");
  assert.match(out.message, /already carries tracking \(1ZOLD\); nothing was bought/);
});

test("a canceled, refunded or already shipped order never buys a label", async () => {
  for (const order_status of ["cancelled", "cancel_requested", "refunded", "shipped"]) {
    const db = fakeDb({ orders: [orderRow({ order_status })] });
    const fail = async () => {
      throw new Error("must not call any API");
    };
    const out = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", { token: "tok", shippoToken: "ship-tok", request: fail, shippoRequest: fail });
    assert.equal(out.state, "failed");
    assert.match(out.message, new RegExp(`already marked ${order_status}, so no label was bought`));
  }
});

test("without a Shippo token the plan fails closed with a plain reason", async () => {
  const db = fakeDb();
  const saved = process.env.SHIPPO_API_TOKEN;
  delete process.env.SHIPPO_API_TOKEN;
  try {
    const out = await labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
      token: "tok",
      request: async () => {
        throw new Error("must not call any API");
      },
      shippoRequest: async () => {
        throw new Error("must not call any API");
      },
    });
    assert.equal(out.state, "failed");
    assert.match(out.message, /Shippo is not connected, so nothing was bought/);
  } finally {
    if (saved !== undefined) process.env.SHIPPO_API_TOKEN = saved;
  }
});

test("decline suppresses the plan and a decided plan cannot be approved", async () => {
  const db = fakeDb();
  const declined = await decide(db, OWNER, DATE, "plan-1", false);
  assert.equal(declined.state, "declined");
  assert.equal(db.state.shipping_plans[0].state, "declined");
  await assert.rejects(decide(db, OWNER, DATE, "plan-1", false), /Review plan/);
  await assert.rejects(
    labelBuyer.approveAndBuy(db, OWNER, DATE, "plan-1", {
      token: "tok",
      shippoToken: "ship-tok",
      request: async () => ({}),
      shippoRequest: async () => ({}),
    }),
    /Review plan/,
  );
});
