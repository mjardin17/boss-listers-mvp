"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { EbayConnector } = require("../lib/channels/apiConnectors");
const {
  SINGLE_CATEGORY_ID, LOT_CATEGORY_ID, MAX_TITLE_LENGTH, EBAY_CARD_COST_CONFIG,
  buildCardItem, buildLotItem, estimateCardKeeps, saveUnpublished,
} = require("../lib/ebayCardDraft");

const goodCard = (overrides = {}) => ({
  name: "Pikachu",
  set: "Base Set",
  number: "58/102",
  rarity: "Common",
  finish: "Non-Holo",
  language: "English",
  condition: "Near Mint",
  graded: false,
  grader: "",
  grade: "",
  certNumber: "",
  frontImageUrl: "https://images.example.test/pikachu-front.jpg",
  backImageUrl: "https://images.example.test/pikachu-back.jpg",
  ownerPrice: "1.00",
  quantity: 1,
  ...overrides,
});
const policies = {
  fulfillment_policy_id: "fulfill-1",
  payment_policy_id: "pay-1",
  return_policy_id: "return-1",
  merchant_location_key: "home-location",
};

function fakeResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function mockEbayFetch() {
  const calls = [];
  let offer = null;
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, options });
    if (target.includes("/sell/inventory/v1/offer?") && options.method === "GET") {
      return fakeResponse(200, { offers: offer ? [offer] : [] });
    }
    if (target.endsWith("/sell/inventory/v1/inventory_item/" + encodeURIComponent(target.split("/inventory_item/")[1] || "")) || target.includes("/sell/inventory/v1/inventory_item/")) {
      return fakeResponse(204, null);
    }
    if (target.endsWith("/sell/inventory/v1/offer") && options.method === "POST") {
      const request = JSON.parse(options.body);
      offer = { offerId: "offer-123", sku: request.sku, marketplaceId: request.marketplaceId, categoryId: request.categoryId, status: "UNPUBLISHED" };
      return fakeResponse(201, { offerId: offer.offerId });
    }
    return fakeResponse(404, { errors: [{ message: "unexpected fake endpoint" }] });
  };
  return { calls, fetchImpl };
}

test("single ungraded card uses the official CCG category, condition enum, descriptors, and both photos", () => {
  const draft = buildCardItem(goodCard({ condition: "Lightly Played" }));
  assert.equal(draft.ok, true);
  assert.equal(draft.categoryId, SINGLE_CATEGORY_ID);
  assert.equal(draft.inventoryItem.condition, "USED_VERY_GOOD");
  assert.deepEqual(draft.inventoryItem.conditionDescriptors, [{ name: "40001", values: ["400015"] }]);
  assert.deepEqual(draft.inventoryItem.product.imageUrls, [goodCard().frontImageUrl, goodCard().backImageUrl]);
  assert.equal(draft.offer.pricingSummary.price.value, "1.00");
  assert.equal(draft.offer.availableQuantity, 1);
});

test("single graded card uses eBay's graded condition descriptors and optional certification number", () => {
  const draft = buildCardItem(goodCard({
    name: "Charizard ex",
    graded: true,
    grader: "PSA",
    grade: "9.5",
    certNumber: "123456789",
    condition: "Graded",
    ownerPrice: "125.00",
  }));
  assert.equal(draft.ok, true);
  assert.equal(draft.inventoryItem.condition, "LIKE_NEW");
  assert.deepEqual(draft.inventoryItem.conditionDescriptors, [
    { name: "27501", values: ["275010"] },
    { name: "27502", values: ["275021"] },
    { name: "27503", additionalInfo: "123456789" },
  ]);
  assert.equal(draft.offer.pricingSummary.price.value, "125.00");
});

test("lot is one unpublished offer in the lots category and price is the sum of owner-entered card prices", () => {
  const cards = [goodCard({ ownerPrice: "0.25", quantity: 2 }), goodCard({
    name: "Squirtle", number: "63/102", ownerPrice: "0.50", quantity: 1,
    frontImageUrl: "https://images.example.test/squirtle-front.jpg",
    backImageUrl: "https://images.example.test/squirtle-back.jpg",
  })];
  const draft = buildLotItem(cards);
  assert.equal(draft.ok, true);
  assert.equal(draft.categoryId, LOT_CATEGORY_ID);
  assert.equal(draft.ownerPrice, "1.00");
  assert.equal(draft.inventoryItem.availability.shipToLocationAvailability.quantity, 1);
  assert.equal(draft.offer.availableQuantity, 1);
  assert.equal(draft.inventoryItem.product.imageUrls.length, 4);
  assert.match(draft.title, /3 Cards/);
  assert.ok(draft.title.length <= MAX_TITLE_LENGTH);
});

test("each required single-card field is named plainly when missing", () => {
  const cases = [
    ["name", undefined, /card name is missing/],
    ["set", "Unknown", /set is unknown or missing/],
    ["number", "unknown", /card number is unknown or missing/],
    ["rarity", "", /rarity is missing/],
    ["finish", "", /finish is missing/],
    ["language", "", /language is missing/],
    ["condition", "", /condition is missing/],
    ["graded", undefined, /graded status is missing/],
    ["ownerPrice", "", /price is missing/],
    ["frontImageUrl", "", /front photo is missing/],
    ["backImageUrl", "", /back photo is missing/],
    ["quantity", undefined, /quantity must be a positive whole number/],
  ];
  for (const [field, value, expected] of cases) {
    const draft = buildCardItem(goodCard({ [field]: value }));
    assert.equal(draft.ok, false, `${field} should stop draft creation`);
    assert.match(draft.missing.join(" "), expected, field);
  }
});

test("graded cards require the owner-provided grader and grade", () => {
  const draft = buildCardItem(goodCard({ graded: true, condition: "Graded", grader: "", grade: "" }));
  assert.equal(draft.ok, false);
  assert.match(draft.missing.join(" "), /grader is missing/);
  assert.match(draft.missing.join(" "), /grade is missing/);
});

test("unknown grader, unsupported condition, non-HTTPS photos, and bad prices stop the draft", () => {
  const draft = buildCardItem(goodCard({
    condition: "Damaged",
    frontImageUrl: "http://images.example.test/front.jpg",
    ownerPrice: "free",
  }));
  assert.equal(draft.ok, false);
  assert.ok(draft.errors.some((line) => /condition must be/.test(line)));
  assert.ok(draft.errors.some((line) => /HTTPS/.test(line)));
  assert.ok(draft.missing.some((line) => /price is missing/.test(line)));
  const graded = buildCardItem(goodCard({ graded: true, condition: "Graded", grader: "Unknown Lab", grade: "9" }));
  assert.ok(graded.errors.some((line) => /grader is not a confirmed eBay grader/.test(line)));
});

test("title is at most 80 characters and contains only supplied card facts", () => {
  const card = goodCard({ name: "Pikachu " + "Very Long Name ".repeat(8) });
  const draft = buildCardItem(card);
  assert.equal(draft.ok, true);
  assert.ok(draft.title.length <= 80);
  assert.doesNotMatch(draft.title, /rare|investment|must have|best|hot/i);
});

test("Charizard Base Set 2 number 4/130 is blocked as a single and inside any lot", () => {
  const blocked = goodCard({ name: "Charizard", set: "Base Set 2", number: "4 / 130" });
  const single = buildCardItem(blocked);
  assert.equal(single.ok, false);
  assert.ok(single.errors.some((line) => /blocked/.test(line)));
  const lot = buildLotItem([blocked, goodCard({ name: "Pikachu", number: "58/102" })]);
  assert.equal(lot.ok, false);
  assert.ok(lot.errors.some((line) => /blocked/.test(line)));
});

test("fee helper reports confirmed selling fees, unknown conflicting postage, and loss warning with an actual quote", () => {
  assert.equal(EBAY_CARD_COST_CONFIG.sellingFeeRate, 0.1325);
  assert.deepEqual(EBAY_CARD_COST_CONFIG.standardEnvelopePostageUsdByOunce, { 1: null, 2: null, 3: null });
  assert.match(EBAY_CARD_COST_CONFIG.standardEnvelopePostageStatus, /Unknown/);
  const unknown = estimateCardKeeps({ itemPriceUsd: "1.00", isSingle: true });
  assert.equal(unknown.ownerKeepsUsd, null);
  assert.equal(unknown.likelyLossAtPublishedMinimum, true);
  assert.equal(unknown.suggestLot, true);
  const quoted = estimateCardKeeps({ itemPriceUsd: "1.00", postageUsd: "1.40", isSingle: true });
  assert.equal(quoted.ownerKeepsUsd, "-0.83");
  assert.equal(quoted.wouldLoseMoney, true);
  assert.match(quoted.warning, /consider bundling it into a lot/i);
  const graded = estimateCardKeeps({ itemPriceUsd: "25.00", postageUsd: "5.00", graded: true });
  assert.equal(graded.gradedCardNotEligibleForStandardEnvelope, true);
});

test("lot validation lists missing facts and refuses a one-card lot", () => {
  const missing = buildLotItem([goodCard({ set: "unknown" }), goodCard({ number: "?" })]);
  assert.equal(missing.ok, false);
  assert.ok(missing.missing.some((line) => /set is unknown or missing/.test(line)));
  assert.ok(missing.missing.some((line) => /card number is unknown or missing/.test(line)));
  const tooSmall = buildLotItem([goodCard()]);
  assert.equal(tooSmall.ok, false);
  assert.ok(tooSmall.errors.some((line) => /at least two physical cards/.test(line)));
});

test("save refuses without a timestamped approval before making any eBay call", async () => {
  const draft = buildCardItem(goodCard());
  const mock = mockEbayFetch();
  const connector = new EbayConnector();
  connector._getAccessToken = async () => "fake-access-token";
  await assert.rejects(() => saveUnpublished(draft, { tenantId: "tenant-a", policies, connector, fetchImpl: mock.fetchImpl }), /Owner approval is required/);
  assert.equal(mock.calls.length, 0);
});

test("saving the same card twice updates one SKU and creates only one offer", async () => {
  const draft = buildCardItem(goodCard());
  const mock = mockEbayFetch();
  const connector = new EbayConnector();
  connector._getAccessToken = async () => "fake-access-token";
  const approval = { approvedBy: "owner-test", approvedAt: "2026-12-12T12:00:00.000Z", tenantId: "tenant-a", policies, connector, fetchImpl: mock.fetchImpl };
  const first = await saveUnpublished(draft, approval);
  const second = await saveUnpublished(draft, approval);
  assert.equal(first.ok, true);
  assert.equal(first.published, false);
  assert.equal(first.offerCreated, true);
  assert.equal(second.ok, true);
  assert.equal(second.offerCreated, false);
  assert.equal(first.sku, second.sku);
  assert.equal(mock.calls.filter((call) => call.options.method === "PUT").length, 2);
  assert.equal(mock.calls.filter((call) => call.options.method === "POST").length, 1);
  assert.equal(mock.calls.some((call) => /publish/i.test(call.url)), false);
  assert.equal(JSON.parse(mock.calls.find((call) => call.options.method === "POST").options.body).listingPolicies.fulfillmentPolicyId, "fulfill-1");
});

test("eBay API errors are returned in plain words, not raw response data", async () => {
  const draft = buildCardItem(goodCard());
  const mock = {
    calls: [],
    fetchImpl: async (url, options = {}) => {
      mock.calls.push({ url: String(url), options });
      if (String(url).includes("/offer?")) return fakeResponse(200, { offers: [] });
      if (String(url).includes("/inventory_item/")) return fakeResponse(403, { errors: [{ message: "secretish internal payload" }] });
      return fakeResponse(500, {});
    },
  };
  const connector = new EbayConnector();
  connector._getAccessToken = async () => "fake-access-token";
  const result = await saveUnpublished(draft, {
    approvedBy: "owner-test", approvedAt: "2026-12-12T12:00:00.000Z", tenantId: "tenant-a", policies, connector, fetchImpl: mock.fetchImpl,
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /eBay could not save the card details \(HTTP 403\)/);
  assert.doesNotMatch(result.error, /secretish/);
});

test("the draft module contains no route to activate an offer", () => {
  const source = fs.readFileSync(require.resolve("../lib/ebayCardDraft"), "utf8");
  assert.doesNotMatch(source, /publishOffer/i);
});

test("preview route requires a session and does not import or call eBay", () => {
  const source = fs.readFileSync(require.resolve("../pages/api/channels/ebay/card-draft-preview.js"), "utf8");
  assert.match(source, /requireSession/);
  assert.match(source, /buildCardItem/);
  assert.match(source, /buildLotItem/);
  assert.match(source, /session\.tenantId/);
  assert.doesNotMatch(source, /EbayConnector|fetch\s*\(/);
});
