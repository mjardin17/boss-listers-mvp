// lib/marketplaceVariations.js
// Real, sourced variation support per marketplace — platform capability AND what OUR
// integration actually does today. Nothing here is aspirational: `ours` only says
// "posts the multi-option listing" for the one path that really does (eBay, through
// lib/channels/ebayGroupListing.js). Sites whose API cannot carry options in one listing
// — or that have no official listing API at all — say so, and BossListers keeps the
// parent/option links (products.parent_sku) so those options can always be posted as
// separate listings instead.
//
// Sources (checked 2026-12-01):
//   eBay      developer.ebay.com AddFixedPriceItem / VariationType (≤250 variations,
//             per-variation SKU, StartPrice, Quantity, pictures)
//   Etsy      developer.etsy.com "Listings Tutorial" + "Third Variation Tutorial"
//             (PUT /v3/application/listings/:id/inventory — products[] with
//             property_values and per-product offerings: price, quantity, sku;
//             up to 3 variation properties)
//   TikTok    partner.tiktokshop.com Create Product API (skus[] up to 300, per-SKU
//             price/quantity, up to 3 sales attributes)
//   Depop     partnerapi.depop.com ProductCreateRequest (one size_id per created
//             product; "non-variant to variant product updates are currently not
//             supported") + changelog
//   Poshmark  no public developer API (checked 2026-11-17; listings are single-item
//             with per-size inventory)
//   Mercari   no public listing API for US Mercari (partner-only); Mercari Shops
//             (Japan) has product variants — not wired here
//   Whatnot   developers.whatnot.com products + variants (our WhatnotConnector creates
//             a product and prices its variants)
//   Shopify   Admin API products/variants (our import maps each variant to its own
//             BossListers SKU); posting to Shopify is RETIRED in multiPlatformPoster
//   Woo       WooCommerce REST v3 variable products + /variations (our connector
//             creates simple products only)
//   Amazon    parent/child ASIN variation relationships (our connector posts a single
//             product/ASIN)
//   Meta      Graph catalog product per item (our connectors post one product per
//             item; no item-group variant listings)
//   Bonanza   listing API creates one listing per item
//
// support levels:
//   "native"            — one parent listing with buyer-selectable options, via the API
//   "separate-listings" — the API only creates one listing per option (links stay in
//                         BossListers via parent_sku)
//   "manual"            — no official listing API we can call; manual listing package

const MARKETPLACES = [
  {
    id: "ebay",
    label: "eBay",
    support: "native",
    ours: "posts-multi-option-listing",
    options: { price: true, quantity: true, photos: true, attributes: true, multiPick: "cart", bundles: false, wholeLot: "separate-listing" },
    note: "One multi-variation listing via the Trading API (this builder's Publish button). Buyer picks one option and a quantity; several selections can sit in the same cart. Preset bundles and the whole-lot price are not an eBay listing feature — switch to the Lot type for a lot.",
    source: "https://developer.ebay.com/devzone/xml/docs/reference/ebay/types/VariationType.html",
  },
  {
    id: "etsy",
    label: "Etsy",
    support: "native",
    ours: "separate-listings",
    options: { price: true, quantity: true, photos: false, attributes: true, multiPick: false, bundles: false, wholeLot: "separate-listing" },
    note: "Etsy's inventory API carries variations with their own price, quantity and SKU (up to 3 variation properties). Our Etsy connector posts single listings only, so options go up as separate listings — parent_sku keeps them linked here.",
    source: "https://developer.etsy.com/documentation/tutorials/listings/",
  },
  {
    id: "whatnot",
    label: "Whatnot",
    support: "native",
    ours: "separate-listings",
    options: { price: true, quantity: true, photos: false, attributes: true, multiPick: false, bundles: false, wholeLot: false },
    note: "Whatnot products have variants with their own price and stock. Our Whatnot connector creates one product with a single price across its variants, so priced-differently options go up as separate products — parent_sku keeps them linked here.",
    source: "https://developers.whatnot.com/",
  },
  {
    id: "tiktok-shop",
    label: "TikTok Shop",
    support: "native",
    ours: "separate-listings",
    options: { price: true, quantity: true, photos: false, attributes: true, multiPick: false, bundles: false, wholeLot: false },
    note: "Create Product takes skus[] (up to 300) with per-SKU price and quantity. Our connector posts one simple product per call, so options go up as separate listings — parent_sku keeps them linked here.",
    source: "https://partner.tiktokshop.com/docv2/page/6502fc8da57708028b42b18a",
  },
  {
    id: "shopify",
    label: "Shopify",
    support: "native",
    ours: "retired",
    options: { price: true, quantity: true, photos: true, attributes: true, multiPick: false, bundles: false, wholeLot: false },
    note: "Shopify products carry variants with their own price and inventory. Posting to Shopify is retired here; the Shopify importer already reads each variant as its own BossListers SKU.",
    source: "https://shopify.dev/docs/api/admin-rest/2024-10/resources/product",
  },
  {
    id: "woocommerce",
    label: "WooCommerce",
    support: "native",
    ours: "separate-listings",
    options: { price: true, quantity: true, photos: false, attributes: true, multiPick: false, bundles: false, wholeLot: false },
    note: "The WooCommerce REST API has variable products with per-variation price/stock. Our connector creates simple products only, so options go up as separate listings — parent_sku keeps them linked here.",
    source: "https://woocommerce.github.io/woocommerce-rest-api-docs/",
  },
  {
    id: "amazon",
    label: "Amazon",
    support: "native",
    ours: "separate-listings",
    options: { price: true, quantity: true, photos: false, attributes: true, multiPick: false, bundles: false, wholeLot: false },
    note: "Amazon variation relationships (parent/child ASINs) are the platform's own model. Our connector posts a single product/ASIN, so options go up as separate listings — parent_sku keeps them linked here.",
    source: "https://sellercentral.amazon.com/help/hub/reference/external/G200336920",
  },
  {
    id: "depop",
    label: "Depop",
    support: "separate-listings",
    ours: "manual",
    options: { price: false, quantity: true, photos: false, attributes: false, multiPick: false, bundles: false, wholeLot: false },
    note: "Depop's partner API creates one product per size (single size_id; non-variant to variant updates are not supported), so each option is its own listing. Listed here through the manual package — one package per option, parent_sku keeps them linked.",
    source: "https://partnerapi.depop.com/api-docs/reference/",
  },
  {
    id: "poshmark",
    label: "Poshmark",
    support: "manual",
    ours: "manual",
    options: { price: false, quantity: false, photos: false, attributes: false, multiPick: false, bundles: false, wholeLot: false },
    note: "Poshmark has no public listing API, and a listing is a single item (one size, one price). Options go up as separate listings by hand — parent_sku keeps them linked here.",
    source: "https://apis.io/providers/poshmark/",
  },
  {
    id: "mercari",
    label: "Mercari",
    support: "manual",
    ours: "manual",
    options: { price: false, quantity: false, photos: false, attributes: false, multiPick: false, bundles: false, wholeLot: false },
    note: "Mercari (US) has no public listing API — integration is partner-only — and a listing is a single item with one price. Options go up as separate listings by hand — parent_sku keeps them linked here.",
    source: "https://github.com/api-evangelist/mercari",
  },
  {
    id: "facebook",
    label: "Facebook Marketplace",
    support: "separate-listings",
    ours: "separate-listings",
    options: { price: false, quantity: true, photos: false, attributes: false, multiPick: false, bundles: false, wholeLot: false },
    note: "Our Graph connector posts one catalog product per item. Options go up as separate listings — parent_sku keeps them linked here.",
    source: null,
  },
  {
    id: "instagram",
    label: "Instagram Shopping",
    support: "separate-listings",
    ours: "separate-listings",
    options: { price: false, quantity: true, photos: false, attributes: false, multiPick: false, bundles: false, wholeLot: false },
    note: "Our Graph connector posts one catalog product per item. Options go up as separate listings — parent_sku keeps them linked here.",
    source: null,
  },
  {
    id: "bonanza",
    label: "Bonanza",
    support: "separate-listings",
    ours: "separate-listings",
    options: { price: false, quantity: true, photos: false, attributes: false, multiPick: false, bundles: false, wholeLot: false },
    note: "Bonanza's API creates one listing per item. Options go up as separate listings — parent_sku keeps them linked here.",
    source: null,
  },
];

const SUPPORT_LABEL = {
  native: "One listing with options",
  "separate-listings": "Separate listings per option",
  manual: "Manual (no listing API)",
};

const OURS_LABEL = {
  "posts-multi-option-listing": "Posts the multi-option listing",
  "separate-listings": "Posts separate listings",
  manual: "Manual listing package",
  retired: "Posting retired",
};

/** The compatibility rows for the preview UI and the report. */
function variationCompatibility() {
  return MARKETPLACES.map((m) => ({ ...m, supportLabel: SUPPORT_LABEL[m.support], oursLabel: OURS_LABEL[m.ours] }));
}

/** Which sites need separate listings instead of one parent listing. */
function needsSeparateListings() {
  return MARKETPLACES.filter((m) => m.support !== "native").map((m) => m.id);
}

module.exports = { MARKETPLACES, variationCompatibility, needsSeparateListings, SUPPORT_LABEL, OURS_LABEL };
