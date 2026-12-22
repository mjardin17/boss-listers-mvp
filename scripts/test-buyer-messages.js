"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");
const { matchOrder, orderFacts, stockFacts } = loadTsModule("lib/assistant/orderMatch.ts");
const { buildMessagesFeed, projectForFeed } = loadTsModule("lib/assistant/messagesFeed.ts");
const { STEP_ORDER } = require("../lib/morningRun");

const orders = [
  {
    id: "ebay:19-11111-11111",
    status: "paid",
    buyer: "Josh Buyer",
    trackingNumber: null,
    needsShipping: true,
    itemCount: 1,
    shipBy: "2026-12-13",
  },
  {
    id: "etsy:999",
    status: "shipped",
    buyer: "joshbuyer",
    trackingNumber: "1Z999",
    needsShipping: false,
    itemCount: 2,
    shipBy: null,
  },
];

const conversation = (overrides = {}) => ({
  id: "ebay:thread-1",
  store: "ebay",
  buyer: "Josh Buyer",
  subject: "Question about item",
  itemTitle: "Blue Racer",
  itemSku: null,
  listingId: "111111111111",
  openUrl: "https://www.ebay.com/messages",
  status: "new",
  kind: "question",
  manualReplyOnly: false,
  waitingHours: 5,
  lastInboundAt: "2026-12-11T10:00:00Z",
  messages: [
    { id: "m2", direction: "out", receivedAt: "2026-12-10T09:00:00Z" },
    {
      id: "m1",
      direction: "in",
      receivedAt: "2026-12-11T10:00:00Z",
      orderId: "19-11111-11111",
      from: "Josh Buyer",
    },
  ],
  ...overrides,
});

const draft = (overrides = {}) => ({
  id: "d1",
  messageId: "m1",
  source: "ebay",
  conversationId: "ebay:thread-1",
  buyer: "Josh Buyer",
  to: "Josh Buyer",
  subject: "Re: Question",
  body: "Thanks for asking! It ships in one box.",
  provider: "gemini",
  model: "gemini",
  status: "draft",
  editedByUser: false,
  createdAt: "2026-12-11T11:00:00Z",
  updatedAt: "2026-12-11T11:00:00Z",
  approvedBody: null,
  approvedAt: null,
  sentAt: null,
  sendError: null,
  ...overrides,
});

test("matchOrder finds the order by id, id suffix, or buyer fallback", () => {
  assert.equal(matchOrder({ orderId: "19-11111-11111" }, orders).id, "ebay:19-11111-11111");
  assert.equal(matchOrder({ orderId: "999" }, orders).id, "etsy:999");
  assert.equal(matchOrder({ from: "JoshBuyer" }, orders).id, "etsy:999");
  assert.equal(matchOrder({ from: "nobody" }, orders), null);
  assert.equal(matchOrder({}, orders), null);
});

test("order and stock facts are one plain line each, honest about gaps", () => {
  assert.equal(
    orderFacts(orders[0]),
    "Order status: paid; paid and waiting to ship; ship by 2026-12-13; 1 item",
  );
  assert.equal(orderFacts(orders[1]), "Order status: shipped; tracking 1Z999; 2 items");
  assert.equal(orderFacts(null), "");
  assert.match(
    stockFacts({
      title: "Blue Racer",
      price: 25,
      condition: "Used",
      quantity: 3,
      shipping_type: "flat",
      shipping_cost: 4.5,
    }),
    /Saved listing: Blue Racer; listed at \$25\.00; condition Used; 3 in stock; buyer pays \$4\.50 shipping/,
  );
  assert.equal(stockFacts({ title: "Mystery" }), "Saved listing: Mystery");
  assert.equal(stockFacts(null), "");
});

test("the feed lists waiting conversations that already have a usable draft", () => {
  const items = buildMessagesFeed(
    [
      conversation(),
      conversation({
        id: "ebay:thread-2",
        buyer: "Ann",
        messages: [{ id: "m9", direction: "in", receivedAt: "2026-12-11T12:00:00Z" }],
        waitingHours: 9,
      }),
      conversation({ id: "ebay:thread-3", status: "done" }),
      conversation({
        id: "ebay:thread-4",
        messages: [{ id: "m4", direction: "in", receivedAt: "2026-12-11T08:00:00Z" }],
      }),
    ],
    [
      draft(),
      draft({ id: "d2", messageId: "m9", to: "Ann", body: "Hi Ann!", updatedAt: "2026-12-11T12:30:00Z" }),
      draft({ id: "d3", messageId: "m4", status: "discarded" }),
    ],
  );
  assert.deepEqual(
    items.map((i) => i.id),
    ["d2", "d1"],
  );
  assert.equal(items[0].buyer, "Ann");
  assert.equal(items[1].storeLabel, "eBay");
  assert.equal(items[1].canSend, true);
  assert.equal(items[1].openUrl, "https://www.ebay.com/messages");
  assert.equal(items[1].status, "draft");
  const manual = buildMessagesFeed([conversation({ manualReplyOnly: true })], [draft()]);
  assert.equal(manual[0].canSend, false);
  const approved = buildMessagesFeed([conversation()], [draft({ status: "approved", approvedBody: "x" })]);
  assert.equal(approved.length, 1);
  const sent = buildMessagesFeed([conversation()], [draft({ status: "sent" })]);
  assert.deepEqual(sent, []);
});

test("the Shelfline projection drops buyer names but keeps the actionable parts", () => {
  const items = buildMessagesFeed([conversation()], [draft()]);
  const projected = projectForFeed(items);
  assert.equal("buyer" in projected[0], false);
  assert.equal(projected[0].body, items[0].body);
  assert.equal(projected[0].id, items[0].id);
  assert.equal(projected[0].subject, items[0].subject);
});

test("the new steps sit between the reply drafts and the repeat buyers", () => {
  assert.ok(STEP_ORDER.indexOf("buyer_replies") < STEP_ORDER.indexOf("postorder_watch"));
  assert.ok(STEP_ORDER.indexOf("postorder_watch") < STEP_ORDER.indexOf("shipping_saver"));
  assert.ok(STEP_ORDER.indexOf("bundle_offers") < STEP_ORDER.indexOf("offer_responder"));
  assert.ok(STEP_ORDER.indexOf("offer_responder") < STEP_ORDER.indexOf("repeat_buyers"));
});
