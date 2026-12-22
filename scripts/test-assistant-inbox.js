const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { buildInbox, buyerKey, conversationKey, waitingHoursSince, detectConversationKind, DEFAULT_WAIT_HOURS } =
  loadTsModule("lib/assistant/inbox.ts");

const NOW = new Date("2026-12-01T12:00:00.000Z");

function message(over) {
  return {
    id: "ebay:c1",
    source: "ebay",
    conversationId: "c1",
    subject: "Question about the sneakers",
    body: "Is it still available?",
    from: "Sam Buyer",
    to: "you",
    receivedAt: "2026-12-01T08:00:00.000Z",
    unread: false,
    direction: "in",
    orderId: null,
    itemTitle: null,
    itemUrl: null,
    buyer: "Sam Buyer",
    listingId: null,
    openUrl: "https://www.ebay.com/messages/",
    kind: null,
    via: "api",
    links: [],
    ...over,
  };
}

function storeStatus(id, over) {
  return {
    id,
    label: id,
    state: "connected",
    apiName: null,
    messageSource: "api",
    sendMode: "api",
    detail: "",
    connectSteps: [],
    inboxUrl: null,
    unanswered: 0,
    checkedAt: NOW.toISOString(),
    ...over,
  };
}

test("the default waiting limit is 12 hours", () => {
  assert.equal(DEFAULT_WAIT_HOURS, 12);
});

test("a buyer key is the same for the same person, whatever the spacing", () => {
  assert.equal(buyerKey("Sam Buyer"), buyerKey("sam   buyer"));
  assert.equal(buyerKey("Sam Buyer"), buyerKey("SAM BUYER"));
  assert.notEqual(buyerKey("Sam Buyer"), buyerKey("Alex Buyer"));
});

test("messages from one store conversation land in one thread", () => {
  const key = conversationKey(message({ id: "a", conversationId: "c1" }));
  assert.equal(key, conversationKey(message({ id: "b", conversationId: "c1" })));
  assert.notEqual(key, conversationKey(message({ id: "c", conversationId: "c2" })));
});

test("two emails about the same item from the same buyer are one thread", () => {
  const first = message({
    id: "email:1",
    source: "etsy",
    conversationId: null,
    buyer: "Sam Buyer",
    listingId: "123456789",
  });
  const second = message({
    id: "email:2",
    source: "etsy",
    conversationId: null,
    buyer: "Sam Buyer",
    listingId: "123456789",
  });
  assert.equal(conversationKey(first), conversationKey(second));
});

test("the wait time counts from the buyer's last message", () => {
  assert.equal(waitingHoursSince("2026-12-01T00:00:00.000Z", NOW), 12);
  assert.equal(waitingHoursSince(null, NOW), 0);
});

test("a conversation is built with the store, buyer, item and status on it", () => {
  const inbox = buildInbox({
    messages: [
      message({ id: "m1" }),
      message({
        id: "m2",
        conversationId: "c1",
        body: "Any chance you can ship tomorrow?",
        receivedAt: "2026-12-01T09:00:00.000Z",
      }),
    ],
    stores: [storeStatus("ebay")],
    now: NOW,
  });
  assert.equal(inbox.conversations.length, 1);
  const conversation = inbox.conversations[0];
  assert.equal(conversation.store, "ebay");
  assert.equal(conversation.buyer, "Sam Buyer");
  assert.equal(conversation.status, "needs_reply");
  assert.equal(conversation.via, "api");
  assert.equal(conversation.messageCount, 2);
  assert.equal(conversation.lastInboundAt, "2026-12-01T09:00:00.000Z");
});

test("a conversation the owner has answered is waiting on the buyer", () => {
  const inbox = buildInbox({
    messages: [
      message({ id: "m1" }),
      message({
        id: "m2",
        direction: "out",
        from: "you",
        body: "Yes, it is available.",
        receivedAt: "2026-12-01T10:00:00.000Z",
      }),
    ],
    stores: [storeStatus("ebay")],
    now: NOW,
  });
  assert.equal(inbox.conversations[0].status, "waiting_on_buyer");
});

test("a conversation is called out when the buyer waits past the limit", () => {
  const old = new Date(NOW.getTime() - 20 * 60 * 60 * 1000).toISOString();
  const inbox = buildInbox({
    messages: [message({ id: "m1", receivedAt: old })],
    stores: [storeStatus("ebay")],
    waitHours: 12,
    now: NOW,
  });
  assert.equal(inbox.overdue.length, 1);
  assert.equal(inbox.conversations[0].overdue, true);
  assert.equal(inbox.conversations[0].waitingHours, 20);
});

test("the waiting limit is the owner's own setting", () => {
  const old = new Date(NOW.getTime() - 20 * 60 * 60 * 1000).toISOString();
  const inbox = buildInbox({
    messages: [message({ id: "m1", receivedAt: old })],
    stores: [storeStatus("ebay")],
    waitHours: 48,
    now: NOW,
  });
  assert.equal(inbox.overdue.length, 0);
  assert.equal(inbox.waitHours, 48);
});

test("the waiting count is given for each store", () => {
  const inbox = buildInbox({
    messages: [
      message({ id: "m1", source: "ebay", conversationId: "c1" }),
      message({ id: "m2", source: "etsy", conversationId: null, buyer: "Alex" }),
      message({ id: "m3", source: "etsy", conversationId: null, buyer: "Robin" }),
    ],
    stores: [storeStatus("ebay"), storeStatus("etsy", { messageSource: "email" })],
    now: NOW,
  });
  assert.equal(inbox.unansweredByStore.ebay, 1);
  assert.equal(inbox.unansweredByStore.etsy, 2);
});

test("a conversation that is done is not counted as waiting", () => {
  const inbox = buildInbox({
    messages: [message({ id: "m1" })],
    stores: [storeStatus("ebay")],
    statusOverrides: { "ebay:c1": "done" },
    now: NOW,
  });
  assert.equal(inbox.unansweredByStore.ebay, 0);
  assert.equal(inbox.conversations[0].status, "done");
});

test("a buyer who wrote on two shops is one buyer with both shops", () => {
  const inbox = buildInbox({
    messages: [
      message({ id: "m1", source: "ebay", conversationId: "c1", buyer: "Sam Buyer" }),
      message({ id: "m2", source: "etsy", conversationId: null, buyer: "sam buyer", listingId: "999" }),
    ],
    stores: [storeStatus("ebay"), storeStatus("etsy", { messageSource: "email" })],
    now: NOW,
  });
  assert.equal(inbox.buyers.length, 1);
  assert.deepEqual(inbox.buyers[0].stores.sort(), ["ebay", "etsy"]);
  assert.equal(inbox.buyers[0].messageCount, 2);
});

test("two different buyers stay two buyers", () => {
  const inbox = buildInbox({
    messages: [
      message({ id: "m1", buyer: "Sam Buyer" }),
      message({ id: "m2", buyer: "Alex Buyer", conversationId: "c2" }),
    ],
    stores: [storeStatus("ebay")],
    now: NOW,
  });
  assert.equal(inbox.buyers.length, 2);
});

test("an email conversation keeps the link that opens the chat on the site", () => {
  const inbox = buildInbox({
    messages: [
      message({
        id: "email:1",
        source: "whatnot",
        conversationId: null,
        buyer: "Sam Buyer",
        openUrl: "https://www.whatnot.com/messages",
        via: "email",
      }),
    ],
    stores: [storeStatus("whatnot", { messageSource: "email", sendMode: "manual" })],
    now: NOW,
  });
  assert.equal(inbox.conversations[0].openUrl, "https://www.whatnot.com/messages");
  assert.equal(inbox.conversations[0].via, "email");
  assert.equal(inbox.conversations[0].manualReplyOnly, true);
});

test("the kind of a conversation is worked out from the words in it", () => {
  assert.equal(detectConversationKind([message({ body: "Would you take an offer of $20?" })]), "offer");
  assert.equal(detectConversationKind([message({ body: "I sent it back last week, I want a refund." })]), "return");
  assert.equal(detectConversationKind([message({ body: "The item arrived broken." })]), "problem");
  assert.equal(detectConversationKind([message({ body: "Will you ship by Friday?" })]), "promise");
  assert.equal(detectConversationKind([message({ body: "Is this available?" })]), "question");
});

test("the store panel carries the waiting count", () => {
  const inbox = buildInbox({
    messages: [message({ id: "m1" })],
    stores: [storeStatus("ebay")],
    now: NOW,
  });
  assert.equal(inbox.stores[0].unanswered, 1);
});
