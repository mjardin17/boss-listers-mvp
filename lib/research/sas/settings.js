// lib/research/sas/settings.js
// Every number the Amazon check assumes about Josh's own business lives here, in one place, so it can be changed without touching
// the maths. Each value says whether it is a published figure or an ASSUMPTION. A lookup can override any of them.
const DEFAULTS = {
  // Where FBM and eBay parcels leave from. USPS prices depend on the zone (distance) to the buyer, not on the zip alone.
  shipFrom: { label: "New Bedford, MA", zip: "02740" },
  usps: {
    zone: 5,            // ASSUMPTION: a typical buyer is zone 5 from Massachusetts (zones 1-4 are the Northeast, 6-8 the far West). Change per lookup.
    packagingOz: 3,     // ASSUMPTION: mailer or box weight added to the item weight when pricing postage
    packagingCost: 0.6, // ASSUMPTION: dollars of box / mailer / tape per parcel
  },
  fba: {
    inboundShipPerUnit: 0.6,       // ASSUMPTION: dollars per unit to ship stock from you to Amazon
    prepPerUnit: 0.2,              // ASSUMPTION: dollars per unit of your own labels and poly bags (Amazon stopped prep services in the US on 2026-01-01)
    inboundPlacement: "minimal-mid", // "optimized" (no fee) | "minimal-low" | "minimal-mid" | "minimal-high"
    transitDays: 10,               // ASSUMPTION: days from your door to Amazon's shelf (storage starts when it is received)
    surchargePercent: 3.5,         // published: fuel and logistics surcharge since 2026-04-17
    peak: "auto",                  // "auto" (holiday peak card 10-15 to 01-14) | true | false
  },
  ebay: {
    priceFactor: 0.9,       // ASSUMPTION: eBay price = 90% of the Amazon price (same as the product finder)
    promotedRate: 2,        // percent, Listofa default
    shareOfAmazonUnits: 0.05, // ASSUMPTION: Josh sells about 5% of Amazon's monthly units on eBay. NOT measured: type your own from eBay Seller Hub.
  },
  capacity: { maxUnitsPerMonth: 100 }, // ASSUMPTION: the most you would buy and send in a month. Caps the 'your share' sales so a huge seller (rank 2, 80,000 a month) is not read as thousands of sales for you.
  stockUnits: 12,           // ASSUMPTION: how many units one buy would be (sets cash tied up and days to sell out)
  share: {
    // ILLUSTRATIVE Buy Box weights, not Amazon's algorithm. Amazon itself wins the Buy Box far more than any one seller.
    amazonWeight: 4, fbaWeight: 1, fbmWeight: 0.25, buyBoxHolderMultiplier: 2,
  },
  alerts: { lowPrice: 10, manyFbaSellers: 5, sitDays: 90, targetRoiPercent: 30 },
};

const CLAMP = {
  "usps.zone": [1, 9], "usps.packagingOz": [0, 64], "usps.packagingCost": [0, 20],
  "fba.inboundShipPerUnit": [0, 30], "fba.prepPerUnit": [0, 10], "fba.transitDays": [0, 90], "fba.surchargePercent": [0, 25],
  "ebay.priceFactor": [0.3, 1.5], "ebay.promotedRate": [0, 20], "ebay.shareOfAmazonUnits": [0, 1],
  stockUnits: [1, 5000], "capacity.maxUnitsPerMonth": [1, 10000],
  "share.amazonWeight": [0, 50], "share.fbaWeight": [0.1, 10], "share.fbmWeight": [0, 10], "share.buyBoxHolderMultiplier": [1, 10],
  "alerts.lowPrice": [0, 100], "alerts.manyFbaSellers": [1, 100], "alerts.sitDays": [7, 365], "alerts.targetRoiPercent": [0, 500],
};
const ENUMS = { "fba.inboundPlacement": ["optimized", "minimal-low", "minimal-mid", "minimal-high"] };

function clone(o) { return JSON.parse(JSON.stringify(o)); }

function envOverrides(env = process.env) {
  const o = {};
  const n = (k) => (env[k] !== undefined && env[k] !== "" && Number.isFinite(Number(env[k])) ? Number(env[k]) : undefined);
  if (env.SAS_SHIP_FROM_ZIP) o.shipFrom = { zip: String(env.SAS_SHIP_FROM_ZIP).slice(0, 10) };
  if (n("SAS_USPS_ZONE") !== undefined) o.usps = { ...(o.usps || {}), zone: n("SAS_USPS_ZONE") };
  if (n("SAS_PACKAGING_COST") !== undefined) o.usps = { ...(o.usps || {}), packagingCost: n("SAS_PACKAGING_COST") };
  if (n("SAS_EBAY_SHARE") !== undefined) o.ebay = { ...(o.ebay || {}), shareOfAmazonUnits: n("SAS_EBAY_SHARE") };
  if (n("SAS_STOCK_UNITS") !== undefined) o.stockUnits = n("SAS_STOCK_UNITS");
  return o;
}

// Deep merge that only accepts known keys with numbers in range (or listed words). Anything else is ignored, never trusted.
function mergeSettings(base, ...overrides) {
  const out = clone(base);
  const walk = (target, src, path) => {
    if (!src || typeof src !== "object" || Array.isArray(src)) return;
    for (const key of Object.keys(src)) {
      if (!(key in target)) continue;
      const p = path ? `${path}.${key}` : key;
      const cur = target[key];
      const val = src[key];
      if (cur && typeof cur === "object" && !Array.isArray(cur)) { walk(cur, val, p); continue; }
      if (p === "shipFrom.zip" || p === "shipFrom.label") { if (typeof val === "string" && val.trim()) target[key] = val.trim().slice(0, 40); continue; }
      if (p === "fba.peak") { if (val === "auto" || val === true || val === false) target[key] = val; continue; }
      if (ENUMS[p]) { if (ENUMS[p].includes(val)) target[key] = val; continue; }
      if (CLAMP[p]) {
        const n = typeof val === "string" ? Number(val.replace(/[$,%\s]/g, "")) : Number(val);
        if (Number.isFinite(n)) target[key] = Math.min(CLAMP[p][1], Math.max(CLAMP[p][0], n));
      }
    }
  };
  for (const o of overrides) walk(out, o, "");
  return out;
}

function getSettings(overrides = {}, env = process.env) {
  return mergeSettings(DEFAULTS, envOverrides(env), overrides);
}

module.exports = { DEFAULTS, getSettings, mergeSettings, envOverrides };
