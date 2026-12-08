// lib/research/sas/amazonPage.js
// Reads one public Amazon product page (https://www.amazon.com/dp/ASIN) into plain fields: title, brand, price, rank, who holds
// the Buy Box, package size and weight. Every field is read from what the page shows; a missing field stays null, never guessed.
// Amazon changes its markup, so each field has more than one place it is looked for.
const { decode, textOf, sectionById, num } = require("./text");

// Amazon itself: "Amazon.com", "Amazon", "Amazon.com Services LLC", and Amazon's own used-goods sellers ("Amazon Resale", "Amazon Warehouse").
const AMAZON_SELLER_RE = /^amazon(\.com)?(\s+services(\s+llc)?|\s+resale|\s+warehouse)?\.?$/i;

function firstMatch(html, res) {
  for (const re of res) { const m = re.exec(html); if (m) return m; }
  return null;
}

// Label / value pairs from every details table and bullet list on the page, keys lower-cased.
function readDetails(html) {
  const details = {};
  const put = (label, value) => {
    const k = decode(label).replace(/[\u200e\u200f\u202a-\u202e]/g, "").replace(/[:\s]+$/, "").replace(/\s+/g, " ").trim().toLowerCase();
    const v = textOf(value);
    if (!(k && v && k.length < 80)) return;
    if (!(k in details)) details[k] = v;
    else if (details[k] !== v) { let n = 2; while (`${k} (${n})` in details) n++; details[`${k} (${n})`] = v; } // real pages repeat a label with a different value (e.g. a 2-measure and a 3-measure Item Dimensions)
  };
  for (const id of ["productDetails_techSpec_section_1", "productDetails_techSpec_section_2", "productDetails_detailBullets_sections1", "productDetails_db_sections", "productOverview_feature_div", "technicalSpecifications_section_1", "prodDetails"]) {
    const sec = sectionById(html, id, 400000); // real pages put the Measurements table late inside a very long details block
    if (!sec) continue;
    const rows = sec.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    for (const row of rows) {
      const cells = row.match(/<(th|td)\b[\s\S]*?<\/\1>/gi) || [];
      if (cells.length >= 2) put(textOf(cells[0]), cells[1]);
    }
  }
  const bullets = sectionById(html, "detailBulletsWrapper_feature_div") || sectionById(html, "detailBullets_feature_div") || "";
  for (const li of bullets.match(/<li\b[\s\S]*?<\/li>/gi) || []) {
    const lab = /<span[^>]*class="[^"]*a-text-bold[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(li);
    if (!lab) continue;
    put(textOf(lab[1]), li.replace(lab[0], " "));
  }
  return details;
}

function parseBsr(text) {
  const out = [];
  const t = String(text || "");
  const re = /#\s*([\d,]+)\s+in\s+(.+?)(?=\s*\(\s*See Top|\s+#\s*[\d,]+\s+in\s|$)/g;
  let m;
  while ((m = re.exec(t))) {
    const category = m[2].replace(/\s*\(.*$/, "").trim();
    if (category) out.push({ rank: Number(m[1].replace(/,/g, "")), category });
  }
  return out.map((r, i) => ({ ...r, main: i === 0 }));
}

function parseBought(html) {
  const m = /([\d][\d,.]*)\s*([KkMm])?\+?\s+bought\s+in\s+past\s+month/i.exec(textOf(html));
  if (!m) return null;
  let n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  if (m[2]) n *= /m/i.test(m[2]) ? 1000000 : 1000;
  return Math.round(n);
}

function toInches(v, unit) {
  const u = String(unit || "inches").toLowerCase();
  if (/^(cm|centimeter)/.test(u)) return v / 2.54;
  if (/^(mm|millimeter)/.test(u)) return v / 25.4;
  return v;
}
function toOunces(v, unit) {
  const u = String(unit || "").toLowerCase();
  if (/^(pound|lb)/.test(u)) return v * 16;
  if (/^(gram|g$)/.test(u)) return v / 28.3495;
  if (/^(kilogram|kg)/.test(u)) return v * 35.274;
  return v; // ounces
}

// Two measures only ("3.24"W x 10.68"H", typical for bottles and tubes): treated as a round or square item, depth = width. Flagged.
function parseDims2(text) {
  const t = String(text || "");
  const d = /([\d.]+)\s*"?\s*[A-Za-z]{0,2}\s*[x×]\s*([\d.]+)\s*"?\s*[A-Za-z]{0,2}\s*(inches|inch|in\b|cm|centimeters?|millimeters?|mm)?/i.exec(t);
  if (!d) return null;
  const unit = d[3] || "inches";
  const a = toInches(num(d[1]), unit), b = toInches(num(d[2]), unit);
  if (!(a > 0) || !(b > 0)) return null;
  const w = Math.min(a, b), h = Math.max(a, b);
  return { lengthIn: round2(h), widthIn: round2(w), heightIn: round2(w), twoSidesOnly: true };
}
function parseDims(text) {
  const t = String(text || "");
  const d = /([\d.]+)\s*"?\s*[A-Za-z]?\s*[x×]\s*([\d.]+)\s*"?\s*[A-Za-z]?\s*[x×]\s*([\d.]+)\s*"?\s*[A-Za-z]?\s*(inches|inch|in\b|cm|centimeters?|millimeters?|mm)?/i.exec(t);
  if (!d) return parseDims2(t);
  const unit = d[4] || "inches";
  const sides = [num(d[1]), num(d[2]), num(d[3])].map((v) => (v == null ? null : toInches(v, unit)));
  if (sides.some((v) => v == null || v <= 0)) return null;
  return { lengthIn: round2(sides[0]), widthIn: round2(sides[1]), heightIn: round2(sides[2]) };
}
function parseWeight(text) {
  const w = /([\d][\d.,]*)\s*(ounces?|oz\b|pounds?|lbs?\b|grams?|g\b|kilograms?|kg\b)/i.exec(String(text || ""));
  if (!w) return null;
  const v = num(w[1]);
  return v == null || v <= 0 ? null : round2(toOunces(v, w[2]));
}
const round2 = (n) => Math.round(n * 100) / 100;

// "This item" price in Frequently Bought Together.
function readFbtPrice(html) {
  const i = html.search(/This item:/i);
  if (i < 0) return null;
  const m = /<span class="a-offscreen">\s*\$([\d,]+(?:\.\d{1,2})?)/i.exec(html.slice(i, i + 6000));
  return m ? num(m[1]) : null;
}

function readBuyBox(html, pageText) {
  let shipsFrom = null, soldBy = null;
  const tab = sectionById(html, "tabular-buybox") || "";
  const grab = (name) => {
    const re = new RegExp(`tabular-attribute-name="${name}"[\\s\\S]*?tabular-buybox-text-message[^>]*>([\\s\\S]*?)</(?:span|a)>`, "i");
    const m = re.exec(tab);
    if (m) return textOf(m[1]) || null;
    const re2 = new RegExp(`${name}</span>[\\s\\S]{0,400}?class="tabular-buybox-text-message"[^>]*>([\\s\\S]*?)</(?:span|a)>`, "i");
    const m2 = re2.exec(tab);
    return m2 ? textOf(m2[1]) || null : null;
  };
  shipsFrom = grab("Ships from");
  soldBy = grab("Sold by");
  const merch = textOf(sectionById(html, "merchant-info") || "");
  if ((!shipsFrom || !soldBy) && merch) {
    let m;
    if ((m = /ships from and sold by (.+?)\.?$/i.exec(merch))) { shipsFrom = shipsFrom || m[1]; soldBy = soldBy || m[1]; }
    else if ((m = /sold by (.+?) and fulfilled by amazon/i.exec(merch))) { soldBy = soldBy || m[1]; shipsFrom = shipsFrom || "Amazon"; }
    else if ((m = /ships from (.+?) sold by (.+?)\.?$/i.exec(merch))) { shipsFrom = shipsFrom || m[1]; soldBy = soldBy || m[2]; }
    else if ((m = /^sold by (.+?)\.?$/i.exec(merch))) { soldBy = soldBy || m[1]; }
  }
  if (!shipsFrom && !soldBy) {
    // Text form on newer pages: "Ships from: Amazon.com  Sold by: Amazon.com" or "Ships from and sold by Amazon.com."
    const bb = textOf(sectionById(html, "desktop_buybox") || sectionById(html, "buybox") || "") || "";
    const src = bb || pageText || "";
    let m;
    if ((m = /ships from and sold by\s+([A-Za-z0-9&' -]+?(?:\.com)?)\s*\.(?:\s|$)/i.exec(src))) { shipsFrom = m[1].trim(); soldBy = m[1].trim(); }
    else if ((m = /ships from:\s+([A-Za-z0-9.&' -]{2,40}?)\s+sold by:\s+([A-Za-z0-9.&' -]{2,40}?)(?=\s+(?:To see|Returns|Support|Payment|Add to|Quantity|FREE|Packaging|Details|Gift)|$)/i.exec(src))) { shipsFrom = m[1].trim(); soldBy = m[2].trim(); }
  }
  const soldByAmazon = soldBy ? AMAZON_SELLER_RE.test(soldBy.trim()) : false;
  const shipsAmazon = shipsFrom ? /^amazon/i.test(shipsFrom.trim()) : false;
  let fulfillment = null;
  if (soldBy || shipsFrom) fulfillment = soldByAmazon ? "AMAZON" : shipsAmazon ? "FBA" : "FBM";
  return { shipsFrom, soldBy, soldByAmazon, fulfillment };
}

function readPrice(html) {
  const re = /<span class="(a-price(?: [^"]*)?)"[^>]*>\s*<span class="a-offscreen">\s*\$([\d,]+(?:\.\d{1,2})?)/gi;
  let m;
  const core = sectionById(html, "corePrice_feature_div") || sectionById(html, "corePriceDisplay_desktop_feature_div") || sectionById(html, "apex_desktop") || "";
  while ((m = re.exec(core))) { if (!/a-text-price/.test(m[1])) return num(m[2]); }
  const alt = firstMatch(core, [/id="priceblock_(?:our|deal|sale)price"[^>]*>\s*\$([\d,]+\.\d{2})/i, /id="(?:price_inside_buybox|newBuyBoxPrice)"[^>]*>\s*\$([\d,]+\.\d{2})/i]);
  return alt ? num(alt[1]) : null;
}

function parseProductPage(html) {
  const h = String(html || "");
  if (!h.trim()) return { ok: false, reason: "empty page" };
  const titleRaw = (/<span id="productTitle"[^>]*>([\s\S]*?)<\/span>/i.exec(h) || [])[1];
  if (!titleRaw) {
    if (/couldn['’]t find that page|Page Not Found|looking for something/i.test(h) && h.length < 40000) return { ok: false, reason: "not found", notFound: true };
    return { ok: false, reason: "no product title on the page" };
  }
  const title = textOf(titleRaw);
  const details = readDetails(h);
  const asin = (firstMatch(h, [/<input[^>]+id="ASIN"[^>]+value="([A-Z0-9]{10})"/i, /<input[^>]+value="([A-Z0-9]{10})"[^>]+id="ASIN"/i, /<link rel="canonical" href="[^"]*\/dp\/([A-Z0-9]{10})/i, /data-asin="([A-Z0-9]{10})"/i]) || [])[1] || (details["asin"] || null);

  const bylineHtml = (/<a id="bylineInfo"[^>]*>([\s\S]*?)<\/a>/i.exec(h) || [])[1];
  let brand = null;
  if (bylineHtml) { const t = textOf(bylineHtml); brand = (/^Brand:\s*(.+)$/i.exec(t) || /^Visit the (.+) Store$/i.exec(t) || [])[1] || t || null; }
  if (!brand) brand = details["brand"] || details["brand name"] || null;

  const bsrText = details["best sellers rank"] || "";
  const bsr = parseBsr(bsrText);
  const rating = (/(\d(?:\.\d)?)\s+out of 5 stars/i.exec(textOf(sectionById(h, "acrPopover") || "")) || [])[1];
  const reviewsHtml = (/id="acrCustomerReviewText"[^>]*>([\s\S]*?)<\/span>/i.exec(h) || [])[0] || "";
  const reviews = (/aria-label="([\d,]+)\s*(?:global\s+)?(?:ratings?|reviews?)"/i.exec(reviewsHtml) || /([\d,]+)\s+(?:global\s+)?ratings?/i.exec(textOf(reviewsHtml)) || /\(([\d,]+)\)/.exec(textOf(reviewsHtml)) || [])[1];

  const dimKeys = Object.keys(details).filter((k) => /dimension/.test(k));
  const bestDims = (keys) => {
    const parsed = keys.map((k) => ({ k, d: parseDims(details[k]) })).filter((x) => x.d);
    return parsed.find((x) => !x.d.twoSidesOnly) || parsed[0] || null;   // three measures beat two
  };
  const pkgBest = bestDims(dimKeys.filter((k) => /package/.test(k)));
  const prodBest = bestDims(dimKeys.filter((k) => !/package/.test(k) && /(item|product)/.test(k)).concat(dimKeys.filter((k) => !/package|item|product/.test(k))));
  const pkgDimsText = pkgBest ? details[pkgBest.k] : "";
  const prodDimsText = prodBest ? details[prodBest.k] : "";
  const pkgDims = pkgBest ? pkgBest.d : null;
  const prodDims = prodBest ? prodBest.d : null;
  const pkgWeight = parseWeight(details["item package weight"]) || parseWeight(pkgDimsText.split(";")[1]);
  const itemWeight = parseWeight(details["item weight"]) || parseWeight(prodDimsText.split(";")[1]);
  const dims = pkgDims || prodDims || null;
  const weightOz = pkgWeight || itemWeight || null;
  const sizeSource = pkgDims ? "package" : prodDims ? "product" : null;

  const olpText = textOf((sectionById(h, "olp_feature_div") || "") + " " + (sectionById(h, "mbc") || "") + " " + (sectionById(h, "buybox-see-all-buying-choices") || ""));
  const pageText = textOf(h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " "));
  const otherSellers = /New\s*\((\d+)\)\s*from\s*\$\s*([\d,]+(?:\s*\.\s*\d{2})?)/i.exec(olpText) || /New\s*\((\d+)\)\s*from\s*\$\s*([\d,]+(?:\s*\.\s*\d{2})?)/i.exec(pageText);
  const newOffers = (/New\s*\((\d+)\)/i.exec(olpText) || /(\d+)\s+new\s+from/i.exec(olpText) || otherSellers || [])[1];
  const lowestNew = otherSellers ? num(otherSellers[2].replace(/\s+/g, "")) : null;
  const priceHidden = /To see product details, add this item to your cart/i.test(pageText) || /priceNotAvailable_feature_div/.test(h) && !readPrice(h);

  const bullets = textOf(sectionById(h, "feature-bullets") || "");
  const crumbs = textOf((sectionById(h, "wayfinding-breadcrumbs_feature_div") || "").replace(/<\/a>/gi, " › "));
  const availText = textOf(sectionById(h, "availability") || "");
  const buyBox = readBuyBox(h, pageText);
  // Amazon hides the price from visitors without a delivery location ("add this item to your cart to see the price"). Fall back to
  // the lowest new offer, then the price shown for "This item" in Frequently Bought Together. Both are labelled.
  let price = readPrice(h), priceSource = price != null ? "buy box" : null;
  if (price == null && lowestNew != null) { price = lowestNew; priceSource = "lowest new offer (the Buy Box price was hidden)"; }
  if (price == null) { const fbt = readFbtPrice(h); if (fbt != null) { price = fbt; priceSource = "Frequently Bought Together price for this item (the Buy Box price was hidden)"; } }

  return {
    ok: true,
    asin,
    title,
    brand,
    price,
    priceSource,
    priceHidden: Boolean(priceHidden),
    lowestNew,
    noFeaturedOffer: /No featured offers available/i.test(pageText),
    rating: rating ? Number(rating) : null,
    reviews: reviews ? Number(reviews.replace(/,/g, "")) : null,
    image: (/id="landingImage"[^>]*(?:data-old-hires|src)="(https:[^"]+)"/i.exec(h) || [])[1] || null,
    bsr,
    mainRank: bsr.length ? bsr[0].rank : null,
    mainCategory: bsr.length ? bsr[0].category : null,
    boughtPastMonth: parseBought(h),
    buyBox,
    newOfferCount: newOffers ? Number(newOffers) : null,
    dims,
    weightOz,
    sizeSource,
    hasVariations: /id="twister|id="variation_|twisterContainer/i.test(h),
    unavailable: /currently unavailable/i.test(availText) || /currently unavailable/i.test(textOf(sectionById(h, "outOfStock") || "")),
    breadcrumbs: crumbs || null,
    bullets: bullets || null,
    details,
  };
}

module.exports = { parseProductPage, readDetails, parseBsr, parseDims, parseWeight, parseBought, AMAZON_SELLER_RE };
