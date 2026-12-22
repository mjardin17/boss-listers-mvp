const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  CARD_SHOWCASE_FORMAT,
  CARD_SHOWCASE_BRAND,
  CARD_SHOWCASE_DEFAULT_PROPS,
  buildCardShowcaseProps,
  getFirstVaultCardWithPhoto,
  getMissingCardShowcaseFacts,
} = require("../lib/video-studio/cardShowcase");

test("Card Showcase format is a 12-second vertical 1080 by 1920 reel", () => {
  assert.deepEqual(CARD_SHOWCASE_FORMAT, {
    width: 1080,
    height: 1920,
    fps: 30,
    durationInFrames: 360,
  });
  assert.equal(CARD_SHOWCASE_FORMAT.durationInFrames / CARD_SHOWCASE_FORMAT.fps, 12);
});

test("Remotion's idle showcase defaults do not contain invented card data or price", () => {
  assert.equal(CARD_SHOWCASE_DEFAULT_PROPS.cardName, "");
  assert.equal(CARD_SHOWCASE_DEFAULT_PROPS.setName, "");
  assert.equal(CARD_SHOWCASE_DEFAULT_PROPS.year, null);
  assert.equal(CARD_SHOWCASE_DEFAULT_PROPS.cardNumber, null);
  assert.equal(CARD_SHOWCASE_DEFAULT_PROPS.photoUrl, "");
  assert.equal(CARD_SHOWCASE_DEFAULT_PROPS.customerPrice, null);
  assert.deepEqual(
    {
      brandName: CARD_SHOWCASE_DEFAULT_PROPS.brandName,
      subBrand: CARD_SHOWCASE_DEFAULT_PROPS.subBrand,
      callToAction: CARD_SHOWCASE_DEFAULT_PROPS.callToAction,
      handle: CARD_SHOWCASE_DEFAULT_PROPS.handle,
    },
    CARD_SHOWCASE_BRAND,
  );
});

test("showcase facts and photo are copied from one vault record without retyping", () => {
  const card = {
    fields: {
      player: "Stored card name",
      set: "Stored set name",
      year: "2024",
      cardNumber: "042/198",
    },
    price: 8.25,
  };
  const props = buildCardShowcaseProps(card, "/local/cropped-card.png");

  assert.equal(props.cardName, "Stored card name");
  assert.equal(props.setName, "Stored set name");
  assert.equal(props.year, "2024");
  assert.equal(props.cardNumber, "042/198");
  assert.equal(props.photoUrl, "/local/cropped-card.png");
  assert.equal(props.customerPrice, 8.25);
  assert.deepEqual(
    {
      brandName: props.brandName,
      subBrand: props.subBrand,
      callToAction: props.callToAction,
      handle: props.handle,
    },
    CARD_SHOWCASE_BRAND,
  );
  assert.equal(props.musicUrl, null);
  assert.equal("searchLine" in props, false);
  assert.deepEqual(getMissingCardShowcaseFacts(props), []);
});

test("a customer-entered price is absent unless the vault already stores a positive finite number", () => {
  const baseCard = { fields: { player: "Card", set: "Set", year: "2024", cardNumber: "1" } };

  assert.equal(buildCardShowcaseProps(baseCard).customerPrice, null);
  for (const price of [null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, "8.25"]) {
    assert.equal(
      buildCardShowcaseProps({ ...baseCard, price }).customerPrice,
      null,
      `price ${String(price)} must not be invented or coerced`,
    );
  }
  assert.equal(buildCardShowcaseProps({ ...baseCard, price: 8.25 }).customerPrice, 8.25);
});

test("default selection is the first vault card with a photo, in vault order", () => {
  const firstWithPhoto = { id: "first-photo", frontImage: "/uploads/first.jpg", needsReview: true };
  const laterReviewed = { id: "later-photo", frontImage: "/uploads/later.jpg", needsReview: false };

  assert.equal(
    getFirstVaultCardWithPhoto({ data: { cards: [{ id: "no-photo" }, firstWithPhoto, laterReviewed] } }),
    firstWithPhoto,
  );
  assert.equal(getFirstVaultCardWithPhoto({ data: { cards: [{ id: "no-photo" }] } }), null);
});

test("missing vault facts are reported instead of replaced with placeholders", () => {
  const props = buildCardShowcaseProps({ fields: { player: "Stored name" } });
  assert.deepEqual(getMissingCardShowcaseFacts(props), ["set", "year", "card number"]);
  assert.equal(props.cardName, "Stored name");
  assert.equal(props.setName, "");
  assert.equal(props.year, null);
  assert.equal(props.cardNumber, null);
});
