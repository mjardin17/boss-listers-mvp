const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const {
  normalizeEbayConversation,
  normalizeEbayOrder,
  normalizeEbayFulfillment,
  normalizeEbayInventoryItem,
  ebayConnection,
} = loadTsModule("lib/assistant/sources/ebay.ts");
const { normalizeWhatnotOrder, whatnotConnection, WHATNOT_NO_MESSAGES } = loadTsModule(
  "lib/assistant/sources/whatnot.ts",
);
const { normalizeMailMessage, htmlToText, extractPlainText, readMailSettings, emailConnection } = loadTsModule(
  "lib/assistant/sources/email.ts",
);

test("an eBay conversation becomes a buyer message", () => {
  const message = normalizeEbayConversation({
    conversationId: "c123",
    conversationTitle: "Question about the shoes",
    conversationStatus: "ACTIVE",
    unreadCount: 2,
    createdDate: "2026-11-24T09:00:00Z",
    latestMessage: {
      messageBody: "Are those still available?",
      senderUsername: "jbuyer",
      recipientUsername: "seller",
      createdDate: "2026-11-24T09:05:00Z",
    },
  });
  assert.equal(message.id, "ebay:c123");
  assert.equal(message.source, "ebay");
  assert.equal(message.body, "Are those still available?");
  assert.equal(message.from, "jbuyer");
  assert.equal(message.unread, true);
  assert.equal(message.receivedAt, "2026-11-24T09:05:00Z");
});

test("an eBay conversation with nothing in it is skipped, not faked", () => {
  assert.equal(normalizeEbayConversation(null), null);
  assert.equal(normalizeEbayConversation({ conversationId: "" }), null);
  assert.equal(normalizeEbayConversation({ conversationId: "c1" }), null);
});

test("an eBay order becomes an order record", () => {
  const order = normalizeEbayOrder({
    orderId: "o1",
    orderStatus: "AWAITING_SHIPMENT",
    buyerUsername: "jbuyer",
    createdDate: "2026-11-24T10:00:00Z",
    shipByDate: "2026-11-26T10:00:00Z",
    orderTotal: { value: 42.5, currency: "USD" },
    orderItems: [{ title: "Blue sneakers", quantity: 2 }],
  });
  assert.equal(order.id, "ebay:o1");
  assert.equal(order.itemTitle, "Blue sneakers");
  assert.equal(order.itemCount, 2);
  assert.equal(order.total, 42.5);
  assert.equal(order.currency, "USD");
  assert.equal(order.needsShipping, true);
});

test("an eBay order that is already on its way does not need shipping again", () => {
  const order = normalizeEbayOrder({ orderId: "o2", orderStatus: "SHIPPED", orderItems: [] });
  assert.equal(order.needsShipping, false);
  assert.equal(order.itemCount, 0);
});

test("an eBay fulfillment order becomes a record too", () => {
  const order = normalizeEbayFulfillment({
    orderId: "o3",
    fulfillmentStatus: "AWAITING_SHIPMENT",
    buyerUsername: "jbuyer",
    creationDate: "2026-11-23T10:00:00Z",
    lastUpdatedDate: "2026-11-24T10:00:00Z",
    lineItems: [{ title: "Toy car", quantity: 1 }],
  });
  assert.equal(order.id, "ebay:o3");
  assert.equal(order.needsShipping, true);
  assert.equal(order.placedAt, "2026-11-23T10:00:00Z");
  assert.equal(order.itemTitle, "Toy car");
});

test("only items at or under the alert level are called low", () => {
  const low = normalizeEbayInventoryItem({ sku: "SKU-1", availableQuantity: 2, product: { title: "Mug" } }, 2);
  assert.equal(low.title, "Mug");
  assert.equal(low.quantity, 2);
  assert.equal(low.threshold, 2);
  assert.equal(normalizeEbayInventoryItem({ sku: "SKU-2", availableQuantity: 9 }, 2), null);
  assert.equal(normalizeEbayInventoryItem({ sku: "", availableQuantity: 0 }, 2), null);
});

test("an eBay account that is not set up says so, and does not claim any ability", () => {
  const connection = ebayConnection("not_connected", "eBay is not connected on this server.");
  assert.equal(connection.state, "not_connected");
  assert.deepStrictEqual(connection.capabilities, []);
  assert.deepStrictEqual(connection.missing, ["messages", "orders", "inventory"]);
});

test("a Whatnot order becomes an order record", () => {
  const order = normalizeWhatnotOrder({
    id: "w1",
    status: "pending_fulfillment",
    buyer: { username: "wbuyer", display_name: "W Buyer" },
    amounts: { total: { amount: "18.00", currency: "USD" } },
    created_at: "2026-11-24T11:00:00Z",
  });
  assert.equal(order.id, "whatnot:w1");
  assert.equal(order.buyer, "wbuyer");
  assert.equal(order.total, 18);
  assert.equal(order.needsShipping, true);
});

test("a completed Whatnot order does not need shipping", () => {
  const order = normalizeWhatnotOrder({ id: "w2", status: "completed" });
  assert.equal(order.needsShipping, false);
});

test("Whatnot says plainly that its API has no buyer messages", () => {
  const connection = whatnotConnection("connected", WHATNOT_NO_MESSAGES);
  assert.deepStrictEqual(connection.missing, ["messages"]);
  assert.deepStrictEqual(connection.capabilities, ["orders", "inventory"]);
  assert.match(connection.detail, /does not carry buyer messages/);
});

test("an email becomes a buyer message", () => {
  const message = normalizeMailMessage({
    uid: 12,
    subject: "Re: order 55",
    from: "buyer@example.com",
    to: "me@example.com",
    date: "2026-11-24T12:00:00Z",
    text: "Can you send it tomorrow?",
    seen: false,
  });
  assert.equal(message.id, "email:12");
  assert.equal(message.source, "email");
  assert.equal(message.unread, true);
  assert.equal(message.body, "Can you send it tomorrow?");
});

test("an email with no text at all is skipped", () => {
  assert.equal(normalizeMailMessage({ uid: 13 }), null);
});

test("HTML mail is turned into plain text", () => {
  const html = "<div>Hello&nbsp;there</div><br><p>Can you send it?</p>";
  const text = htmlToText(html);
  assert.match(text, /Hello there/);
  assert.match(text, /Can you send it\?/);
});

test("the plain part of a raw email is found", () => {
  const raw = "From: a@b.com\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHi there\r\nI will ship tomorrow.\r\n";
  assert.match(extractPlainText(raw), /I will ship tomorrow\./);
});

test("a mailbox that is not set up is reported as not connected", () => {
  assert.equal(readMailSettings({}), null);
  assert.equal(readMailSettings({ MAIL_IMAP_HOST: "imap.example.com" }), null);
  const settings = readMailSettings({ MAIL_IMAP_HOST: "imap.example.com", MAIL_USERNAME: "me", MAIL_PASSWORD: "pw" });
  assert.equal(settings.host, "imap.example.com");
  assert.equal(settings.port, 993);
  assert.equal(settings.secure, true);
  assert.equal(settings.mailbox, "INBOX");
});

test("an email account that is not set up says so", () => {
  const connection = emailConnection("not_connected", "Email is not connected on this server.");
  assert.equal(connection.state, "not_connected");
  assert.deepStrictEqual(connection.capabilities, []);
});
