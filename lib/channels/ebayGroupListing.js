// lib/channels/ebayGroupListing.js
// Group listings: ONE eBay listing covering several inventory items, built by extending the
// existing eBay listing path (EbayConnector) — not a second posting system.
//
//   mode "choices" — one fixed-price listing with an eBay VARIATION per item: the buyer picks
//                    a choice (like "select a figure"), and each choice carries its own photo,
//                    price and stock count. Counted per choice by the stock sync.
//   mode "lot"     — one fixed-price listing with ONE price for everything together, quantity =
//                    the number of complete lots. Every member's count follows the lot.
//
// Everything here is pure or takes its network/token from the caller, so the payload can be
// previewed and tested with no credentials and no calls. NOTHING is posted until the caller
// passes dryRun=false AND confirm "PUBLISH_LIVE" — the same two gates every other listing
// flow in this repo uses.
//
// eBay facts this relies on (Trading API, compatibility 1155):
//   - AddFixedPriceItem with Item.Variations: each Variation has its own SKU, StartPrice and
//     Quantity; the listing-level Quantity is not used when variations are present.
//   - In a Get response, Variation.Quantity is that choice's total (available + sold); the
//     available count is Quantity - Variation.SellingStatus.QuantitySold.
//   - Business policies attach through Item.SellerProfiles (the same policy ids the Inventory
//     API flow uses); either Item.Location or Item.PostalCode is required, taken from the
//     seller's inventory location.

const { XMLParser } = require("fast-xml-parser");
const { checkBlockedItem } = require("../blockedItems");

const CHOICE_NAME = "Option"; // the one variation dimension: the buyer's choice
const CHOICE_VALUE_MAX = 65; // eBay's maximum length for a name/value pair value
const TITLE_MAX = 80;
const MAX_IMAGES = 24;
const MAX_ITEMS = 250; // eBay's maximum variations per listing
const LIVE_CONFIRM = "PUBLISH_LIVE";

class GroupListingError extends Error {
  constructor(code, message, { statusCode = 400, step = null } = {}) {
    super(message);
    this.name = "GroupListingError";
    this.code = code;
    this.statusCode = statusCode;
    this.step = step;
  }
}

const escapeXml = (value) =>
  String(value).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));

/** A price as a 2-decimal string, rounded the way money should be (never 24.98 for 24.99). */
function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return (Math.round(n * 100) / 100).toFixed(2);
}

// The form offers new/used/refurbished; product rows carry eBay's readable names. A condition
// that maps to none of eBay's numbers is rejected here — never sent as a guess.
const CONDITION_ID_BY_NAME = {
  new: 1000,
  used: 3000,
  refurbished: 2500,
  "seller refurbished": 2500,
  "like new": 2750,
  "certified - refurbished": 2000,
  "certified refurbished": 2000,
  "excellent - refurbished": 2010,
  "excellent refurbished": 2010,
  "very good - refurbished": 2020,
  "very good refurbished": 2020,
  "good - refurbished": 2030,
  "good refurbished": 2030,
  "new other": 1500,
  "new other (see details)": 1500,
  "new with defects": 1750,
  "pre-owned - excellent": 2990,
  "pre-owned excellent": 2990,
  "pre-owned - fair": 3010,
  "pre-owned fair": 3010,
  "very good": 4000,
  good: 5000,
  acceptable: 6000,
  "for parts or not working": 7000,
  "for parts": 7000,
};

function tradingConditionId(condition) {
  const key = String(condition ?? "").trim().toLowerCase();
  if (CONDITION_ID_BY_NAME[key] != null) return CONDITION_ID_BY_NAME[key];
  const spaced = key.replace(/-/g, " "); // the Lounge writes "like-new" and "for-parts"
  if (CONDITION_ID_BY_NAME[spaced] != null) return CONDITION_ID_BY_NAME[spaced];
  if (key.startsWith("used")) return 3000;
  if (key.startsWith("new")) return 1000;
  return null;
}

/**
 * Checks a group listing request and normalises it. Returns every problem at once (a preview
 * should show all of them, not one per click). Items may carry the product's real state —
 * existing_quantity, existing_listing_id, existing_group_mode, existing_status — when the
 * caller has just read them from inventory; those checks only run when the fields are present.
 *
 * @param {object} group {mode:"choices"|"lot", title, description, condition, category_id,
 *                        lot_price?, items:[{sku,title,price,quantity,image_url, ...existing}]}
 * @returns {{ok: boolean, errors: string[], normalized: object}}
 */
function validateGroup(group) {
  const errors = [];
  const g = group || {};
  const mode = g.mode;
  if (mode !== "choices" && mode !== "lot") errors.push('mode must be "choices" or "lot"');

  const title = String(g.title || "").trim();
  if (!title) errors.push("title is required");
  else if (title.length > TITLE_MAX) errors.push(`title is ${title.length} chars; eBay's limit is ${TITLE_MAX}`);

  const groupBlocked = checkBlockedItem({ title, description: g.description, items: g.items });
  if (groupBlocked.blocked) errors.push(groupBlocked.reason);

  const description = String(g.description || "").trim();
  if (!description) errors.push("description is required");

  const conditionId = tradingConditionId(g.condition);
  if (!conditionId) errors.push(`condition ${JSON.stringify(String(g.condition ?? ""))} is not recognised; pick new, used or refurbished`);

  const categoryId = String(g.category_id || "").trim();
  if (!categoryId) errors.push("category is required");

  const rawItems = Array.isArray(g.items) ? g.items : [];
  if (rawItems.length < 2) errors.push("a group listing needs at least 2 items");
  if (rawItems.length > MAX_ITEMS) errors.push(`eBay allows at most ${MAX_ITEMS} choices in one listing`);

  const seenSkus = new Set();
  const seenLabels = new Set();
  const items = [];
  rawItems.forEach((raw, index) => {
    const where = `item ${index + 1}`;
    const sku = String(raw?.sku || "").trim();
    if (!sku) { errors.push(`${where}: missing SKU`); return; }
    if (seenSkus.has(sku)) { errors.push(`${where}: duplicate SKU ${sku}`); return; }
    seenSkus.add(sku);

    const stock = raw.existing_quantity != null ? Number(raw.existing_quantity) : null;
    const quantity = Number(raw?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      errors.push(`${where} (${sku}): quantity must be a whole number of 1 or more`);
    } else if (stock != null) {
      if (!Number.isInteger(stock) || stock < 1) errors.push(`${where} (${sku}): out of stock (${raw.existing_quantity})`);
      else if (quantity > stock) errors.push(`${where} (${sku}): only ${stock} in stock, cannot list ${quantity}`);
    }
    if (raw.existing_group_mode) errors.push(`${where} (${sku}): already part of another group listing`);
    // "draft" is allowed: it is an unlisted product with real stock (a variation option,
    // or anything listed straight from "List this"). The route flips it to active once
    // the listing is live. Anything else (archived, sold, …) is not publishable.
    if (raw.existing_status && !["active", "out_of_stock", "draft"].includes(raw.existing_status)) {
      errors.push(`${where} (${sku}): product status is ${raw.existing_status}`);
    }

    const price = money(raw?.price);
    if (mode === "choices" && !(Number(raw?.price) > 0)) errors.push(`${where} (${sku}): a price greater than 0 is required`);

    const rawImageUrls = Array.isArray(raw?.image_urls) ? raw.image_urls : Array.isArray(raw?.images) ? raw.images : [];
    const imageUrls = [...new Set([raw?.image_url, ...rawImageUrls].map((u) => String(u || "").trim()).filter(Boolean))];
    const imageUrl = imageUrls[0] || "";
    if (mode === "choices") {
      if (!imageUrls.length) errors.push(`${where} (${sku}): needs its own photo`);
      else if (imageUrls.some((url) => !/^https?:\/\//i.test(url))) errors.push(`${where} (${sku}): photos must be http(s) URLs`);
      const label = String(raw?.title || "").trim().slice(0, CHOICE_VALUE_MAX);
      if (!label) errors.push(`${where} (${sku}): needs a name the buyer will pick`);
      else if (seenLabels.has(label)) errors.push(`${where} (${sku}): choice name "${label}" is used twice`);
      else seenLabels.add(label);
      items.push({ sku, title: label, price, quantity, image_url: imageUrl, image_urls: imageUrls, condition: raw.condition || null, existing_listing_id: raw.existing_listing_id || null, existing_group_mode: raw.existing_group_mode || null });
    } else {
      items.push({ sku, title: String(raw?.title || "").trim(), price, quantity, image_url: imageUrl, image_urls: imageUrls, existing_listing_id: raw.existing_listing_id || null, existing_group_mode: raw.existing_group_mode || null });
    }
  });

  let lotPrice = null;
  let lotQuantity = null;
  let groupPhoto = null;
  if (mode === "lot") {
    if (!(Number(g.lot_price) > 0)) errors.push("a lot price greater than 0 is required");
    else lotPrice = money(g.lot_price);
    // One lot takes one unit of every member, so the number of complete lots is the scarcest
    // member's count. Members with more keep their spare units as regular stock.
    if (items.length) lotQuantity = Math.min(...items.map((i) => i.quantity));
    if (items.length && !items.some((i) => i.image_url)) errors.push("the lot needs at least one photo");
    // The group photo is the shot with everything together; when supplied it leads the listing's
    // photo order, then each member's photos in member order.
    if (g.group_photo != null && String(g.group_photo).trim()) {
      const url = String(g.group_photo).trim();
      if (!/^https?:\/\//i.test(url)) errors.push("the group photo must be an http(s) URL");
      else groupPhoto = url;
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    normalized: { mode, title, description, condition_id: conditionId, category_id: categoryId, items, ...(mode === "lot" ? { lot_price: lotPrice, lot_quantity: lotQuantity, group_photo: groupPhoto } : {}) },
  };
}

/** Old single-item listings of the members that will be ended once the group listing is live. */
function wouldEnd(normalized) {
  return normalized.items
    .filter((i) => i.existing_listing_id && !i.existing_group_mode)
    .map((i) => ({ sku: i.sku, listing_id: String(i.existing_listing_id) }));
}

/** What the stock sync will save as each member's eBay baseline once the listing is live. */
function linkPatches(normalized, listingId) {
  return normalized.items.map((i) => ({
    sku: i.sku,
    patch: {
      ebay_listing_id: String(listingId),
      last_ebay_quantity: normalized.mode === "lot" ? normalized.lot_quantity : i.quantity,
    },
  }));
}

const moneyAttr = (price) => escapeXml(price);

function buildVariationsXml(items) {
  const pictures = items
    .filter((i) => (i.image_urls || (i.image_url ? [i.image_url] : [])).length)
    .map((i) => {
      const urls = i.image_urls || (i.image_url ? [i.image_url] : []);
      return `<VariationSpecificPictureSet><VariationSpecifics><NameValueList><Name>${escapeXml(CHOICE_NAME)}</Name><Value>${escapeXml(i.title)}</Value></NameValueList></VariationSpecifics>${urls.map((url) => `<PictureURL>${escapeXml(url)}</PictureURL>`).join("")}</VariationSpecificPictureSet>`;
    })
    .join("");
  const set = items.map((i) => `<Value>${escapeXml(i.title)}</Value>`).join("");
  const variations = items
    .map(
      (i) =>
        `<Variation><SKU>${escapeXml(i.sku)}</SKU><StartPrice>${moneyAttr(i.price)}</StartPrice><Quantity>${Number(i.quantity)}</Quantity><VariationSpecifics><NameValueList><Name>${escapeXml(CHOICE_NAME)}</Name><Value>${escapeXml(i.title)}</Value></NameValueList></VariationSpecifics></Variation>`
    )
    .join("");
  return `<Variations>${pictures ? `<Pictures>${pictures}</Pictures>` : ""}<VariationSpecificsSet><NameValueList><Name>${escapeXml(CHOICE_NAME)}</Name>${set}</NameValueList></VariationSpecificsSet>${variations}</Variations>`;
}

/**
 * The AddFixedPriceItem (or VerifyAddFixedPriceItem) <Item> payload. `policies` and `location`
 * may be empty in a preview; the live path fills them from the seller's own eBay account.
 * @param {object} normalized from validateGroup
 * @param {{fulfillment_policy_id?:string, payment_policy_id?:string, return_policy_id?:string}} [policies]
 * @param {{item_location?:string|null, postal_code?:string|null, country?:string|null}} [location]
 */
function buildItemXml(normalized, policies = {}, location = {}) {
  const isChoices = normalized.mode === "choices";
  const memberPhotos = normalized.items.flatMap((i) => (Array.isArray(i.image_urls) && i.image_urls.length ? i.image_urls : [i.image_url]));
  const images = [...new Set((isChoices ? normalized.items.map((i) => i.image_url) : [normalized.group_photo, ...memberPhotos]).filter((u) => u && /^https?:\/\//i.test(u)))].slice(0, MAX_IMAGES);
  // A variation listing's item-level price is the lowest choice (what eBay shows as the
  // listing's price); a lot's price is THE price.
  const startPrice = isChoices
    ? money(Math.min(...normalized.items.map((i) => Number(i.price))))
    : normalized.lot_price;

  const sellerProfiles =
    policies.fulfillment_policy_id && policies.payment_policy_id && policies.return_policy_id
      ? `<SellerProfiles><SellerShippingProfile><ShippingProfileID>${escapeXml(policies.fulfillment_policy_id)}</ShippingProfileID></SellerShippingProfile><SellerPaymentProfile><PaymentProfileID>${escapeXml(policies.payment_policy_id)}</PaymentProfileID></SellerPaymentProfile><SellerReturnProfile><ReturnProfileID>${escapeXml(policies.return_policy_id)}</ReturnProfileID></SellerReturnProfile></SellerProfiles>`
      : "";

  const place = [
    location.country ? `<Country>${escapeXml(location.country)}</Country>` : "",
    location.item_location ? `<Location>${escapeXml(location.item_location)}</Location>` : "",
    location.postal_code ? `<PostalCode>${escapeXml(location.postal_code)}</PostalCode>` : "",
  ].join("");

  return (
    "<Item>" +
    `<Title>${escapeXml(normalized.title)}</Title>` +
    `<Description>${escapeXml(normalized.description)}</Description>` +
    `<PrimaryCategory><CategoryID>${escapeXml(normalized.category_id)}</CategoryID></PrimaryCategory>` +
    `<ConditionID>${Number(normalized.condition_id)}</ConditionID>` +
    "<ListingDuration>GTC</ListingDuration>" +
    "<ListingType>FixedPriceItem</ListingType>" +
    "<Currency>USD</Currency>" +
    `<StartPrice>${startPrice}</StartPrice>` +
    (isChoices ? "" : `<Quantity>${Number(normalized.lot_quantity)}</Quantity>`) +
    (images.length
      ? `<PictureDetails><GalleryURL>${escapeXml(images[0])}</GalleryURL>${images.map((u) => `<PictureURL>${escapeXml(u)}</PictureURL>`).join("")}</PictureDetails>`
      : "") +
    sellerProfiles +
    place +
    (isChoices ? buildVariationsXml(normalized.items) : "") +
    "</Item>"
  );
}

/**
 * The dry-run answer: everything that would happen, built locally with no network, no
 * credentials and no writes. This is what the preview button shows before the OK press.
 */
function previewGroupPost(normalized, policies = {}) {
  const missing = [];
  if (!policies.fulfillment_policy_id) missing.push("policies.fulfillment_policy_id");
  if (!policies.payment_policy_id) missing.push("policies.payment_policy_id");
  if (!policies.return_policy_id) missing.push("policies.return_policy_id");
  const plan = {
    mode: normalized.mode,
    title: normalized.title,
    item_count: normalized.items.length,
    ...(normalized.mode === "choices"
      ? { choices: normalized.items.map((i) => ({ sku: i.sku, title: i.title, price: i.price, quantity: i.quantity, image_url: i.image_url, image_urls: i.image_urls || [] })) }
      : { lot: { price: normalized.lot_price, quantity: normalized.lot_quantity, group_photo: normalized.group_photo || null, photo_order: [...(normalized.group_photo ? [{ url: normalized.group_photo, role: "group" }] : []), ...normalized.items.flatMap((i) => (i.image_urls || [i.image_url]).filter(Boolean).map((url) => ({ url, role: "member", from: i.sku })))], contents: normalized.items.map((i) => ({ sku: i.sku, quantity: i.quantity })) } }),
    would_end: wouldEnd(normalized),
    baselines: linkPatches(normalized, "<the new listing id>").map((p) => ({ sku: p.sku, last_ebay_quantity: p.patch.last_ebay_quantity })),
  };
  return {
    ok: true,
    dry_run: true,
    published: false,
    ready_for_live: missing.length === 0,
    missing,
    note: missing.length
      ? "Preview only — nothing was posted. The business policies and item location are read from your eBay account when you press OK."
      : "Preview only — nothing was posted.",
    plan,
    payloads: { add_fixed_price_item: buildItemXml(normalized, policies) },
    would_call: [
      "POST eBay Trading API (VerifyAddFixedPriceItem) — validation only, creates nothing",
      `POST eBay Trading API (AddFixedPriceItem) — ${normalized.mode === "choices" ? "one listing with " + normalized.items.length + " choices" : "one lot listing, quantity " + normalized.lot_quantity}`,
      `after eBay accepts: save ${normalized.items.length} product(s) against the new listing id`,
      ...plan.would_end.map((w) => `after that: end the old eBay listing ${w.listing_id} for ${w.sku}`),
    ],
  };
}

function defaultTradingUrl() {
  return process.env.EBAY_ENVIRONMENT === "sandbox"
    ? "https://api.sandbox.ebay.com/ws/api.dll"
    : "https://api.ebay.com/ws/api.dll";
}

/**
 * One Trading API call. `fetchImpl` and `tradingUrl` come from the caller, so tests run
 * against a fake with no network. Ack "Warning" counts as success; only "Failure" throws.
 */
async function tradingRequest({ fetchImpl = fetch, token, callName, innerXml, tradingUrl }) {
  if (!token) throw new GroupListingError("missing_token", "an eBay access token is required to post", { statusCode: 401, step: callName });
  let res;
  try {
    res = await fetchImpl(tradingUrl || defaultTradingUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "text/xml",
        "X-EBAY-API-SITEID": "0",
        "X-EBAY-API-COMPATIBILITY-LEVEL": "1155",
        "X-EBAY-API-CALL-NAME": callName,
        "X-EBAY-API-IAF-TOKEN": token,
      },
      body: `<?xml version="1.0" encoding="utf-8"?><${callName}Request xmlns="urn:ebay:apis:eBLBaseComponents">${innerXml}</${callName}Request>`,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new GroupListingError("request_failed", `eBay ${callName} request failed: ${err.message}`, { statusCode: 502, step: callName });
  }
  const text = await res.text();
  let parsed = null;
  try {
    parsed = new XMLParser().parse(text);
  } catch {
    parsed = null;
  }
  const response = parsed ? parsed[`${callName}Response`] : null;
  if (!res.ok || !response || response.Ack === "Failure") {
    const errors = response && response.Errors ? JSON.stringify(response.Errors).slice(0, 300) : text.slice(0, 300);
    throw new GroupListingError("ebay_rejected", `eBay ${callName} failed (HTTP ${res.status}): ${errors}`, { statusCode: res.ok ? 400 : res.status, step: callName });
  }
  return response;
}

module.exports = {
  GroupListingError,
  validateGroup,
  wouldEnd,
  linkPatches,
  buildItemXml,
  previewGroupPost,
  tradingRequest,
  tradingConditionId,
  escapeXml,
  money,
  CHOICE_NAME,
  TITLE_MAX,
  LIVE_CONFIRM,
};
