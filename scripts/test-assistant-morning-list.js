const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { buildMorningList, summarizeMorningList } = loadTsModule("lib/assistant/morningList.ts");

const NOW = new Date("2026-11-25T09:00:00.000Z");

function order(over) {
  return {
    id: "ebay:o1",
    source: "ebay",
    status: "AWAITING_SHIPMENT",
    buyer: "buyer",
    itemTitle: "Blue sneakers",
    itemCount: 1,
    total: 30,
    currency: "USD",
    placedAt: "2026-11-25T07:00:00.000Z",
    shipBy: null,
    trackingNumber: null,
    needsShipping: false,
    ...over,
  };
}

function message(over) {
  return {
    id: "ebay:c1",
    source: "ebay",
    conversationId: "c1",
    subject: "Question",
    body: "Is it available?",
    from: "buyer",
    to: "seller",
    receivedAt: "2026-11-25T08:00:00.000Z",
    unread: false,
    orderId: null,
    itemTitle: null,
    itemUrl: null,
    ...over,
  };
}

function promise(over) {
  return {
    id: "p1",
    source: "ebay",
    buyer: "buyer",
    kind: "ship_date",
    description: "ship it Friday",
    dueDate: "2026-11-27T12:00:00.000Z",
    amount: null,
    status: "open",
    sourceMessageId: null,
    draftId: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...over,
  };
}

test("only orders from the last day count as sold", () => {
  const list = buildMorningList({
    orders: [
      order({ id: "ebay:today", placedAt: "2026-11-25T07:00:00.000Z" }),
      order({ id: "ebay:old", placedAt: "2026-11-20T07:00:00.000Z" }),
    ],
    toShip: [],
    messages: [],
    lowStock: [],
    promises: [],
    connections: [],
    now: NOW,
  });
  assert.deepStrictEqual(list.sold.map((row) => row.id), ["ebay:today"]);
});

test("only orders that still need posting are in what to ship", () => {
  const list = buildMorningList({
    orders: [],
    toShip: [
      order({ id: "ebay:a", needsShipping: true }),
      order({ id: "ebay:b", needsShipping: false }),
    ],
    messages: [],
    lowStock: [],
    promises: [],
    connections: [],
    now: NOW,
  });
  assert.deepStrictEqual(list.toShip.map((row) => row.id), ["ebay:a"]);
});

test("a buyer waiting is one who wrote today or has not been read", () => {
  const list = buildMorningList({
    orders: [],
    toShip: [],
    messages: [
      message({ id: "m1", receivedAt: "2026-11-25T08:00:00.000Z", unread: false }),
      message({ id: "m2", receivedAt: "2026-11-10T08:00:00.000Z", unread: true }),
      message({ id: "m3", receivedAt: "2026-11-10T08:00:00.000Z", unread: false }),
    ],
    lowStock: [],
    promises: [],
    connections: [],
    now: NOW,
  });
  assert.deepStrictEqual(list.messagesWaiting.map((row) => row.id).sort(), ["m1", "m2"]);
});

test("the lowest stock is listed first", () => {
  const list = buildMorningList({
    orders: [],
    toShip: [],
    messages: [],
    lowStock: [
      { sku: "a", title: "A", quantity: 2, threshold: 2, source: "ebay" },
      { sku: "b", title: "B", quantity: 0, threshold: 2, source: "ebay" },
      { sku: "c", title: "C", quantity: 1, threshold: 2, source: "ebay" },
    ],
    promises: [],
    connections: [],
    now: NOW,
  });
  assert.deepStrictEqual(list.lowStock.map((row) => row.sku), ["b", "c", "a"]);
});

test("only promises that are due soon, due today or late are shown", () => {
  const list = buildMorningList({
    orders: [],
    toShip: [],
    messages: [],
    lowStock: [],
    promises: [
      promise({ id: "late", dueDate: "2026-11-20T12:00:00.000Z" }),
      promise({ id: "today", dueDate: "2026-11-25T12:00:00.000Z" }),
      promise({ id: "later", dueDate: "2026-12-20T12:00:00.000Z" }),
      promise({ id: "done", status: "done", dueDate: "2026-11-20T12:00:00.000Z" }),
    ],
    connections: [],
    now: NOW,
  });
  assert.deepStrictEqual(list.promisesDue.map((row) => row.id).sort(), ["late", "today"]);
});

test("an empty day still gives a list, not a blank page", () => {
  const list = buildMorningList({
    orders: [],
    toShip: [],
    messages: [],
    lowStock: [],
    promises: [],
    connections: [],
    now: NOW,
  });
  assert.equal(list.date, "2026-11-25");
  assert.equal(list.sold.length, 0);
  assert.ok(list.generatedAt);
});

test("the summary reads in plain words", () => {
  const summary = summarizeMorningList(
    buildMorningList({
      orders: [order({ placedAt: "2026-11-25T07:00:00.000Z" })],
      toShip: [],
      messages: [],
      lowStock: [],
      promises: [],
      connections: [],
      now: NOW,
    }),
  );
  assert.match(summary, /1 sold/);
  assert.match(summary, /0 to ship/);
});
