const test = require("node:test");
const assert = require("node:assert/strict");
const { orderRow, planOrders, ordersStep, fetchRecentEbayOrders } = require("../lib/ebayOrderSync");
const { plans } = require("../lib/buddy/shippingSaver");

const ebayOrder = (over = {}) => ({
  orderId: "11-222-333", creationDate: "2026-12-14T10:00:00.000Z",
  orderFulfillmentStatus: "NOT_STARTED", orderPaymentStatus: "PAID", cancelStatus: { cancelState: "NONE_REQUESTED" },
  buyer: { username: "buyer-x" }, pricingSummary: { total: { value: "17.98", currency: "USD" } },
  fulfillmentStartInstructions: [{ maxEstimatedDeliveryDate: "2026-12-26T08:00:00.000Z",
    shippingStep: { shipTo: { fullName: "Pat Example", contactAddress: { addressLine1: "1 Test St", city: "Boston", stateOrProvince: "MA", postalCode: "02101", countryCode: "US" } } } }],
  lineItems: [{ lineItemId: "L1", legacyItemId: "900", title: "Toy blaster", quantity: 1, lineItemCost: { value: "12.99" },
    lineItemFulfillmentInstructions: { shipByDate: "2026-12-17T08:00:00.000Z" } }],
  ...over,
});
const shippedOrder = (over = {}) => ebayOrder({ orderFulfillmentStatus: "FULFILLED", ...over });
const products = [{ sku: "EBAY-900", ebay_listing_id: "900" }];

/** Just enough of the REST client: one orders table, unique on the order id. */
function fakeRest({ orders = [], failItems = false } = {}) {
  const state = { orders: orders.map((o) => ({ ...o })), writes: [], failItems };
  const rest = async (path, opts = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (method === "GET") return state.orders.map((o) => ({ ...o }));
    state.writes.push({ method, path, body });
    if (path.startsWith("order_items")) {
      if (state.failItems) throw new Error("items refused");
      for (const line of body) state.orders.find((o) => o.id === line.order_id).order_items.push(line);
      return null;
    }
    if (method === "POST") { const row = { ...body, id: `id-${state.orders.length + 1}`, order_items: [] }; state.orders.push(row); return [row]; }
    const id = path.match(/[?&]id=eq\.([^&]+)/)[1];
    Object.assign(state.orders.find((o) => o.id === id), body);
    return null;
  };
  return { rest, state };
}
const run = (db, ebayOrders, extra = {}) => ordersStep({ tenantId: "t1", products, rest: db.rest,
  deps: { getToken: async () => "tok", fetchOrders: async () => ebayOrders, fetchTracking: async () => ({ tracking_number: "94001", carrier: "USPS", shipped_at: "2026-12-15T12:00:00.000Z" }), ...extra } });

test("a paid order is saved with its item matched to the saved SKU and the address the label needs", () => {
  const { order, items } = orderRow(ebayOrder(), new Map([["900", "EBAY-900"]]));
  assert.equal(order.order_status, "paid");
  assert.equal(order.total_price, 17.98);
  assert.equal(order.sold_at, "2026-12-14T10:00:00.000Z");
  assert.equal(order.ship_address_line1, "1 Test St");
  assert.deepEqual(order.raw_data, { maxEstimatedDeliveryDate: "2026-12-26T08:00:00.000Z", shipByDate: "2026-12-17T08:00:00.000Z" });
  assert.deepEqual(items, [{ sku: "EBAY-900", title: "Toy blaster", quantity: 1, unit_price: 12.99, subtotal: 12.99, marketplace_item_id: "900" }]);
});

test("canceled, refunded, cancel-requested and shipped orders get their own status and no buyer details", () => {
  const cases = [
    [ebayOrder({ cancelStatus: { cancelState: "CANCELED" }, orderPaymentStatus: "FULLY_REFUNDED" }), "cancelled"],
    [ebayOrder({ cancelStatus: { cancelState: "IN_PROGRESS" } }), "cancel_requested"],
    [shippedOrder({ orderPaymentStatus: "FULLY_REFUNDED" }), "refunded"],
    [shippedOrder(), "shipped"],
  ];
  for (const [order, status] of cases) {
    const row = orderRow(order, new Map()).order;
    assert.equal(row.order_status, status);
    assert.equal(row.buyer_name, null);
    assert.equal(row.ship_address_line1, null);
    assert.ok(!JSON.stringify(row).includes("buyer-x"));
  }
  assert.equal(orderRow(ebayOrder({ orderPaymentStatus: "PENDING" }), new Map()), null);
});

test("a second run changes nothing, and shipping later adds tracking and wipes the address", async () => {
  const db = fakeRest();
  assert.equal((await run(db, [ebayOrder()])).saved.length, 1);
  const writes = db.state.writes.length;
  assert.equal(await run(db, [ebayOrder()]), null);
  assert.equal(db.state.writes.length, writes);
  const out = await run(db, [shippedOrder()]);
  assert.deepEqual(out.updated, [{ orderId: "11-222-333", from: "paid", to: "shipped" }]);
  assert.equal(db.state.orders[0].tracking_number, "94001");
  assert.equal(db.state.orders[0].ship_address_line1, null);
  assert.equal(db.state.orders[0].buyer_name, null);
  assert.equal(db.state.orders.length, 1);
  assert.equal(await run(db, [shippedOrder()]), null);
});

test("an order BossListers already shipped is not put back to unshipped while eBay catches up", async () => {
  const db = fakeRest({ orders: [{ id: "a", marketplace_order_id: "11-222-333", order_status: "shipped", tracking_number: "1Z", order_items: [{ id: 1 }] }] });
  assert.equal(await run(db, [ebayOrder()]), null);
  const out = await run(db, [ebayOrder({ cancelStatus: { cancelState: "CANCELED" } })]);
  assert.equal(out.updated[0].to, "cancelled");
  assert.equal(db.state.orders[0].tracking_number, "1Z");
});

test("missing currency from eBay stays null and existing orders without currency are filled on sync", async () => {
  const noCurr = orderRow(ebayOrder({ pricingSummary: { total: { value: "10.00" } } }), new Map()).order;
  assert.equal(noCurr.currency, null);
  const db = fakeRest({
    orders: [{ id: "old-1", marketplace_order_id: "11-222-333", order_status: "paid", currency: null, tracking_number: null, order_items: [{ id: 1 }] }],
  });
  await run(db, [ebayOrder({ pricingSummary: { total: { value: "17.98", currency: "CAD" } } })]);
  assert.equal(db.state.orders[0].currency, "CAD");
});

test("an order saved without its items gets them on the next run", async () => {
  const db = fakeRest({ failItems: true });
  const first = await run(db, [ebayOrder()]);
  assert.equal(first.failed.length, 1);
  db.state.failItems = false;
  await run(db, [ebayOrder()]);
  assert.equal(db.state.orders.length, 1);
  assert.equal(db.state.orders[0].order_items.length, 1);
});

test("missing tracking never loses the order, and a failed eBay read is reported, not thrown", async () => {
  const db = fakeRest();
  const out = await run(db, [shippedOrder()], { fetchTracking: async () => { throw new Error("HTTP 500"); } });
  assert.equal(out.saved.length, 1);
  assert.equal(db.state.orders[0].order_status, "shipped");
  const bad = await run(fakeRest(), [], { fetchOrders: async () => { throw new Error("HTTP 400"); } });
  assert.match(bad.failed[0].reason, /orders.*HTTP 400/i);
});

test("the plan says what is new without writing", () => {
  const plan = planOrders({ ebayOrders: [ebayOrder(), shippedOrder({ orderId: "2" })], existing: [], products });
  assert.deepEqual(plan.add.map((p) => p.order.order_status), ["paid", "shipped"]);
});

test("the eBay order read never asks for a time in the future", async () => {
  let url;
  await fetchRecentEbayOrders({ token: "t", days: 90, fetchImpl: async (u) => { url = u; return { ok: true, json: async () => ({ orders: [], total: 0 }) }; } });
  const end = decodeURIComponent(url).match(/\.\.([^\]]+)\]/)[1];
  assert.ok(Date.parse(end) <= Date.now() - 30_000);       // eBay answers 400 when the end is "now"
});

test("a shipped order without a tracking number is never offered a label", () => {
  const order = { marketplace: "ebay", marketplace_order_id: "2", order_status: "shipped", tracking_number: null, order_items: [{ sku: "EBAY-900", quantity: 1 }] };
  const weighed = [{ sku: "EBAY-900", weight: 1, weight_lb: 1 }];
  const out = plans({ orders: [order], products: weighed, labels: [] });
  assert.equal(out.plans.length + out.skipped.length, 0);
});

test("the order currency is saved as eBay sent it, filled in on old orders, and never guessed", () => {
  const { planOrders } = require("../lib/ebayOrderSync");
  const sale = (orderId, currency) => ({
    orderId, orderPaymentStatus: "PAID", orderFulfillmentStatus: "NOT_STARTED", creationDate: "2026-12-10T10:00:00.000Z",
    pricingSummary: { total: { value: "10.00", ...(currency ? { currency } : {}) } },
    lineItems: [{ lineItemId: "1", title: "Card", quantity: 1, legacyItemId: "9", lineItemCost: { value: "10.00" } }],
  });
  const plan = planOrders({
    ebayOrders: [sale("new-cad", "CAD"), sale("new-none"), sale("old-blank", "USD"), sale("old-set", "USD")],
    existing: ["old-blank", "old-set"].map((id) => ({
      id, marketplace_order_id: id, order_status: "paid", currency: id === "old-set" ? "USD" : null, order_items: [{ id: 1 }],
    })),
  });
  assert.deepEqual(plan.add.map(({ order }) => order.currency), ["CAD", null]);
  assert.deepEqual(plan.fillCurrency.map(({ id, order }) => [id, order.currency]), [["old-blank", "USD"]]);
});
