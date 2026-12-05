// lib/research/sas/fees.js
// Amazon fees for one unit: referral fee by category, FBA fulfillment fee by size tier and weight, monthly storage and inbound
// placement. Tables are in tables/*.json with their source URLs (see tables/README.md). Pure and offline.
const referral = require("./tables/referral-fees.json");
const fba = require("./tables/fba-fees.json");

const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// ---------- referral fee ----------

const ACCESSORY_RE = /\b(case|cases|cable|cables|charger|chargers|adapter|adapters|mount|mounts|holder|cover|covers|stand|protector|strap|cord|sleeve|dock|hub|stylus|skin|bracket|remote|keyboard cover)\b/i;

// Amazon picks the fee category; this is our best guess from the page's category and title. `check` is true when the guess is
// ambiguous and the real answer is in Seller Central's fee preview.
function pickFeeCategory({ category, breadcrumbs, title } = {}) {
  const cat = String(category || "").trim();
  const crumbs = String(breadcrumbs || "");
  const text = `${title || ""}`;
  const map = referral.mapping;
  let name = map[cat] || null;
  let check = false;
  if (!name) { name = "Everything Else"; check = true; }
  if (/^(Electronics|Computers & Accessories|Cell Phones & Accessories|Camera & Photo)$/.test(cat)) {
    if (ACCESSORY_RE.test(text) || cat === "Cell Phones & Accessories") name = "Electronics Accessories";
    else if (cat === "Computers & Accessories") name = "Computers";
    check = true;
  }
  if (cat === "Clothing, Shoes & Jewelry") {
    if (/shoes|boots|sneakers|sandals|slippers/i.test(crumbs + " " + text)) name = "Footwear";
    else if (/jewelry|necklace|bracelet|earring|ring\b/i.test(crumbs + " " + text)) name = "Jewelry";
    else if (/watches/i.test(crumbs)) name = "Watches";
    else if (/sunglasses|eyewear|glasses/i.test(crumbs + " " + text)) name = "Eyewear";
    else if (/backpack|handbag|luggage|purse/i.test(crumbs + " " + text)) name = "Backpacks, Handbags, and Luggage";
    check = true;
  }
  if (cat === "Home & Kitchen" && /furniture/i.test(crumbs)) { name = "Furniture"; check = true; }
  if (cat === "Home & Kitchen" && /mattress/i.test(crumbs + " " + text)) { name = "Mattresses"; check = true; }
  if (cat === "Appliances") {
    name = /refrigerator|washer|dryer|dishwasher|range|oven|freezer/i.test(text) ? "Appliances - Full-size" : "Appliances - Compact";
    check = true;
  }
  if (cat === "Video Games" && /console/i.test(text)) name = "Video Game Consoles";
  return { name, check };
}

function referralFee({ category, breadcrumbs, title, price } = {}) {
  const p = Number(price);
  const { name, check } = pickFeeCategory({ category, breadcrumbs, title });
  const rule = referral.categories[name];
  if (!Number.isFinite(p) || p <= 0 || !rule) return { ok: false, reason: "no price", category: name };
  let fee = 0;
  let text = "";
  if (rule.type === "flat") { fee = p * rule.rate / 100; text = `${rule.rate}%`; }
  else if (rule.type === "band") {
    const b = rule.bands.find(([cap]) => cap == null || p <= cap);
    fee = p * b[1] / 100; text = `${b[1]}% (price band)`;
  } else if (rule.type === "slice") {
    let left = p, prev = 0;
    for (const [cap, rate] of rule.slices) {
      const part = cap == null ? left : Math.min(left, cap - prev);
      fee += part * rate / 100; left -= part; prev = cap == null ? prev : cap;
      if (left <= 0) break;
    }
    text = rule.slices.map(([cap, rate]) => (cap == null ? `${rate}% above` : `${rate}% up to $${cap}`)).join(", ");
  }
  if (rule.min && fee < rule.min) fee = rule.min;
  if (rule.closingFee) fee += rule.closingFee;
  return {
    ok: true, feeCategory: name, fee: money(fee), rule: text, minimum: rule.min || 0, closingFee: rule.closingFee || 0,
    percent: money((fee / p) * 100),
    checkCategory: check,
    note: check ? "Amazon decides the fee category and this one is a guess from the page. Check Seller Central's fee preview." : null,
    sourceUrl: referral.sourceUrl, fetchedAt: referral.fetchedAt,
  };
}

// ---------- size tier and FBA fulfillment fee ----------

const sortedDesc = (d) => [d.lengthIn, d.widthIn, d.heightIn].map(Number).sort((a, b) => b - a);

function sizeTier({ dims, weightOz } = {}) {
  const w = Number(weightOz);
  if (!dims || !Number.isFinite(w) || w <= 0) return { ok: false, reason: dims ? "no weight on the page" : "no package size on the page" };
  const [L, M, S] = sortedDesc(dims);
  if (![L, M, S].every((v) => Number.isFinite(v) && v > 0)) return { ok: false, reason: "bad package size" };
  const dimOz = (L * Math.max(M, fba.dimWeight.minSideIn) * Math.max(S, fba.dimWeight.minSideIn)) / fba.dimWeight.divisor * 16;
  const billedOz = Math.max(w, dimOz);
  const girth = 2 * (M + S);
  const t = fba.tiers;
  let tier;
  if (w <= t["small-standard"].maxWeightOz && L <= 15 && M <= 12 && S <= 0.75) tier = "small-standard";
  else if (L <= 18 && M <= 14 && S <= 8 && billedOz <= t["large-standard"].maxWeightOz) tier = "large-standard";
  else if (L <= 37 && M <= 28 && S <= 20 && L + girth <= 130 && billedOz <= 800) tier = "small-bulky";
  else if (L <= 59 && M <= 33 && S <= 33 && L + girth <= 130 && billedOz <= 800) tier = "large-bulky";
  else tier = "extra-large";
  return {
    ok: true, tier, label: (t[tier] || {}).label || tier,
    unitWeightOz: money(w), dimWeightOz: money(dimOz), billedOz: money(tier === "small-standard" ? w : billedOz),
    sidesIn: [L, M, S].map(money),
    oversize: tier !== "small-standard" && tier !== "large-standard",
    cubicFeet: Math.round((L * M * S) / 1728 * 10000) / 10000,
  };
}

function isPeak(date, setting = "auto") {
  if (setting === true || setting === false) return setting;
  const d = date instanceof Date ? date : new Date();
  const md = (d.getMonth() + 1) * 100 + d.getDate();
  return md >= 1015 || md <= 114;
}

const bandIndex = (price) => (price < 10 ? 0 : price <= 50 ? 1 : 2);

function fbaFulfillmentFee({ size, price, peak = false, surchargePercent = fba.surchargePercent } = {}) {
  if (!size || !size.ok) return { ok: false, reason: (size && size.reason) || "no size" };
  const p = Number(price);
  if (!Number.isFinite(p) || p <= 0) return { ok: false, reason: "no price" };
  const bi = bandIndex(p);
  const T = fba.tiers[size.tier];
  let base, peakAdd, how;
  if (size.tier === "small-standard") {
    const b = T.bands.find((x) => size.unitWeightOz <= x.maxOz);
    base = b.fee[bi]; peakAdd = b.peakAdd; how = `up to ${b.maxOz} oz`;
  } else if (size.tier === "large-standard") {
    const b = T.bands.find((x) => size.billedOz <= x.maxOz);
    if (b) { base = b.fee[bi]; peakAdd = b.peakAdd; how = `up to ${b.maxOz} oz`; }
    else {
      const o = T.over3lb;
      const steps = Math.ceil((size.billedOz - o.afterOz) / o.perStepOz);
      base = o.base[bi] + steps * o.perStepFee; peakAdd = o.peakAdd;
      how = `first 3 lb plus ${steps} x 4 oz`;
    }
  } else if (size.tier === "small-bulky" || size.tier === "large-bulky") {
    const lb = Math.ceil(size.billedOz / 16);
    base = T.base[bi] + T.perLbAboveFirst * Math.max(0, lb - 1); peakAdd = T.peakAdd;
    how = `${lb} lb billed`;
  } else {
    const lb = Math.ceil(size.billedOz / 16);
    const b = T.bands.find((x) => lb <= x.maxLb) || T.bands[T.bands.length - 1];
    base = b.base[bi] + b.perLb * Math.max(0, lb - b.perLbAfter); peakAdd = b.peakAdd;
    how = `${lb} lb billed`;
  }
  const printed = base + (peak ? peakAdd : 0);
  const fee = printed * (1 + (Number(surchargePercent) || 0) / 100);
  return {
    ok: true, fee: money(fee), printed: money(printed), peak: Boolean(peak), peakAdd: money(peakAdd),
    surchargePercent: Number(surchargePercent) || 0, tier: size.tier, tierLabel: size.label, how,
    priceBand: ["under $10", "$10 to $50", "over $50"][bi],
    sourceUrls: fba.sources.map((s) => s.url), effective: fba.effective, fetchedAt: fba.fetchedAt,
  };
}

// ---------- storage and inbound placement ----------

function monthlyStoragePerUnit({ size, date = new Date() } = {}) {
  if (!size || !size.ok) return { ok: false, reason: "no size" };
  const q4 = date.getMonth() + 1 >= 10;
  const rates = fba.storage.perCubicFootPerMonth[size.oversize ? "oversize" : "standard"];
  const rate = q4 ? rates.octDec : rates.janSep;
  return { ok: true, perMonth: Math.round(size.cubicFeet * rate * 10000) / 10000, ratePerCubicFoot: rate, q4, cubicFeet: size.cubicFeet, sourceUrl: fba.storage.sourceUrl };
}

function inboundPlacementFee({ size, mode = "minimal-mid" } = {}) {
  if (!size || !size.ok) return { ok: false, reason: "no size" };
  if (mode === "optimized") return { ok: true, fee: 0, note: "Amazon-optimized split: no placement fee (you ship to several centers)." };
  const row = fba.inboundPlacement.standard.filter((r) => r.tier === size.tier).find((r) => size.unitWeightOz <= r.maxOz);
  if (!row) return { ok: true, fee: 0, note: "No placement fee in the table for this tier." };
  const fee = mode === "minimal-low" ? row.low : mode === "minimal-high" ? row.high : (row.low + row.high) / 2;
  return { ok: true, fee: money(fee), low: row.low, high: row.high, note: "Minimal-split placement fee; range depends on the inbound region.", sourceUrl: fba.inboundPlacement.sourceUrl };
}

module.exports = { referralFee, pickFeeCategory, sizeTier, fbaFulfillmentFee, monthlyStoragePerUnit, inboundPlacementFee, isPeak, fba, referral };
