const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { STORES, STORE_BY_ID } = loadTsModule("lib/assistant/stores/registry.ts");
const { classifyEmail, detectStore, detectKind, extractBuyer, extractListingId, extractItemTitle, extractOpenUrl } =
  loadTsModule("lib/assistant/stores/emailIntake.ts");
const { buildStoreStatus, storeStateLabel, apiSendStores, manualSendStores } =
  loadTsModule("lib/assistant/stores/status.ts");

const REQUIRED_STORES = [
  "ebay",
  "whatnot",
  "etsy",
  "mercari",
  "poshmark",
  "depop",
  "facebook_marketplace",
  "facebook_page",
  "instagram",
  "tiktok_shop",
  "bonanza",
  "amazon",
  "shopify",
  "storefront",
  "email",
];

test("every store the owner sells on is listed", () => {
  for (const id of REQUIRED_STORES) {
    assert.ok(STORE_BY_ID[id], `${id} should be in the store list`);
  }
  assert.equal(STORES.length, REQUIRED_STORES.length);
});

test("only stores with a real message API are marked as reading by API", () => {
  const byApi = STORES.filter((store) => store.messageSource === "api").map((store) => store.id).sort();
  assert.deepEqual(byApi, ["bonanza", "ebay", "email", "facebook_page", "instagram", "tiktok_shop"]);
});

test("only stores with a real send API are marked as able to send", () => {
  const canSend = apiSendStores().sort();
  assert.deepEqual(canSend, ["bonanza", "ebay", "email", "facebook_page", "instagram", "tiktok_shop"]);
  const byHand = manualSendStores().sort();
  assert.ok(byHand.includes("etsy"));
  assert.ok(byHand.includes("whatnot"));
  assert.ok(byHand.includes("amazon"));
  assert.ok(byHand.includes("shopify"));
  assert.ok(byHand.includes("mercari"));
  assert.ok(byHand.includes("poshmark"));
  assert.ok(byHand.includes("depop"));
  assert.ok(byHand.includes("facebook_marketplace"));
  assert.ok(byHand.includes("storefront"));
});

test("a store with no message API says so, and says where to open the chat", () => {
  for (const store of STORES) {
    if (store.messageSource === "api") continue;
    assert.ok(store.note.length > 10, `${store.id} should say why it is email only`);
    assert.ok(store.inboxUrl, `${store.id} should have a link to open the chat`);
    assert.ok(store.emailRules.length > 0, `${store.id} should have a rule to spot its emails`);
  }
});

test("a store with a message API names the API it uses", () => {
  assert.ok(STORE_BY_ID.ebay.apiName.includes("Commerce Message API"));
  assert.ok(STORE_BY_ID.facebook_page.apiName.includes("Conversations API"));
  assert.ok(STORE_BY_ID.instagram.apiName.includes("Instagram"));
  assert.ok(STORE_BY_ID.tiktok_shop.apiName.includes("Customer Service API"));
});

test("a store panel shows Connected, Email only or Not connected", () => {
  const stores = buildStoreStatus({
    probes: [{ id: "ebay", connected: true }],
    mailReady: false,
  });
  const byId = Object.fromEntries(stores.map((store) => [store.id, store]));
  assert.equal(byId.ebay.state, "connected");
  assert.equal(byId.etsy.state, "not_connected");
  assert.equal(storeStateLabel("connected"), "Connected");
  assert.equal(storeStateLabel("email_only"), "Email only");
  assert.equal(storeStateLabel("not_connected"), "Not connected");
});

test("a store with no message API becomes Email only once the mailbox is on", () => {
  const stores = buildStoreStatus({
    probes: [{ id: "ebay", connected: true }],
    mailReady: true,
  });
  const byId = Object.fromEntries(stores.map((store) => [store.id, store]));
  assert.equal(byId.etsy.state, "email_only");
  assert.equal(byId.whatnot.state, "email_only");
  assert.equal(byId.amazon.state, "email_only");
  assert.equal(byId.shopify.state, "email_only");
  assert.equal(byId.email.state, "connected");
});

test("a store that is set up but did not answer says so", () => {
  const stores = buildStoreStatus({
    probes: [{ id: "ebay", connected: false, error: "eBay did not answer" }],
    mailReady: true,
  });
  const ebay = stores.find((store) => store.id === "ebay");
  assert.equal(ebay.state, "error");
});

test("a store that is not connected says what the owner has to do", () => {
  const stores = buildStoreStatus({
    probes: [],
    mailReady: false,
  });
  const etsy = stores.find((store) => store.id === "etsy");
  assert.equal(etsy.state, "not_connected");
  assert.ok(etsy.connectSteps.length > 0);
  assert.ok(etsy.connectSteps.join(" ").toLowerCase().includes("email"));
});

/* ------------------------------------------------------ email filing */

test("an Etsy email is filed under Etsy", () => {
  const result = detectStore({
    from: "Etsy <order@etsy.com>",
    subject: "New message from Alex about your listing",
    body: "Hi, is this still available?",
  });
  assert.equal(result.store, "etsy");
});

test("a Whatnot email is filed under Whatnot", () => {
  const result = detectStore({
    from: "Whatnot <no-reply@whatnot.com>",
    subject: "You have a new message",
    body: "Sam Buyer sent you a message.",
  });
  assert.equal(result.store, "whatnot");
});

test("a Poshmark email is filed under Poshmark", () => {
  const result = detectStore({
    from: "Poshmark <noreply@poshmark.com>",
    subject: "New offer on your bundle",
    body: "Alex offered $40 for your listing.",
  });
  assert.equal(result.store, "poshmark");
});

test("a Mercari email is filed under Mercari", () => {
  const result = detectStore({
    from: "Mercari <noreply@mercari.com>",
    subject: "New message about your listing",
    body: "Hi there.",
  });
  assert.equal(result.store, "mercari");
});

test("a Depop email is filed under Depop", () => {
  const result = detectStore({
    from: "Depop <no-reply@depop.com>",
    subject: "You have a new message",
    body: "Hello, can you ship on Monday?",
  });
  assert.equal(result.store, "depop");
});

test("a Bonanza email is filed under Bonanza", () => {
  const result = detectStore({
    from: "Bonanza <noreply@bonanza.com>",
    subject: "You received an offer",
    body: "Alex made an offer.",
  });
  assert.equal(result.store, "bonanza");
});

test("an Amazon email is filed under Amazon", () => {
  const result = detectStore({
    from: "Amazon <no-reply@marketplace.amazon.com>",
    subject: "A customer sent you a message",
    body: "Hi, where is my order?",
  });
  assert.equal(result.store, "amazon");
});

test("a Shopify email is filed under Shopify", () => {
  const result = detectStore({
    from: "Shopify <notifications@shopify.com>",
    subject: "New message in your inbox",
    body: "A customer wrote to you.",
  });
  assert.equal(result.store, "shopify");
});

test("a Facebook Marketplace email is not filed as a Facebook Page chat", () => {
  const result = detectStore({
    from: "Facebook <notifications@facebookmail.com>",
    subject: "Your Marketplace listing has a new message",
    body: "Sam Buyer sent a message about your item.",
  });
  assert.equal(result.store, "facebook_marketplace");
});

test("an email with no store in it stays a plain email", () => {
  const result = detectStore({
    from: "Sam Buyer <sam@example.com>",
    subject: "Hello",
    body: "Just a note.",
  });
  assert.equal(result.store, "email");
});

test("the buyer's name is taken from the email", () => {
  assert.equal(
    extractBuyer({
      from: "Etsy <noreply@etsy.com>",
      subject: "New message",
      body: "Hi Sam Buyer,\n\nIs the blue vase still available?",
    }),
    "Sam Buyer",
  );
});

test("the listing number is taken from the email", () => {
  assert.equal(
    extractListingId("Your listing https://www.etsy.com/listing/123456789 is getting questions."),
    "123456789",
  );
  assert.equal(extractListingId("Order ID: 111-2223334-5556661"), "111-2223334-5556661");
});

test("the item title is taken from the email", () => {
  assert.equal(
    extractItemTitle({
      from: "noreply@poshmark.com",
      subject: "New offer",
      body: "Item: Blue Nike sneakers size 9\nAlex offered $40.",
    }),
    "Blue Nike sneakers size 9",
  );
});

test("the link that opens the chat on the site is found", () => {
  assert.equal(
    extractOpenUrl(
      {
        from: "noreply@whatnot.com",
        subject: "New message",
        body: "Go to https://www.whatnot.com/messages/abc123 to reply.",
        links: ["https://www.whatnot.com/messages/abc123"],
      },
      "whatnot",
    ),
    "https://www.whatnot.com/messages/abc123",
  );
});

test("the kind of a message is worked out from the words in it", () => {
  assert.equal(detectKind("New offer", "Alex made an offer of $40."), "offer");
  assert.equal(detectKind("Refund request", "I would like a refund please."), "return");
  assert.equal(detectKind("Problem", "The item arrived damaged."), "problem");
  assert.equal(detectKind("Shipping", "You said you would ship by Friday."), "promise");
  assert.equal(detectKind("New order", "Someone bought your listing."), "order");
  assert.equal(detectKind("Question", "Is it available?"), "question");
});

test("a full email is classified with the store, buyer, item and link", () => {
  const result = classifyEmail({
    from: "Etsy <order@etsy.com>",
    subject: "New message from Alex",
    body: "Hi Sam Buyer, I am interested in the blue vase. Listing https://www.etsy.com/listing/987654321",
    links: ["https://www.etsy.com/listing/987654321"],
  });
  assert.equal(result.store, "etsy");
  assert.equal(result.listingId, "987654321");
  assert.equal(result.openUrl, "https://www.etsy.com/listing/987654321");
  assert.ok(result.buyer.length > 0);
});

test("the storefront site's own contact mail is filed under the site", () => {
  const result = detectStore({
    from: "Jardins Outpost <contact@jardinsoutpost.com>",
    subject: "Contact form enquiry",
    body: "Hi, I would like to ask about the blue vase I ordered from jardinsoutpost.com.",
  });
  assert.equal(result.store, "storefront");
});

test("a plain email that is not from a store stays a plain email", () => {
  const result = detectStore({
    from: "Robin Example <robin@example.com>",
    subject: "Lunch on Thursday?",
    body: "Are you free at noon?",
  });
  assert.equal(result.store, "email");
});
