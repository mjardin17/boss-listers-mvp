// lib/research/sas/alerts.js
// SAS-style alerts for one product. Each alert has a level (red = stop and check, amber = check, info), a short title and a plain
// reason. Alerts only report what the page, the offers list, the fee maths or the sell check showed. Nothing is invented.
const HAZMAT_KEY_RE = /hazard|dangerous|flammab|safety data|\bsds\b|ghs|aerosol|compressed gas|corrosive|explosive|pesticide|ignitable/i;
// Real pages print generic battery rows on items without batteries (e.g. "Number of batteries: 1 Product Specific batteries required"), so only lithium wording or an explicit Yes counts.
const isBatteryRow = (k, v) => !NO_RE.test(String(v).trim()) && (/lithium|li-ion|li-po/i.test(k + " " + v) || (/^batter(?:y|ies)( required| included)?\??$/i.test(k) && /^yes\b/i.test(String(v).trim())));
const HAZMAT_TEXT_RE = /\b(flammable|aerosol|compressed gas|pesticide|bleach|lighter fluid|propane|butane|ammonia|nail polish remover|acetone|isopropyl|hand sanitizer|essential oil|perfume|cologne|fragrance|spray paint|corrosive|explosive|fireworks)\b/i;
const LIQUID_TEXT_RE = /\b(\d+(?:\.\d+)?\s?(?:fl\.?\s?oz|oz\s+bottle|ml|liters?|litres?|gallons?)|liquid|lotion|serum|shampoo|conditioner|gel|cream|oil|sauce|syrup|spray)\b/i;
const NO_RE = /^(no|none|n\/a|0|not applicable|false)\b/i;
// Categories where Amazon commonly asks sellers for approval. Amazon decides per account: only Seller Central shows what is open to Josh.
const GATED_CATEGORIES = [
  [/^Grocery/i, "Grocery & Gourmet Food"], [/^Beauty/i, "Beauty & Personal Care"], [/^Health/i, "Health & Household"],
  [/^Automotive/i, "Automotive"], [/^Clothing/i, "Clothing, Shoes & Jewelry (some brands and sub-categories)"], [/^Toys/i, "Toys & Games (Q4 holiday approval for some sellers)"],
  [/^Electronics/i, "Electronics (some brands)"], [/^Cell Phones/i, "Cell Phones & Accessories"], [/^Video Games/i, "Video Games"],
];

const A = (level, code, title, reason, extra = {}) => ({ level, code, title, reason, ...extra });

function listingText(listing) {
  return [listing.title, listing.bullets, ...Object.values(listing.details || {})].filter(Boolean).join(" ");
}

function buildAlerts({ listing, offers, mix, size, sales, channels, sellability, settings, ebay }) {
  const out = [];
  const S = settings;

  // 1. Amazon itself (the big one)
  const amazonBuyBox = listing.buyBox && listing.buyBox.fulfillment === "AMAZON";
  const amazonOffer = mix && mix.amazon > 0;
  if (amazonBuyBox || amazonOffer) {
    out.push(A("red", "amazon-on-listing", "AMAZON SELLS THIS ITEM",
      amazonBuyBox ? "Amazon holds the Buy Box. Amazon almost always wins the Buy Box against a small seller, so your share of sales can be close to zero. Skip it unless Amazon often goes out of stock."
        : "Amazon is one of the sellers on this listing. It can take the Buy Box from you at any time."));
  }

  // 2. Hazmat / batteries / liquids
  const details = listing.details || {};
  const hazKeys = Object.entries(details).filter(([k, v]) => HAZMAT_KEY_RE.test(k) && !NO_RE.test(String(v).trim()));
  const hazText = HAZMAT_TEXT_RE.exec(listingText(listing));
  if (hazKeys.length || hazText) {
    out.push(A("red", "hazmat", "Possible hazmat (dangerous goods)",
      `The page ${hazKeys.length ? `lists "${hazKeys[0][0]}"` : `mentions "${hazText[0]}"`}. Dangerous-goods items need Amazon's approval, use a separate and higher FBA fee card (not included in these numbers), and are slow to get into FBA.`));
  }
  const batKeys = Object.entries(details).filter(([k, v]) => isBatteryRow(k, v));
  if (batKeys.length) {
    const lith = batKeys.some(([k, v]) => /lithium/i.test(k + " " + v));
    out.push(A("amber", "batteries", lith ? "Lithium batteries" : "Contains batteries",
      `${lith ? "Lithium batteries are a dangerous-goods review item on Amazon (extra paperwork, possible hazmat fees)." : "Items with batteries can need extra information on Amazon."} Page detail: ${batKeys[0][0]}: ${batKeys[0][1]}.`));
  }
  if (LIQUID_TEXT_RE.test([listing.title, listing.bullets].filter(Boolean).join(" ")) && !hazText) {
    out.push(A("amber", "liquid", "Liquid, gel, cream or spray",
      "Liquids can leak in transit, and some count as dangerous goods (flammables, aerosols). Check Amazon's dangerous-goods rules before sending stock."));
  }

  // 3. Size
  if (size && size.ok && size.oversize) {
    out.push(A("amber", "oversize", `Oversize: ${size.label}`,
      `At ${size.sidesIn.join(" x ")} inches and ${size.billedOz} oz billed weight this is a ${size.label.toLowerCase()} item. FBA fees and storage rates are much higher than for standard size.`));
  }
  if (!size || !size.ok) out.push(A("info", "no-size", "Package size or weight missing", "The page did not show a package size or weight, so FBA fees are not priced. Type them in from the product page or the box."));

  // 4. Gated / brand restricted: the existing eBay sell check (official VeRO list, eBay policies, Listofa VeRO, CPSC) plus Amazon's usual gated categories
  if (sellability && sellability.verdict && sellability.verdict !== "green") {
    const red = sellability.verdict === "red";
    out.push(A(red ? "red" : "amber", "restricted", red ? "Restricted or too risky to sell" : "Brand or rule needs a closer look",
      `${sellability.label || "The sell check flagged this product."} ${(sellability.issues || []).slice(0, 2).map((i) => i.title).join("; ")}.`,
      { sellability: true }));
  }
  const gateHit = listing.mainCategory ? GATED_CATEGORIES.find(([re]) => re.test(listing.mainCategory)) : null;
  if (gateHit) {
    out.push(A("info", "category-approval", `${gateHit[1]} can need Amazon approval`,
      "Amazon asks some sellers for approval in this category, or for certain brands. BossListers cannot see your Seller Central account: open the product in Add a Product to see whether you are gated."));
  }

  // 5. Price
  if (Number.isFinite(listing.price) && listing.price < S.alerts.lowPrice) {
    out.push(A("amber", "low-price", `Price under $${S.alerts.lowPrice}`,
      `At $${listing.price.toFixed(2)} the fixed fees (fulfillment, placement, shipping, prep) take a big share. Check the profit per sale below.`));
  }

  // 6. Sellers
  if (mix && mix.fba >= S.alerts.manyFbaSellers) {
    out.push(A("amber", "many-fba", `${mix.fba}${mix.floor ? "+" : ""} FBA sellers`,
      "Many FBA sellers on one listing means price cuts and a small share for each. The Buy Box is split between them."));
  }
  if (mix && mix.estimated) out.push(A("info", "seller-counts-estimated", "Seller counts are approximate", mix.note || "The offers list could not be read."));
  else if (mix && mix.floor) out.push(A("info", "seller-counts-floor", "Seller counts are a floor", mix.note));

  // 7. Demand quality
  if (sales && !sales.ok) out.push(A("info", "no-sales-estimate", "No sales estimate", sales.reason || "No rank on the page."));
  if (sales && sales.ok && sales.rough) out.push(A("info", "rough-estimate", "Sales estimate is rough", "The rank is far from the table's anchor ranks or near an extrapolated value."));
  if (listing.hasVariations) out.push(A("info", "variations", "Several variations share one rank", "Sizes or colors of this listing often share a rank: one strong variation can make the others look bigger than they are."));
  if (listing.priceSource && listing.priceSource !== "buy box" && listing.priceSource !== "typed by you") out.push(A("amber", "price-not-shown", "Amazon did not show the price", `Amazon hides the price from visitors with no delivery location, so the price used is the ${listing.priceSource}. Type the real price in My numbers (or check the page in your browser) before trusting the profit.`));
  if (listing.noFeaturedOffer && !listing.unavailable) out.push(A("info", "no-buy-box", "No Buy Box winner on the page", "Amazon showed no featured offer. Prices come from the other sellers list. Your share of sales is a guess."));
  if (listing.dims && listing.dims.twoSidesOnly) out.push(A("info", "size-two-sides", "Package size is a guess from two measures", "The page gave only width and height (a bottle or tube), so the depth is taken as the width. Check the box size on Amazon's fee preview."));
  if (listing.unavailable) out.push(A("amber", "unavailable", "Currently unavailable on Amazon", "The page says the item is unavailable. Any rank or price shown may be stale."));

  if (ebay && !ebay.allReal) out.push(A("info", "ebay-assumed", ebay.anyReal ? "eBay numbers are only partly real" : "eBay numbers are assumptions", ebay.summary + " Open Product research in Seller Hub and load the CSV (or type the numbers) in My numbers."));

  // 8. Money
  const live = (channels || []).filter((c) => !c.unavailable && c.profit != null);
  if (live.length) {
    if (live.every((c) => c.profit <= 0)) out.push(A("red", "no-profit", "No profit at this cost", "All three ways to sell lose money at this cost price."));
    live.forEach((c) => {
      if (c.sitsLong && c.profit > 0) {
        const fbaNote = c.id === "fba" ? " Storage fees keep growing, and an aged-inventory surcharge starts after 181 days (not priced here)." : "";
        out.push(A("amber", `sit-${c.id}`, `${c.label}: likely to sit past ${S.alerts.sitDays} days`,
          `${c.daysToSell == null ? "No sales rate is known" : `At about ${c.monthlyUnits} sales a month, ${S.stockUnits} units take ${c.daysToSell} days to sell`}.${fbaNote}`));
      }
      if (c.monthlyUnits != null && c.monthlyUnits < 1) out.push(A("amber", `lowshare-${c.id}`, `${c.label}: under 1 sale a month for you`, "Your share of this product's sales is less than one unit a month."));
    });
  }
  const order = { red: 0, amber: 1, info: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

module.exports = { buildAlerts };
