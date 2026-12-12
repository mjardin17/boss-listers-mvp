const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildGetBestOffersRequest,
  buildGetItemRequest,
  buildRespondToBestOfferRequest,
  fetchEbayItemDetails,
  fetchOpenBestOffers,
  isExplicitlyConfirmed,
  parseBestOffersResponse,
  respondToBestOffer,
  suggestCounter,
} = require("../lib/ebayBestOffers");

const FIXTURE = `<?xml version="1.0"?><GetBestOffersResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><BestOfferArray><BestOffer><BestOfferID>99887766</BestOfferID><Item><ItemID>123456789012</ItemID><Title>Transformers Optimus Prime Figure</Title></Item><Price currencyID="USD">24.50</Price><Quantity>1</Quantity><Buyer><UserID>collector_7</UserID></Buyer><Status>Pending</Status></BestOffer><BestOffer><BestOfferID>99887767</BestOfferID><ItemID>123456789012</ItemID><Price currencyID="USD">15.00</Price><Quantity>2</Quantity><Status>Pending</Status></BestOffer></BestOfferArray><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult></GetBestOffersResponse>`;

test("parses inline GetBestOffers fixture including item, buyer, money and pagination", () => {
  const result = parseBestOffersResponse(FIXTURE);
  assert.equal(result.totalPages, 1);
  assert.equal(result.offers.length, 2);
  assert.deepEqual(result.offers[0], {
    bestOfferId: "99887766", itemId: "123456789012", price: 24.5, quantity: 1,
    buyer: "collector_7", status: "Pending", title: "Transformers Optimus Prime Figure", currency: "USD",
  });
  assert.equal(result.offers[1].buyer, "Buyer");
});

test("reads listing title and current price from an inline GetItem response", async () => {
  assert.match(buildGetItemRequest("123456789012"), /<ItemID>123456789012<\/ItemID>/);
  assert.throws(() => buildGetItemRequest("bad-id"), /listing ID is invalid/);
  const details = await fetchEbayItemDetails({
    token: "fixture-token", itemId: "123456789012", env: { EBAY_ENVIRONMENT: "sandbox" },
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.sandbox.ebay.com/ws/api.dll");
      assert.equal(init.headers["X-EBAY-API-CALL-NAME"], "GetItem");
      return { ok: true, text: async () => `<GetItemResponse><Ack>Success</Ack><Item><Title>Transformers Optimus Prime Figure</Title><SellingStatus><CurrentPrice currencyID="USD">39.99</CurrentPrice></SellingStatus></Item></GetItemResponse>` };
    },
  });
  assert.deepEqual(details, { title: "Transformers Optimus Prime Figure", price: 39.99 });
});

test("requests only pending Best Offers and uses injected fetch without live calls", async () => {
  let calls = 0;
  const offers = await fetchOpenBestOffers({
    token: "fixture-token", itemIds: ["123456789012"], env: { EBAY_ENVIRONMENT: "sandbox" },
    fetchImpl: async (url, init) => {
      calls += 1;
      assert.equal(url, "https://api.sandbox.ebay.com/ws/api.dll");
      assert.equal(init.headers["X-EBAY-API-CALL-NAME"], "GetBestOffers");
      assert.match(init.body, /<BestOfferStatus>Pending<\/BestOfferStatus>/);
      return { ok: true, text: async () => FIXTURE };
    },
  });
  assert.equal(calls, 1);
  assert.equal(offers.length, 2);
  assert.match(buildGetBestOffersRequest("123456789012", 3), /<ItemID>123456789012<\/ItemID><BestOfferStatus>Pending<\/BestOfferStatus>/);
  assert.match(buildGetBestOffersRequest("123456789012", 3), /<PageNumber>3<\/PageNumber>/);
  assert.throws(() => buildGetBestOffersRequest("invalid"), /listing ID is invalid/);
});

test("suggests only from real sold comps and respects ask, item cost and buyer amount", () => {
  const comps = { count: 6, range: { low: 20, midpoint: 32, high: 48 } };
  assert.equal(suggestCounter({ soldComps: comps, buyerOffer: 20, listPrice: 40, itemCost: 25 }), 32);
  assert.equal(suggestCounter({ soldComps: comps, buyerOffer: 20, listPrice: 29, itemCost: 25 }), 29);
  assert.equal(suggestCounter({ soldComps: comps, buyerOffer: 30, listPrice: 40, itemCost: 35 }), 35);
  assert.equal(suggestCounter({ soldComps: { count: 0 }, buyerOffer: 20, listPrice: 40 }), null);
  assert.equal(suggestCounter({ soldComps: comps, buyerOffer: 33, listPrice: 40 }), null);
  assert.equal(suggestCounter({ soldComps: comps, buyerOffer: 20, listPrice: 30, itemCost: 35 }), null);
});

test("write request is only valid after explicit yes and builds proper Trading API actions", async () => {
  assert.equal(isExplicitlyConfirmed({ confirmed: false }), false);
  assert.equal(isExplicitlyConfirmed({ confirmed: "true" }), false);
  assert.equal(isExplicitlyConfirmed({ confirmed: true }), true);
  const offer = { itemId: "123456789012", bestOfferId: "99887766", quantity: 2, currency: "USD" };
  const accept = buildRespondToBestOfferRequest({ action: "accept", offer });
  assert.match(accept, /<BestOfferAction>Accept<\/BestOfferAction>/);
  assert.doesNotMatch(accept, /<CounterOffer>/);
  const decline = buildRespondToBestOfferRequest({ action: "decline", offer });
  assert.match(decline, /<BestOfferAction>Decline<\/BestOfferAction>/);
  const counter = buildRespondToBestOfferRequest({ action: "counter", offer, counterPrice: "31.25" });
  assert.match(counter, /<BestOfferAction>Counter<\/BestOfferAction>/);
  assert.match(counter, /<Price currencyID="USD">31\.25<\/Price><Quantity>2<\/Quantity>/);
  assert.throws(() => buildRespondToBestOfferRequest({ action: "counter", offer, counterPrice: 0 }), /valid counter price/);
  assert.throws(() => buildRespondToBestOfferRequest({ action: "accept", offer: { ...offer, itemId: "<bad>" } }), /valid eBay item/);

  let calls = 0;
  const result = await respondToBestOffer({
    token: "fixture-token", offer, action: "decline", env: { EBAY_ENVIRONMENT: "sandbox" },
    fetchImpl: async (_url, init) => {
      calls += 1;
      assert.equal(init.headers["X-EBAY-API-CALL-NAME"], "RespondToBestOffer");
      assert.match(init.body, /<BestOfferAction>Decline<\/BestOfferAction>/);
      return { ok: true, text: async () => `<RespondToBestOfferResponse><Ack>Success</Ack></RespondToBestOfferResponse>` };
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { success: true, ack: "Success" });
});
