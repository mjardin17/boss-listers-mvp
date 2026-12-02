"use strict";

// Shared format contract for the vault-card poster reel. The component,
// Remotion registration, CLI and tests all use these exact dimensions.
const CARD_SHOWCASE_FORMAT = Object.freeze({
  width: 1080,
  height: 1920,
  fps: 30,
  durationInFrames: 360,
});

const CARD_SHOWCASE_BRAND = Object.freeze({
  brandName: "JARDIN'S OUTPOST",
  subBrand: "BOSSLISTERS",
  callToAction: "FOLLOW FOR DAILY FINDS",
  handle: "@jardinsoutpost",
});

const CARD_SHOWCASE_DEFAULT_PROPS = Object.freeze({
  cardName: "",
  setName: "",
  year: null,
  cardNumber: null,
  photoUrl: "",
  customerPrice: null,
  ...CARD_SHOWCASE_BRAND,
  musicUrl: null,
});

function storedText(value) {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/**
 * Build the Remotion props from one existing vault row. Card facts are copied
 * verbatim from stored fields; the caller supplies the cropped real photo URI.
 * A customer-entered price is included only when the vault contains a positive finite number.
 */
function buildCardShowcaseProps(card, photoUrl = "") {
  if (!card || typeof card !== "object") {
    throw new TypeError("A card-vault record is required");
  }

  const fields = card.fields && typeof card.fields === "object" ? card.fields : {};
  const cardName =
    storedText(fields.player) ||
    storedText(fields.name) ||
    storedText(fields.cardName) ||
    storedText(fields.team) ||
    "";
  const setName = storedText(fields.set) || "";
  const year = storedText(fields.year);
  const cardNumber = storedText(fields.cardNumber);
  const customerPrice =
    typeof card.price === "number" && Number.isFinite(card.price) && card.price > 0
      ? card.price
      : null;

  return {
    cardName,
    setName,
    year,
    cardNumber,
    photoUrl: typeof photoUrl === "string" ? photoUrl : "",
    customerPrice,
    ...CARD_SHOWCASE_BRAND,
    musicUrl: null,
  };
}

function getFirstVaultCardWithPhoto(vault) {
  const cards = Array.isArray(vault?.data?.cards) ? vault.data.cards : [];
  return cards.find((card) => card && card.frontImage) || null;
}

function getMissingCardShowcaseFacts(props) {
  return [
    ["card name", props?.cardName],
    ["set", props?.setName],
    ["year", props?.year],
    ["card number", props?.cardNumber],
  ]
    .filter(([, value]) => typeof value !== "string" || !value.trim())
    .map(([label]) => label);
}

module.exports = {
  CARD_SHOWCASE_FORMAT,
  CARD_SHOWCASE_BRAND,
  CARD_SHOWCASE_DEFAULT_PROPS,
  buildCardShowcaseProps,
  getFirstVaultCardWithPhoto,
  getMissingCardShowcaseFacts,
};
