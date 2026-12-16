"use strict";

const crypto = require("node:crypto");
const { EbayConnector } = require("./channels/apiConnectors");
const { resolvePolicies } = require("./ebayPublishInputs");

// Field names and category-specific condition values are based on eBay's
// Inventory API schemas and official trading-card condition descriptor table:
// https://developer.ebay.com/api-docs/sell/inventory/resources/inventory_item/methods/createOrReplaceInventoryItem
// https://developer.ebay.com/api-docs/sell/inventory/resources/offer/methods/createOffer
// https://developer.ebay.com/api-docs/user-guides/static/mip-user-guide/mip-enum-condition-descriptor-ids-for-trading-cards.html
const SINGLE_CATEGORY_ID = "183454";
const LOT_CATEGORY_ID = "183455";
const MARKETPLACE_ID = "EBAY_US";
const MAX_TITLE_LENGTH = 80;
const MAX_IMAGES = 24;
const BLOCKED_CARD_IDENTITIES = Object.freeze([
  Object.freeze({ name: "Charizard", set: "Base Set 2", number: "4/130" }),
]);

// Official eBay US fees for non-Store sellers in select Collectibles categories.
// eBay's official Help and Seller Center pages currently disagree on Standard
// Envelope prices. Keep active postage values empty rather than choosing one.
const EBAY_CARD_COST_CONFIG = Object.freeze({
  checkedAt: "2026-12-13",
  marketplace: MARKETPLACE_ID,
  sellerPlan: "US non-Store seller; select Collectibles categories",
  sellingFeeRate: 0.1325,
  perOrderFeeUsd: Object.freeze({ upToAndIncluding10: 0.30, over10: 0.40 }),
  standardEnvelopePostageUsdByOunce: Object.freeze({ 1: null, 2: null, 3: null }),
  standardEnvelopePostageStatus: "Unknown: eBay Help and eBay Seller Center publish conflicting rates; use the live eBay Labels quote.",
  officialLinks: Object.freeze({
    sellingFees: "https://www.ebay.com/help/selling/fees-credits-invoices/selling-fees?id=4822",
    standardEnvelopeHelp: "https://www.ebay.com/help/selling/shipping-items/setting-shipping-options/ebay-standard-envelope?id=5308",
    standardEnvelopeSellerCenter: "https://www.ebay.com/sellercenter/shipping/choosing-a-carrier-and-service/ebay-standard-envelope",
  }),
  publishedEnvelopeRatesUsd: Object.freeze({
    help: Object.freeze({ 1: 0.82, 2: 1.11, 3: 1.40 }),
    sellerCenter: Object.freeze({ 1: 0.78, 2: 1.07, 3: 1.36 }),
  }),
});

const GRADER_IDS = Object.freeze({
  psa: "275010",
  professionalsportsauthenticator: "275010",
  bccg: "275011",
  bvg: "275012",
  bgs: "275013",
  beckettgradingservices: "275013",
  cgc: "275015",
  certifiedguarantycompany: "275015",
  sgc: "275016",
  ksa: "275017",
  gma: "275018",
  hga: "275019",
  isa: "2750110",
  pca: "2750111",
  gsg: "2750112",
  pgs: "2750113",
  mnt: "2750114",
  tag: "2750115",
  rare: "2750116",
  rcg: "2750117",
  pcg: "2750118",
  ace: "2750119",
  cga: "2750120",
  tcg: "2750121",
  ark: "2750122",
  other: "2750123",
});
const GRADE_IDS = Object.freeze({
  "10": "275020", "9.5": "275021", "9": "275022", "8.5": "275023", "8": "275024",
  "7.5": "275025", "7": "275026", "6.5": "275027", "6": "275028", "5.5": "275029",
  "5": "2750210", "4.5": "2750211", "4": "2750212", "3.5": "2750213", "3": "2750214",
  "2.5": "2750215", "2": "2750216", "1.5": "2750217", "1": "2750218",
  authentic: "2750219", "authentic altered": "2750220", "authentic - trimmed": "2750221",
  "authentic - coloured": "2750222",
});
const CARD_CONDITION_IDS = Object.freeze({
  "near mint": "400010",
  "near mint or better": "400010",
  "lightly played": "400015",
  "moderately played": "400016",
  "heavily played": "400017",
});

const clean = (value) => (typeof value === "string" || typeof value === "number" ? String(value).trim().replace(/\s+/g, " ") : "");
const normalized = (value) => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const identityPart = (value) => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
const isUnknown = (value) => /^(?:unknown|n\/?a|\?)$/i.test(clean(value));

function blockedIdentity(card) {
  const name = normalized(card?.name);
  const set = identityPart(card?.set);
  const number = clean(card?.number).replace(/\s+/g, "").toLowerCase();
  return BLOCKED_CARD_IDENTITIES.some((blocked) =>
    name.includes(normalized(blocked.name)) &&
    set === identityPart(blocked.set) &&
    number === blocked.number.toLowerCase()
  );
}

function urlIsHttps(value) {
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}

function priceToCents(value) {
  const text = clean(value);
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function dollars(cents) {
  return (cents / 100).toFixed(2);
}

function cardIdentity(card) {
  return [
    identityPart(card.name), identityPart(card.set), identityPart(card.number),
    normalized(card.finish), normalized(card.language), card.graded ? "graded" : "raw",
    card.graded ? normalized(card.grader) : "", card.graded ? normalized(card.grade) : "",
    card.graded ? clean(card.certNumber) : "",
  ].join("|");
}

function skuFor(identity) {
  return `PKMN-${crypto.createHash("sha256").update(identity).digest("hex").slice(0, 24).toUpperCase()}`;
}

function descriptorDetails(card, errors, indexLabel = "") {
  if (!card.graded) {
    const key = normalized(card.condition);
    const value = CARD_CONDITION_IDS[key];
    if (!value) errors.push(`${indexLabel}condition must be Near Mint, Lightly Played, Moderately Played, or Heavily Played.`);
    return value ? [{ name: "40001", values: [value] }] : [];
  }

  const graderKey = normalized(card.grader).replace(/\s+/g, "");
  const graderId = GRADER_IDS[graderKey];
  if (!graderId) errors.push(`${indexLabel}grader is not a confirmed eBay grader for this category.`);
  const gradeKey = clean(card.grade).toLowerCase().replace(/\s+/g, " ");
  const gradeId = GRADE_IDS[gradeKey];
  if (!gradeId) errors.push(`${indexLabel}grade is not a confirmed eBay grade for this category.`);
  const descriptors = [];
  if (graderId) descriptors.push({ name: "27501", values: [graderId] });
  if (gradeId) descriptors.push({ name: "27502", values: [gradeId] });
  if (clean(card.certNumber)) {
    if (clean(card.certNumber).length > 30) errors.push(`${indexLabel}certification number must be 30 characters or fewer.`);
    else descriptors.push({ name: "27503", additionalInfo: clean(card.certNumber) });
  }
  return descriptors;
}

function validateCard(card, { label = "", allowGraded = true } = {}) {
  const missing = [];
  const errors = [];
  const addMissing = (field, message) => { if (!clean(card?.[field])) missing.push(`${label}${message}`); };
  addMissing("name", "card name is missing.");
  addMissing("set", "set is unknown or missing.");
  addMissing("number", "card number is unknown or missing.");
  addMissing("rarity", "rarity is missing.");
  addMissing("finish", "finish is missing.");
  addMissing("language", "language is missing.");
  addMissing("condition", "condition is missing.");
  if (card?.graded !== true && card?.graded !== false) missing.push(`${label}graded status is missing.`);
  if (priceToCents(card?.ownerPrice) == null) missing.push(`${label}price is missing or is not a positive amount in dollars and cents.`);
  if (!clean(card?.frontImageUrl)) missing.push(`${label}front photo is missing.`);
  else if (!urlIsHttps(clean(card.frontImageUrl))) errors.push(`${label}front photo must use an HTTPS URL.`);
  if (!clean(card?.backImageUrl)) missing.push(`${label}back photo is missing.`);
  else if (!urlIsHttps(clean(card.backImageUrl))) errors.push(`${label}back photo must use an HTTPS URL.`);
  if (!Number.isInteger(Number(card?.quantity)) || Number(card?.quantity) < 1 || clean(card?.quantity) === "") {
    missing.push(`${label}quantity must be a positive whole number.`);
  }
  if (card?.graded === true) {
    if (!clean(card.grader)) missing.push(`${label}grader is missing for this graded card.`);
    if (!clean(card.grade)) missing.push(`${label}grade is missing for this graded card.`);
  }
  if (card?.graded === true && !allowGraded) errors.push(`${label}graded cards are not supported in this lot draft.`);
  if (isUnknown(card?.set)) missing.push(`${label}set is unknown or missing.`);
  if (isUnknown(card?.number)) missing.push(`${label}card number is unknown or missing.`);
  if (card?.graded === true) descriptorDetails(card, errors, label);
  else if (card?.graded === false && clean(card?.condition)) descriptorDetails(card, errors, label);
  if (blockedIdentity(card)) errors.push(`${label}this Charizard identity is blocked and cannot be listed.`);
  return { missing: [...new Set(missing)], errors: [...new Set(errors)] };
}

function titleForCard(card) {
  const segments = [card.name, card.set, card.number, card.rarity, card.finish, card.language].map(clean).filter(Boolean);
  let title = "";
  for (const segment of segments) {
    const candidate = title ? `${title} - ${segment}` : segment;
    if (candidate.length <= MAX_TITLE_LENGTH) title = candidate;
    else if (!title) title = segment.slice(0, MAX_TITLE_LENGTH).trim();
    else break;
  }
  return title.slice(0, MAX_TITLE_LENGTH).trim();
}

function cardDescription(card) {
  const lines = [
    `Name: ${clean(card.name)}`,
    `Set: ${clean(card.set)}`,
    `Card number: ${clean(card.number)}`,
    `Rarity: ${clean(card.rarity)}`,
    `Finish: ${clean(card.finish)}`,
    `Language: ${clean(card.language)}`,
    `Condition: ${clean(card.condition)}`,
  ];
  if (card.graded) {
    lines.push(`Grader: ${clean(card.grader)}`, `Grade: ${clean(card.grade)}`);
    if (clean(card.certNumber)) lines.push(`Certification number: ${clean(card.certNumber)}`);
  }
  return lines.join("\n");
}

function makeOffer(sku, title, description, price, quantity, categoryId) {
  return {
    sku,
    marketplaceId: MARKETPLACE_ID,
    format: "FIXED_PRICE",
    availableQuantity: quantity,
    categoryId,
    listingDescription: description,
    pricingSummary: { price: { value: price, currency: "USD" } },
  };
}

function buildCardItem(card) {
  const { missing, errors } = validateCard(card);
  if (missing.length || errors.length) return { ok: false, kind: "single", missing, errors };
  const sku = skuFor(`single|${cardIdentity(card)}`);
  const title = titleForCard(card);
  const description = cardDescription(card);
  const imageUrls = [clean(card.frontImageUrl), clean(card.backImageUrl)];
  const inventoryItem = {
    condition: card.graded ? "LIKE_NEW" : "USED_VERY_GOOD",
    conditionDescriptors: descriptorDetails(card, []),
    product: { title, description, imageUrls },
    availability: { shipToLocationAvailability: { quantity: Number(card.quantity) } },
  };
  return {
    ok: true,
    kind: "single",
    sku,
    title,
    description,
    categoryId: SINGLE_CATEGORY_ID,
    ownerPrice: dollars(priceToCents(card.ownerPrice)),
    inventoryItem,
    offer: makeOffer(sku, title, description, dollars(priceToCents(card.ownerPrice)), Number(card.quantity), SINGLE_CATEGORY_ID),
    feeEstimate: estimateCardKeeps({ itemPriceUsd: dollars(priceToCents(card.ownerPrice)), isSingle: true, graded: card.graded }),
  };
}

function buildLotItem(cards) {
  if (!Array.isArray(cards) || cards.length === 0) return { ok: false, kind: "lot", missing: ["lot needs at least two cards."], errors: [] };
  const missing = [];
  const errors = [];
  cards.forEach((card, index) => {
    const result = validateCard(card, { label: `Card ${index + 1}: `, allowGraded: false });
    missing.push(...result.missing);
    errors.push(...result.errors);
  });
  const totalPhysicalCards = cards.reduce((sum, card) => sum + (Number.isInteger(Number(card?.quantity)) && Number(card.quantity) > 0 ? Number(card.quantity) : 0), 0);
  if (totalPhysicalCards < 2) errors.push("a lot must contain at least two physical cards.");
  if (cards.length * 2 > MAX_IMAGES) errors.push(`eBay permits at most ${MAX_IMAGES} photos for this listing; this lot needs fewer cards or fewer photos.`);
  if (missing.length || errors.length) return { ok: false, kind: "lot", missing: [...new Set(missing)], errors: [...new Set(errors)] };

  // No market price is inferred: a lot's total is only the sum of the
  // owner's entered per-card prices multiplied by the entered quantities.
  const totalCents = cards.reduce((sum, card) => sum + priceToCents(card.ownerPrice) * Number(card.quantity), 0);
  const identity = cards.map((card) => `${cardIdentity(card)}|qty:${Number(card.quantity)}`).sort().join("||");
  const sku = skuFor(`lot|${identity}`);
  const sameSet = new Set(cards.map((card) => clean(card.set)));
  const title = (`Pokémon Card Lot - ${totalPhysicalCards} Cards${sameSet.size === 1 ? ` - ${[...sameSet][0]}` : ""}`).slice(0, MAX_TITLE_LENGTH);
  const description = cards.map((card, index) => `Card ${index + 1} (quantity ${Number(card.quantity)}):\n${cardDescription(card)}`).join("\n\n");
  const imageUrls = cards.flatMap((card) => [clean(card.frontImageUrl), clean(card.backImageUrl)]);
  const inventoryItem = {
    condition: "USED",
    product: { title, description, imageUrls },
    availability: { shipToLocationAvailability: { quantity: 1 } },
  };
  return {
    ok: true,
    kind: "lot",
    sku,
    title,
    description,
    categoryId: LOT_CATEGORY_ID,
    ownerPrice: dollars(totalCents),
    inventoryItem,
    offer: makeOffer(sku, title, description, dollars(totalCents), 1, LOT_CATEGORY_ID),
    feeEstimate: estimateCardKeeps({ itemPriceUsd: dollars(totalCents), isSingle: false, graded: false }),
  };
}

function estimateCardKeeps({ itemPriceUsd, shippingChargedUsd = "0", postageUsd = null, isSingle = true, graded = false } = {}) {
  const itemCents = priceToCents(itemPriceUsd);
  const shippingCents = priceToCents(shippingChargedUsd) ?? (Number(shippingChargedUsd) === 0 ? 0 : null);
  if (itemCents == null || shippingCents == null) {
    return { ok: false, error: "Enter a valid item price and shipping charge to estimate fees." };
  }
  const saleCents = itemCents + shippingCents;
  const variableFeeCents = Math.round(saleCents * EBAY_CARD_COST_CONFIG.sellingFeeRate);
  const perOrderFeeCents = saleCents <= 1000 ? 30 : 40;
  const postageCents = postageUsd == null ? null : priceToCents(postageUsd);
  const ownerKeepsCents = postageCents == null ? null : saleCents - variableFeeCents - perOrderFeeCents - postageCents;
  const lowestPublishedEnvelopeCents = Math.min(
    ...Object.values(EBAY_CARD_COST_CONFIG.publishedEnvelopeRatesUsd).flatMap((rates) => Object.values(rates).map((value) => Math.round(value * 100)))
  );
  const keepsBeforePostageCents = saleCents - variableFeeCents - perOrderFeeCents;
  const likelyLossAtPublishedMinimum = isSingle && !graded && keepsBeforePostageCents < lowestPublishedEnvelopeCents;
  const warning = ownerKeepsCents != null && ownerKeepsCents < 0
    ? "This single-card sale would lose money after the estimated eBay fee and postage; consider bundling it into a lot."
    : likelyLossAtPublishedMinimum
      ? "Likely loss: even the lowest postage rate currently published on eBay's official pages would exceed the estimated remainder. Exact postage is unknown; consider selling this card in a lot."
      : postageCents == null
        ? "Net proceeds are unknown until you enter the actual eBay Labels postage quote. A lot can spread the per-order fee across several cards."
        : "Estimate excludes buyer tax and account-specific fee changes; confirm the final amount in eBay.";
  return {
    ok: true,
    itemPriceUsd: dollars(itemCents),
    shippingChargedUsd: dollars(shippingCents),
    sellingFeeUsd: dollars(variableFeeCents),
    perOrderFeeUsd: dollars(perOrderFeeCents),
    postageUsd: postageCents == null ? null : dollars(postageCents),
    postageStatus: postageCents == null ? EBAY_CARD_COST_CONFIG.standardEnvelopePostageStatus : "Owner-entered eBay Labels quote.",
    ownerKeepsUsd: ownerKeepsCents == null ? null : dollars(ownerKeepsCents),
    wouldLoseMoney: ownerKeepsCents == null ? null : ownerKeepsCents < 0,
    likelyLossAtPublishedMinimum,
    suggestLot: Boolean(isSingle && likelyLossAtPublishedMinimum),
    warning,
    gradedCardNotEligibleForStandardEnvelope: Boolean(graded),
  };
}

async function saveUnpublished(draft, { approvedBy, approvedAt, tenantId, policies, connector, fetchImpl } = {}) {
  if (!clean(approvedBy) || !clean(approvedAt) || !Number.isFinite(Date.parse(approvedAt)) || Date.parse(approvedAt) > Date.now() + 5 * 60 * 1000) {
    throw new Error("Owner approval is required before saving an eBay draft.");
  }
  if (!tenantId) throw new Error("A signed-in tenant is required to save this eBay draft.");
  if (!draft?.ok || !draft?.sku || !draft?.inventoryItem || !draft?.offer) {
    throw new Error("The card draft is incomplete; fix the missing fields before saving.");
  }
  const ebay = connector || new EbayConnector();
  const lockKey = `${tenantId}:${draft.sku}`;
  if (saveUnpublished.locks.has(lockKey)) return saveUnpublished.locks.get(lockKey);
  const pending = (async () => {
    try {
      let listingPolicies = policies;
      if (!listingPolicies) {
        if (typeof ebay._getAccessToken !== "function") throw new Error("The connected eBay account could not load its listing policies.");
        listingPolicies = await resolvePolicies(await ebay._getAccessToken(tenantId));
      }
      const missingPolicies = ["fulfillment_policy_id", "payment_policy_id", "return_policy_id", "merchant_location_key"]
        .filter((key) => !clean(listingPolicies?.[key]));
      if (missingPolicies.length) throw new Error("The connected eBay account is missing required business policies or an inventory location.");
      const existingOffers = await ebay.getOffersForSku(draft.sku, { tenantId, fetchImpl, marketplaceId: MARKETPLACE_ID });
      const existing = existingOffers.find((offer) => offer.marketplaceId === MARKETPLACE_ID && offer.categoryId === draft.categoryId) || null;
      if (existing && (existing.status === "PUBLISHED" || existing.listing?.listingId || existing.listingId)) {
        throw new Error("This SKU is already attached to a live eBay listing; refusing to change live inventory.");
      }

      await ebay.createOrReplaceInventoryItem(draft.sku, draft.inventoryItem, { tenantId, fetchImpl });
      let offer = existing;
      let offerCreated = false;
      if (!offer) {
        const offerBody = {
          ...draft.offer,
          listingPolicies: {
            fulfillmentPolicyId: listingPolicies.fulfillment_policy_id,
            paymentPolicyId: listingPolicies.payment_policy_id,
            returnPolicyId: listingPolicies.return_policy_id,
          },
          merchantLocationKey: listingPolicies.merchant_location_key,
        };
        try {
          offer = await ebay.createOffer(offerBody, { tenantId, fetchImpl });
          offerCreated = true;
        } catch (error) {
          // A simultaneous request may have created the unique SKU offer between
          // the lookup and POST. Re-read and reuse it; never issue a second POST.
          const afterRace = await ebay.getOffersForSku(draft.sku, { tenantId, fetchImpl, marketplaceId: MARKETPLACE_ID }).catch(() => []);
          offer = afterRace.find((candidate) => candidate.marketplaceId === MARKETPLACE_ID && candidate.categoryId === draft.categoryId) || null;
          if (!offer) throw error;
        }
      }
      const savedOfferPrice = Number(existing?.pricingSummary?.price?.value);
      const requestedOfferPrice = Number(draft.offer.pricingSummary?.price?.value);
      const priceUnchanged = !existing || !Number.isFinite(savedOfferPrice) || savedOfferPrice === requestedOfferPrice;
      return {
        ok: true,
        sku: draft.sku,
        offerId: offer.offerId,
        offerCreated,
        published: false,
        approval: { approvedBy: clean(approvedBy), approvedAt: new Date(approvedAt).toISOString() },
        note: offerCreated ? "Saved to eBay as an unpublished offer." : "Updated the same eBay SKU and reused its existing unpublished offer; no second offer was created.",
        ...(priceUnchanged ? {} : { warning: "The existing unpublished eBay offer has a different price. Its price was not changed, because this save only creates offers and does not replace an existing offer." }),
      };
    } catch (error) {
      return { ok: false, error: plainEbayError(error) };
    }
  })();
  saveUnpublished.locks.set(lockKey, pending);
  try { return await pending; }
  finally { saveUnpublished.locks.delete(lockKey); }
}
saveUnpublished.locks = new Map();

function plainEbayError(error) {
  const code = error?.code || "";
  const status = error?.statusCode;
  if (code === "ebay_not_connected") return "Connect your eBay account before saving this draft.";
  if (code === "token_refresh_failed") return "eBay could not refresh the connected account. Reconnect eBay and try again.";
  if (code === "offers_lookup_failed") return "eBay could not check whether this card already has an unpublished offer. No new offer was created.";
  if (code === "inventory_item_failed") return `eBay could not save the card details${status ? ` (HTTP ${status})` : ""}. Check the card fields and eBay account access.`;
  if (code === "offer_creation_failed") return `eBay could not save the unpublished offer${status ? ` (HTTP ${status})` : ""}. Check the listing policies and card fields.`;
  if (/live eBay listing/i.test(error?.message || "")) return error.message;
  if (/approval|required|tenant|incomplete|policies/i.test(error?.message || "")) return error.message;
  return "eBay could not save this unpublished card draft. Check the connected account, business policies, and card details.";
}

module.exports = {
  SINGLE_CATEGORY_ID,
  LOT_CATEGORY_ID,
  MAX_TITLE_LENGTH,
  BLOCKED_CARD_IDENTITIES,
  EBAY_CARD_COST_CONFIG,
  buildCardItem,
  buildLotItem,
  estimateCardKeeps,
  saveUnpublished,
  plainEbayError,
};
