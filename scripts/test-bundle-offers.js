"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SELLER_HUB_OFFERS,
  buildOfferPayload,
  bundles,
  decide,
  discountFor,
  fetchEligibleListings,
  messageFor,
  parseEligibleItems,
  readMargin,
  review,
} = require("../lib/buddy/bundleOffers");

const row = (overrides = {}) => ({
  p: {
    id: "p1",
    sku: "car-blue",
    title: "Blue Racer",
    category: "Diecast",
    cost: 6,
    price: 25,
    quantity: 3,
    reserved_quantity: 0,
    ...overrides.p,
  },
  l: { id: "e1", marketplace: "ebay", listing_id: "111111111111", listed_price: 22, ...overrides.l },
});
const r1 = row();
const r2 = row({
  p: { id: "p2", sku: "car-red", title: "Red Racer", category: "Diecast" },
  l: { id: "e2", listing_id: "222222222222", listed_price: 30 },
});
const pricy = row({
  p: { id: "p3", sku: "slab", title: "Graded Slab", category: "Diecast", cost: 20, price: 30 },
  l: { id: "e3", listing_id: "333333333333", listed_price: 30 },
});
const book = row({
  p: { id: "p4", sku: "book", title: "Ornament Book", category: "Books", cost: 3, price: 15 },
  l: { id: "e4", listing_id: "444444444444", listed_price: 15 },
});
const rows = new Map([
  ["p1", { p: r1.p, live: [r1.l] }],
  ["p2", { p: r2.p, live: [r2.l] }],
  ["p3", { p: pricy.p, live: [pricy.l] }],
  ["p4", { p: book.p, live: [book.l] }],
]);

test("eligible items parse to clean eBay listing ids", () => {
  assert.deepEqual(
    parseEligibleItems({ eligibleItems: [{ listingId: "111111111111" }, { listingId: "oops" }, {}] }),
    ["111111111111"],
  );
  assert.deepEqual(parseEligibleItems(null), []);
});

test("discounts stay in eBay's 5–25% band and clear the margin floor", () => {
  assert.equal(discountFor([r1], 25), 12);
  assert.equal(discountFor([r1, r2], 25), 12);
  assert.equal(discountFor([pricy], 25), null);
  assert.equal(discountFor([r1], null), null);
  const payload = buildOfferPayload({ listingId: "111111111111", discountPct: 12, message: "Take 12% off." });
  assert.deepEqual(payload, {
    message: "Take 12% off.",
    allowCounterOffer: false,
    offeredItems: [{ listingId: "111111111111", discountPercentage: "12", quantity: 1 }],
    marketplaceId: "EBAY_US",
  });
  assert.throws(() => buildOfferPayload({ listingId: "111111111111", discountPct: 4, message: "m" }));
  assert.throws(() => buildOfferPayload({ listingId: "111111111111", discountPct: 26, message: "m" }));
  assert.throws(() => buildOfferPayload({ listingId: "12", discountPct: 10, message: "m" }));
  assert.throws(() => buildOfferPayload({ listingId: "111111111111", discountPct: 10, message: "" }));
});

test("bundles group 2+ eligible same-category listings and drop floor-breaking ones", () => {
  const groups = bundles(rows, ["111111111111", "222222222222", "333333333333", "444444444444"], 25);
  assert.equal(groups.length, 1);
  const group = groups[0];
  assert.equal(group.category, "Diecast");
  assert.equal(group.discountPct, 12);
  assert.deepEqual(
    group.offers.map((o) => o.listingId),
    ["111111111111", "222222222222"],
  );
  const first = group.offers[0];
  assert.equal(first.sku, "car-blue");
  assert.equal(first.from, 22);
  assert.equal(first.offerPrice, 19.36);
  assert.equal(first.floor, 19.36);
  assert.match(group.message, /Take 12% off/);
  assert.doesNotMatch(group.message, /http|@/i);
  assert.deepEqual(bundles(rows, [], 25), []);
  assert.deepEqual(bundles(rows, ["111111111111", "444444444444"], 25), []);
});

test("the offer message lists titles and nothing that could identify the seller", () => {
  const text = messageFor([r1, r2], 12);
  assert.match(text, /Blue Racer; Red Racer/);
  assert.match(text, /12%/);
});

test("find_eligible_items and sendOffer talk to the Negotiation API only", async () => {
  let url = "";
  const ids = await fetchEligibleListings({
    token: "tok",
    request: async (u) => {
      url = String(u);
      return {
        ok: true,
        status: 200,
        json: async () => ({ eligibleItems: [{ listingId: "111111111111" }] }),
      };
    },
  });
  assert.match(url, /sell\/negotiation\/v1\/find_eligible_items/);
  assert.deepEqual(ids, ["111111111111"]);
  const none = await fetchEligibleListings({
    token: "tok",
    request: async () => ({ ok: false, status: 204, json: async () => null }),
  });
  assert.deepEqual(none, []);
  const failing = fetchEligibleListings({
    token: null,
    request: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  });
  await assert.rejects(failing, /not connected/);
  const sent = [];
  const outcome = await sendOfferFixture(async (u, init) => {
    sent.push({ url: String(u), init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ offers: [{ offerId: "o1", offerStatus: "PENDING" }] }),
    };
  });
  assert.match(sent[0].url, /send_offer_to_interested_buyers/);
  assert.equal(sent[0].init.headers["X-EBAY-C-MARKETPLACE-ID"], "EBAY_US");
  assert.equal(sent[0].init.method, "POST");
  assert.deepEqual(JSON.parse(sent[0].init.body).offeredItems, [
    { listingId: "111111111111", discountPercentage: "12", quantity: 1 },
  ]);
  assert.deepEqual(outcome, { sent: 1, offers: [{ offerId: "o1", offerStatus: "PENDING" }] });
  const rejected = sendOfferFixture(async () => ({
    ok: false,
    status: 400,
    json: async () => ({ errors: [{ longMessage: "Inventory-managed listing" }] }),
  }));
  await assert.rejects(rejected, /Inventory-managed listing/);
});

async function sendOfferFixture(request) {
  const { sendOffer } = require("../lib/buddy/bundleOffers");
  return sendOffer({
    token: "tok",
    request,
    payload: buildOfferPayload({ listingId: "111111111111", discountPct: 12, message: "Take 12% off." }),
  });
}

function fakeDb({ margin = 25, decided = [], offers = {} } = {}) {
  const builders = {};
  return {
    from(table) {
      builders[table] ||= {
        data: table === "bundle_offers" ? decided : [],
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
        maybeSingle() {
          return { data: table === "pricing_settings" ? { margin_pct: margin } : null, error: null };
        },
        single() {
          return { data: { id: "b1", offer: offers }, error: null };
        },
        upsert(list) {
          builders[table].upserted = list;
          return { data: list };
        },
        update(patch) {
          builders[table].patch = patch;
          return builders[table];
        },
      };
      return builders[table];
    },
    rpc(name, args) {
      assert.equal(name, "decide_bundle");
      return { data: args.approve ? "approved" : "declined", error: null };
    },
  };
}

test("readMargin returns only a saved, valid margin", async () => {
  assert.equal(await readMargin(fakeDb({ margin: 25 }), "owner"), 25);
  assert.equal(await readMargin(fakeDb({ margin: 200 }), "owner"), null);
  assert.equal(await readMargin(fakeDb({ margin: null }), "owner"), null);
});

test("review drafts category bundles within the floor and never re-proposes decided listings", async () => {
  const db = fakeDb({ margin: 25, decided: [{ listing_key: "e2", state: "sent" }] });
  const out = await review(db, "owner", "2026-12-12", rows, {
    token: "tok",
    request: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        eligibleItems: [
          { listingId: "111111111111" },
          { listingId: "222222222222" },
          { listingId: "333333333333" },
          { listingId: "444444444444" },
        ],
      }),
    }),
  });
  assert.deepEqual(
    db.from("bundle_offers").upserted.map((i) => i.listing_key),
    ["e1"],
  );
  const offer = db.from("bundle_offers").upserted[0].offer;
  assert.equal(offer.discountPct, 12);
  assert.equal(offer.count, 2);
  assert.equal(offer.marketplaceId, "EBAY_US");
  assert.match(offer.reason, /floor \$19\.36 at 25% margin/);
  assert.match(out.detail, /interested-buyer listings drafted/);
  assert.deepEqual(out.approvals, [
    {
      type: "bundle_offers",
      title: "Bundle offers",
      summary: "Review 1 bundle offer drafts. Nothing was sent.",
      href: "/buddy-live#bundles",
    },
  ]);
  const noMargin = await review(fakeDb({ margin: null }), "owner", "2026-12-12", rows, {});
  assert.match(noMargin.detail, /Set your minimum margin/);
  const unavailable = await review(fakeDb(), "owner", "2026-12-12", rows, {
    token: "tok",
    request: async () => ({ ok: false, status: 403, json: async () => ({}) }),
  });
  assert.match(unavailable.detail, /eligible-interest check unavailable/);
  assert.deepEqual(unavailable.approvals, []);
});

test("decide declines without sending and approves through the real eBay send", async () => {
  const declined = await decide(fakeDb(), "owner", "2026-12-12", "b1", "decline", {});
  assert.deepEqual(declined, { state: "declined" });
  const offer = {
    listingId: "111111111111",
    discountPct: 12,
    message: "Take 12% off.",
    marketplaceId: "EBAY_US",
    reason: "floor held",
  };
  const db = fakeDb({ offers: offer });
  let body;
  const sent = await decide(db, "owner", "2026-12-12", "b1", "approve", {
    token: "tok",
    request: async (url, init) => {
      body = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ offers: [{ offerId: "o9", offerStatus: "SENT" }] }),
      };
    },
  });
  assert.equal(body.offeredItems[0].listingId, "111111111111");
  assert.deepEqual(sent, { state: "sent", sent: 1, offers: [{ offerId: "o9", offerStatus: "SENT" }] });
  assert.equal(db.from("bundle_offers").patch.state, "sent");
  const failed = await decide(fakeDb({ offers: offer }), "owner", "2026-12-12", "b1", "approve", {
    token: "tok",
    request: async () => ({
      ok: false,
      status: 422,
      json: async () => ({ errors: [{ longMessage: "Listing not eligible" }] }),
    }),
  });
  assert.equal(failed.state, "failed");
  assert.match(failed.error, /Listing not eligible/);
  assert.match(failed.error, /Seller Hub/);
  assert.equal(failed.sellerHub, SELLER_HUB_OFFERS);
});
