// lib/lotCommercial.js
// Lot commercial props for the AI Orchestra lot commercial maker: the group photo
// plays for 2s, then each item in the lot plays for 2s, then a 2s closing card.
// Pure validation + prop building — nothing is rendered, spent or posted here.
// The payload carried by the video draft (and its sidecar props file) is exactly:
//   { title, main_photo, items: [{ title, photo }], price }
// plus segment timings. Nothing is invented: items and the price come from the
// tenant's real lot draft and inventory rows.

const { findBlockedListing } = require("./listingGuards");

const MAIN_SECONDS = 2;
const ITEM_SECONDS = 2;
const CLOSING_SECONDS = 2;

const asText = (value, max) => {
  const s = value == null ? "" : String(value).trim();
  return s ? s.slice(0, max) : "";
};

/**
 * @param {{ title?: string, mainPhoto?: string, price?: number, items?: Array<{title?: string, photo?: string}> }} input
 * @returns validated lot commercial props (throws Error with plain-words errors)
 */
function buildLotCommercialProps(input) {
  const errors = [];
  const title = asText(input?.title, 100);
  if (!title) errors.push("the lot title is required");

  const mainPhoto = asText(input?.mainPhoto, 2048);
  if (!/^https:\/\//i.test(mainPhoto)) errors.push("the group photo (main_photo) must be an https URL — the shot with everything together");

  const price = Number(input?.price);
  if (!Number.isFinite(price) || price <= 0) errors.push("a lot price greater than 0 is required");

  const rawItems = Array.isArray(input?.items) ? input.items : [];
  const items = rawItems
    .map((it) => ({ title: asText(it?.title, 200), photo: asText(it?.photo, 2048) }))
    .filter((it) => it.title || it.photo);
  if (items.length < 1) errors.push("the lot needs at least one member item with a photo");
  items.forEach((it, i) => {
    if (!it.title) errors.push(`item ${i + 1}: needs a title`);
    if (!/^https:\/\//i.test(it.photo)) errors.push(`item ${i + 1} ("${it.title || "unnamed"}"): needs an https photo`);
  });

  const blockedHit =
    (title && findBlockedListing({ title })) ||
    items.find((it) => it.title && findBlockedListing({ title: it.title }));
  if (blockedHit) errors.push("This item can't be listed or posted from Boss Listers.");

  if (errors.length) {
    const err = new Error(errors.join("; "));
    err.statusCode = 400;
    throw err;
  }

  const roundedPrice = Math.round(price * 100) / 100;
  const memberSegments = items.map((it, i) => ({ role: "item", index: i + 1, title: it.title, photo: it.photo, durationSeconds: ITEM_SECONDS }));
  const segments = [
    { role: "main", title, photo: mainPhoto, durationSeconds: MAIN_SECONDS },
    ...memberSegments,
    { role: "closing", title: `${title} — $${roundedPrice.toFixed(2)}`, price: roundedPrice, durationSeconds: CLOSING_SECONDS },
  ];
  return {
    kind: "lot-commercial",
    // The exact payload the AI Orchestra lot commercial maker reads:
    title,
    main_photo: mainPhoto,
    items,
    price: roundedPrice,
    // Segment timings: main 2s → each item 2s → closing card 2s
    mainSeconds: MAIN_SECONDS,
    itemSeconds: ITEM_SECONDS,
    closingSeconds: CLOSING_SECONDS,
    closingCard: true,
    totalSeconds: MAIN_SECONDS + items.length * ITEM_SECONDS + CLOSING_SECONDS,
    segments,
  };
}

module.exports = { buildLotCommercialProps, MAIN_SECONDS, ITEM_SECONDS, CLOSING_SECONDS };
