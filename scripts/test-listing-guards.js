// Hard block: the Base Set 2 Charizard 4/130 must never be listed or posted.
const test = require("node:test");
const assert = require("node:assert/strict");
const { findBlockedListing, isListable, assertListable } = require("../lib/listingGuards");

test("blocks Base Set 2 Charizard 4/130 in common spellings", () => {
  const titles = [
    "Charizard 4/130 Base Set 2 Holo Pokemon Card",
    "CHARIZARD holo base set 2 #4/130 NM",
    "Charizard - Base Set 2 - 004/130 PSA 8",
    "Charizard 4 / 130 Base Set Two",
  ];
  for (const title of titles) {
    const hit = findBlockedListing({ title });
    assert.ok(hit, `should block: ${title}`);
    assert.equal(hit.id, "base-set-2-charizard-4-130");
  }
});

test("blocks when the item is wrapped in productInfo, or the number is in card metadata", () => {
  assert.ok(findBlockedListing({ productInfo: { title: "Charizard Base Set 2" } }));
  assert.ok(findBlockedListing({ title: "Holo rare", metadata: { card_number: "4/130", name: "Charizard" } }));
  assert.ok(findBlockedListing({ title: "Holo rare", card_metadata: { name: "Charizard", set: "Base Set 2" } }));
});

test("does not block other Charizards or other cards with the same number", () => {
  assert.equal(findBlockedListing({ title: "Charizard 4/102 Base Set Shadowless" }), null);
  assert.equal(findBlockedListing({ title: "Charizard 6/102 Base Set Unlimited" }), null);
  assert.equal(findBlockedListing({ title: "Pikachu 4/130 Base Set 2" }), null);
  assert.equal(findBlockedListing({ title: "Charizard 14/130 Something" }), null);
  assert.equal(findBlockedListing({ title: "Charizard 4/1300 bulk lot" }), null);
});

test("ignores image URLs and photo data, so a picture can't trigger the rule", () => {
  const item = {
    title: "Vintage lamp",
    image_url: "https://cdn.example.com/charizard-4-130-base-set-2.jpg",
    keyframes: [{ url: "https://cdn.example.com/charizard 4/130 base set 2" }],
  };
  assert.equal(findBlockedListing(item), null);
  assert.doesNotThrow(() => assertListable(item));
});

test("public feed eligibility applies the same hard block as listing and posting", () => {
  assert.equal(isListable({ sku: "CARD-1", title: "Charizard Base Set 2 4/130" }), false);
  assert.equal(isListable({ sku: "LAMP-1", title: "Vintage lamp" }), true);
});

test("assertListable throws a 403 that does not name the blocked item", () => {
  let caught = null;
  try {
    assertListable({ title: "Charizard Base Set 2 4/130" });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, "expected a throw");
  assert.equal(caught.statusCode, 403);
  assert.equal(caught.blockedRuleId, "base-set-2-charizard-4-130");
  assert.ok(!/charizard|4\/130|base set/i.test(caught.message), "message must not reveal the item");
});

test("missing or empty items are not blocked (validation happens in each route)", () => {
  assert.equal(findBlockedListing(undefined), null);
  assert.equal(findBlockedListing(null), null);
  assert.equal(findBlockedListing({}), null);
});
