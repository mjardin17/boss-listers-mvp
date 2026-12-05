const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { buildInbox } = loadTsModule("lib/assistant/inbox.ts");
const { buildStoreStatus } = loadTsModule("lib/assistant/stores/status.ts");
const { attributeEmail } = loadTsModule("lib/assistant/stores/emailIntake.ts");
const { normalizeTikTokMessage } = loadTsModule("lib/assistant/sources/tiktokShop.ts");
const { normalizeMetaMessage } = loadTsModule("lib/assistant/sources/meta.ts");
const { recipientForConversation } = loadTsModule("lib/assistant/sources/recipients.ts");

const NOW = new Date("2026-12-01T12:00:00.000Z");

/** An eBay message, as the Commerce Message API gives it. */
function ebayMessage(over) {
  return {
    id: "ebay:conv1",
    source: "ebay",
    conversationId: "conv1",
    subject: "Question about the sneakers",
    body: "Are the Nike sneakers still available?",
    from: "Sam Buyer",
    to: "you",
    receivedAt: "2026-12-01T08:00:00.000Z",
    unread: true,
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

/** An email from a store, already filed under that store. */
function filedEmail(input) {
  const filed = attributeEmail({
    id: input.id,
    from: input.from,
    subject: input.subject,
    body: input.body,
    links: input.links || [],
    receivedAt: input.receivedAt,
    unread: input.unread ?? false,
  });
  return {
    id: input.id,
    source: filed.store,
    conversationId: filed.conversationId,
    subject: input.subject,
    body: input.body,
    from: input.from,
    to: "you",
    receivedAt: input.receivedAt,
    unread: input.unread ?? false,
    direction: "in",
    orderId: null,
    itemTitle: filed.itemTitle,
    itemUrl: null,
    buyer: filed.buyer || null,
    listingId: filed.listingId,
    openUrl: filed.openUrl,
    kind: filed.kind,
    via: "email",
    links: input.links || [],
  };
}

test("an eBay message, an Etsy email and a TikTok Shop message all land in one inbox", () => {
  const tiktok = normalizeTikTokMessage({
    conversation: { id: "tconv1", unread_count: 1, participants: [{ role: "BUYER", nickname: "Robin" }] },
    message: {
      id: "tmsg1",
      type: "TEXT",
      content: '{"content":"Is this watch still available?"}',
      create_time: 1700000000,
      sender: { role: "BUYER", nickname: "Robin" },
    },
  });

  const messages = [
    ebayMessage({}),
    filedEmail({
      id: "email:1",
      from: "Etsy <order@etsy.com>",
      subject: "New message from Alex",
      body: "Hi, I am interested in the blue vase. https://www.etsy.com/listing/987654321",
      links: ["https://www.etsy.com/listing/987654321"],
      receivedAt: "2026-12-01T09:00:00.000Z",
    }),
    tiktok,
  ];

  const stores = buildStoreStatus({
    probes: [
      { id: "ebay", connected: true },
      { id: "tiktok_shop", connected: true },
      { id: "facebook_page", connected: false, error: "not set up" },
      { id: "instagram", connected: false, error: "not set up" },
    ],
    mailReady: true,
  });

  const inbox = buildInbox({ messages, stores, now: NOW });

  assert.equal(inbox.conversations.length, 3);
  const byStore = Object.fromEntries(inbox.conversations.map((c) => [c.store, c]));
  assert.equal(byStore.ebay.buyer, "Sam Buyer");
  assert.equal(byStore.etsy.buyer, "Alex");
  assert.equal(byStore.tiktok_shop.buyer, "Robin");

  // The Etsy email kept the link that opens the chat on Etsy.
  assert.equal(byStore.etsy.openUrl, "https://www.etsy.com/listing/987654321");
  assert.equal(byStore.etsy.via, "email");
  assert.equal(byStore.ebay.via, "api");
});

test("the store panel says Connected, Email only and Not connected", () => {
  const stores = buildStoreStatus({
    probes: [
      { id: "ebay", connected: true },
      { id: "tiktok_shop", connected: true },
      { id: "facebook_page", connected: false, error: "FB_PAGE_ID is not set" },
      { id: "instagram", connected: false, error: "FB_PAGE_ID is not set" },
    ],
    mailReady: true,
  });
  const byId = Object.fromEntries(stores.map((store) => [store.id, store]));
  assert.equal(byId.ebay.state, "connected");
  assert.equal(byId.tiktok_shop.state, "connected");
  assert.equal(byId.etsy.state, "email_only");
  assert.equal(byId.whatnot.state, "email_only");
  assert.equal(byId.amazon.state, "email_only");
  assert.equal(byId.shopify.state, "email_only");
  assert.equal(byId.facebook_page.state, "error");
  assert.equal(byId.facebook_page.connectSteps.length > 0, true);
});

test("a store that has no message API cannot be sent to, so it says so", () => {
  const stores = buildStoreStatus({ probes: [], mailReady: true });
  const byId = Object.fromEntries(stores.map((store) => [store.id, store]));
  assert.equal(byId.etsy.sendMode, "manual");
  assert.equal(byId.etsy.inboxUrl, "https://www.etsy.com/your/purchases/messages");
  assert.equal(byId.ebay.sendMode, "api");
});

test("a Meta message lands in the inbox under the right store", () => {
  const message = normalizeMetaMessage({
    store: "instagram",
    conversationId: "igconv1",
    message: { id: "igm1", message: "Do you ship to Canada?", from: "igbuyer", created_time: "1700000000" },
  });
  const inbox = buildInbox({
    messages: [message],
    stores: buildStoreStatus({ probes: [{ id: "instagram", connected: true }], mailReady: false }),
    now: NOW,
  });
  assert.equal(inbox.conversations.length, 1);
  assert.equal(inbox.conversations[0].store, "instagram");
  assert.equal(inbox.conversations[0].manualReplyOnly, false);
});

test("the same buyer on two stores is one buyer, and both chats are kept", () => {
  const messages = [
    ebayMessage({ id: "ebay:conv1", buyer: "Sam Buyer" }),
    filedEmail({
      id: "email:1",
      from: "Etsy <order@etsy.com>",
      subject: "New message from Sam Buyer",
      body: "Hi Sam Buyer, is the vase still available?",
      receivedAt: "2026-12-01T09:00:00.000Z",
    }),
  ];
  const inbox = buildInbox({
    messages,
    stores: buildStoreStatus({ probes: [{ id: "ebay", connected: true }], mailReady: true }),
    now: NOW,
  });
  assert.equal(inbox.conversations.length, 2);
  assert.equal(inbox.buyers.length, 1);
  assert.deepEqual(inbox.buyers[0].stores.sort(), ["ebay", "etsy"]);
  assert.equal(inbox.buyers[0].messageCount, 2);
});

test("a reply to a store with no message API is marked for the owner to do by hand", () => {
  const messages = [
    filedEmail({
      id: "email:1",
      from: "Whatnot <no-reply@whatnot.com>",
      subject: "You have a new message",
      body: "Hi Sam Buyer, can you ship tomorrow?",
      receivedAt: "2026-12-01T09:00:00.000Z",
    }),
  ];
  const inbox = buildInbox({
    messages,
    stores: buildStoreStatus({ probes: [], mailReady: true }),
    now: NOW,
  });
  const conversation = inbox.conversations[0];
  assert.equal(conversation.store, "whatnot");
  assert.equal(conversation.manualReplyOnly, true);
  const recipient = recipientForConversation(conversation);
  assert.equal(recipient.canSend, false);
  assert.ok(recipient.openUrl);
});

test("a reply to eBay can be sent through the API", () => {
  const inbox = buildInbox({
    messages: [ebayMessage({})],
    stores: buildStoreStatus({ probes: [{ id: "ebay", connected: true }], mailReady: false }),
    now: NOW,
  });
  const conversation = inbox.conversations[0];
  const recipient = recipientForConversation(conversation);
  assert.equal(recipient.canSend, true);
  assert.equal(recipient.id, "conv1");
});

test("a buyer waiting too long is called out, and the limit can be changed", () => {
  const old = new Date(NOW.getTime() - 30 * 60 * 60 * 1000).toISOString();
  const messages = [ebayMessage({ receivedAt: old })];
  const stores = buildStoreStatus({ probes: [{ id: "ebay", connected: true }], mailReady: false });

  const atTwelve = buildInbox({ messages, stores, waitHours: 12, now: NOW });
  assert.equal(atTwelve.overdue.length, 1);

  const atTwoDays = buildInbox({ messages, stores, waitHours: 48, now: NOW });
  assert.equal(atTwoDays.overdue.length, 0);
  assert.equal(atTwoDays.waitHours, 48);
});

test("the waiting count for the morning list is given for every store", () => {
  const messages = [
    ebayMessage({ id: "ebay:conv1", buyer: "Sam Buyer" }),
    ebayMessage({ id: "ebay:conv2", conversationId: "conv2", buyer: "Alex Buyer" }),
  ];
  const stores = buildStoreStatus({ probes: [{ id: "ebay", connected: true }], mailReady: true });
  const inbox = buildInbox({ messages, stores, now: NOW });
  assert.equal(inbox.unansweredByStore.ebay, 2);
  assert.equal(inbox.unansweredByStore.etsy, 0);
  assert.equal(inbox.stores.find((store) => store.id === "ebay").unanswered, 2);
});
