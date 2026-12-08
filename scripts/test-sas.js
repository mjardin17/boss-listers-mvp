const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const { parseInput, gtinValid } = require("../lib/research/sas/input");
const { parseProductPage } = require("../lib/research/sas/amazonPage");
const { parseOffers } = require("../lib/research/sas/amazonOffers");
const { parseSearch } = require("../lib/research/sas/amazonSearch");
const { estimateMonthlySales, table: bsrTable } = require("../lib/research/sas/bsr");
const fees = require("../lib/research/sas/fees");
const { uspsGroundAdvantage } = require("../lib/research/sas/shipping");
const { getSettings } = require("../lib/research/sas/settings");
const { sellerMix, shareFor } = require("../lib/research/sas/share");
const { analyzeListing } = require("../lib/research/sas/analyze");
const { lookupProduct, lookupFromPhoto } = require("../lib/research/sas/lookup");
const { decodeBarcode, identifyPhoto } = require("../lib/research/sas/photo");
const { recompute } = require("../lib/research/sas/lookup");
const { handleSas, cleanOverrides } = require("../lib/research/sas/api");
const { toText } = require("../lib/research/sas/report");
const eb = require("../lib/research/sas/ebayData");

const fx = (n) => fs.readFileSync(path.join(__dirname, "fixtures", "sas", n), "utf8");
const DEC5 = new Date(2026, 11, 5);   // holiday peak window
const JUN1 = new Date(2026, 5, 1);    // normal season
const near = (a, b, eps = 0.011, _why) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

// ---------------- input ----------------

test("input: ASIN, Amazon link, barcode, keyword, and the cases that must be refused", () => {
  assert.deepStrictEqual(parseInput("b07fz8s74r").asin, "B07FZ8S74R");
  assert.strictEqual(parseInput("https://www.amazon.com/Echo-Dot/dp/B07FZ8S74R/ref=sr_1_1?x=1").asin, "B07FZ8S74R");
  assert.strictEqual(parseInput("https://www.amazon.com/gp/product/B07FZ8S74R").asin, "B07FZ8S74R");
  assert.strictEqual(parseInput("amazon.com/dp/B07FZ8S74R").asin, "B07FZ8S74R");
  const upc = parseInput("0 36000-29145 2");
  assert.strictEqual(upc.kind, "upc"); assert.strictEqual(upc.code, "036000291452");
  assert.strictEqual(parseInput("036000291453").ok, false, "bad check digit is refused, not searched");
  assert.strictEqual(parseInput("4006381333931").kind, "upc", "EAN-13 works");
  assert.strictEqual(parseInput("silicone spatula set").kind, "keyword");
  assert.strictEqual(parseInput("BLENDERPRO1").kind, "keyword", "ten letters that do not look like an ASIN are a product name");
  assert.strictEqual(parseInput("https://amzn.to/3xyz").ok, false);
  assert.strictEqual(parseInput("https://www.amazon.co.uk/dp/B07FZ8S74R").ok, false);
  assert.strictEqual(parseInput("").kind, "empty");
  assert.ok(gtinValid("036000291452") && !gtinValid("036000291450"));
});

// ---------------- page parsing ----------------

test("product page: title, brand, price (not the struck-through one), rank, badge, Buy Box, size, weight", () => {
  const p = parseProductPage(fx("product-fba-toy.html"));
  assert.strictEqual(p.ok, true);
  assert.strictEqual(p.asin, "B0C1234567");
  assert.match(p.title, /^Kids Water Bead Sensory Kit/);
  assert.strictEqual(p.brand, "BeadCo");
  assert.strictEqual(p.price, 16.99, "the $24.99 list price is struck through");
  assert.strictEqual(p.rating, 4.5); assert.strictEqual(p.reviews, 3412);
  assert.deepStrictEqual(p.bsr.map((b) => [b.rank, b.category]), [[4210, "Toys & Games"], [12, "Kids' Arts & Crafts"]]);
  assert.strictEqual(p.mainRank, 4210, "the first (main category) rank is used, not the sub-category rank");
  assert.strictEqual(p.boughtPastMonth, 2000);
  assert.deepStrictEqual(p.buyBox, { shipsFrom: "Amazon.com", soldBy: "BeadCo Direct", soldByAmazon: false, fulfillment: "FBA" });
  assert.strictEqual(p.newOfferCount, 7);
  assert.deepStrictEqual(p.dims, { lengthIn: 9.4, widthIn: 7.1, heightIn: 3.5 });
  assert.strictEqual(p.weightOz, 17.6, "1.1 pounds = 17.6 ounces");
  assert.strictEqual(p.hasVariations, true);
});

test("product page: Amazon as the seller, lithium battery row, dimensions with weight in one cell", () => {
  const p = parseProductPage(fx("product-amazon-sold.html"));
  assert.strictEqual(p.price, 39.99);
  assert.strictEqual(p.brand, "Amazon");
  assert.strictEqual(p.buyBox.soldByAmazon, true);
  assert.strictEqual(p.buyBox.fulfillment, "AMAZON");
  assert.strictEqual(p.weightOz, 12);
  assert.deepStrictEqual(p.dims, { lengthIn: 3.9, widthIn: 3.9, heightIn: 1.7 });
  assert.strictEqual(p.mainCategory, "Electronics");
  assert.match(p.details["batteries"], /Lithium/);
});

test("product page: a missing field stays null, and a blank or not-found page is refused", () => {
  const p = parseProductPage('<span id="productTitle">Plain Thing</span>');
  assert.strictEqual(p.ok, true);
  assert.strictEqual(p.price, null); assert.strictEqual(p.mainRank, null); assert.strictEqual(p.weightOz, null); assert.strictEqual(p.buyBox.fulfillment, null);
  assert.strictEqual(parseProductPage("").ok, false);
  assert.strictEqual(parseProductPage("<html><title>Page Not Found</title>Sorry! We couldn't find that page</html>").notFound, true);
});

test("offers list: new offers only, FBA vs FBM vs Amazon, Buy Box offer marked", () => {
  const o = parseOffers(fx("offers-mixed.html"));
  assert.strictEqual(o.ok, true);
  assert.deepStrictEqual(o.counts, { newOffers: 4, fba: 2, fbm: 1, amazon: 1, unknown: 0 }, "the used Amazon Resale offer is not counted");
  assert.strictEqual(o.offers[0].buyBox, true);
  assert.strictEqual(o.offers[0].soldBy, "BeadCo Direct");
  assert.strictEqual(o.offers[2].soldBy, "Tony's Toys 4 Less");
  assert.strictEqual(o.offers[2].fulfillment, "FBM");
  assert.strictEqual(o.lowestNew, 15.95);
  assert.strictEqual(o.complete, true);
  assert.strictEqual(parseOffers("").ok, false);
  assert.strictEqual(parseOffers("<div>nothing</div>").ok, false);
});

test("search results: sponsored rows are dropped, price, rating and badge are read", () => {
  const s = parseSearch(fx("search-spatula.html"));
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.sponsoredSkipped, 1);
  assert.strictEqual(s.items[0].asin, "B08SPATULA");
  assert.strictEqual(s.items[0].price, 13.97);
  assert.strictEqual(s.items[0].rating, 4.6);
  assert.strictEqual(s.items[0].boughtPastMonth, 5000);
  assert.strictEqual(parseSearch("<html></html>").ok, false);
});

// ---------------- estimated monthly sales ----------------

test("BSR table: the published anchor ranks come back exactly, labelled as an estimate", () => {
  assert.strictEqual(estimateMonthlySales({ rank: 1000, category: "Toys & Games" }).monthly, 4540);
  assert.strictEqual(estimateMonthlySales({ rank: 10000, category: "Home & Kitchen" }).monthly, 950);
  assert.strictEqual(estimateMonthlySales({ rank: 100, category: "Health & Household" }).monthly, 87200);
  const e = estimateMonthlySales({ rank: 4210, category: "Toys & Games" });
  assert.strictEqual(e.label, "ESTIMATE");
  assert.match(e.sourceUrl, /ecominsights/);
  assert.ok(e.low < e.monthly && e.monthly < e.high);
  assert.match(e.accuracy, /7 in 10/);
});

test("BSR table: worse rank means fewer sales, same rank differs by category, outside the anchors is flagged rough", () => {
  let prev = Infinity;
  for (const r of [50, 100, 400, 1000, 3000, 10000, 40000, 100000, 300000]) {
    const m = estimateMonthlySales({ rank: r, category: "Toys & Games" }).monthly;
    assert.ok(m < prev, `rank ${r}`); prev = m;
  }
  assert.ok(estimateMonthlySales({ rank: 1000, category: "Health & Household" }).monthly > estimateMonthlySales({ rank: 1000, category: "Musical Instruments" }).monthly * 10);
  assert.strictEqual(estimateMonthlySales({ rank: 50, category: "Toys & Games" }).rough, true);
  assert.strictEqual(estimateMonthlySales({ rank: 2000, category: "Toys & Games" }).rough, false);
  assert.strictEqual(estimateMonthlySales({ rank: 500, category: "Books" }).ok, false, "no curve for Books: no number is invented");
  assert.strictEqual(estimateMonthlySales({ rank: null, category: "Toys & Games" }).ok, false);
});

test("BSR table: Amazon's own 'bought in past month' badge is a floor when higher than the table", () => {
  const a = estimateMonthlySales({ rank: 50000, category: "Toys & Games", boughtPastMonth: 2000 });
  assert.strictEqual(a.basis, "amazon-badge"); assert.strictEqual(a.monthly, 2000);
  const b = estimateMonthlySales({ rank: 1000, category: "Toys & Games", boughtPastMonth: 100 });
  assert.strictEqual(b.basis, "rank-table"); assert.strictEqual(b.monthly, 4540);
  const c = estimateMonthlySales({ rank: null, category: null, boughtPastMonth: 300 });
  assert.strictEqual(c.ok, true); assert.strictEqual(c.monthly, 300);
  assert.ok(Object.keys(bsrTable.categories).length >= 20);
});

// ---------------- referral fee ----------------

test("referral fee: flat, price band, slice, minimum and closing fee follow the published table", () => {
  assert.strictEqual(fees.referralFee({ category: "Toys & Games", price: 16.99 }).fee, 2.55);
  assert.strictEqual(fees.referralFee({ category: "Home & Kitchen", price: 1.5 }).fee, 0.3, "15% of $1.50 is below the $0.30 minimum");
  assert.strictEqual(fees.referralFee({ category: "Beauty & Personal Care", price: 9.99 }).fee, 0.8, "8% at $10 or less");
  assert.strictEqual(fees.referralFee({ category: "Beauty & Personal Care", price: 10.49 }).fee, 1.57, "15% on the whole price above $10");
  assert.strictEqual(fees.referralFee({ category: "Clothing, Shoes & Jewelry", price: 14, title: "T-shirt" }).fee, 0.7);
  assert.strictEqual(fees.referralFee({ category: "Clothing, Shoes & Jewelry", price: 18, title: "T-shirt" }).fee, 1.8);
  assert.strictEqual(fees.referralFee({ category: "Clothing, Shoes & Jewelry", price: 30, title: "T-shirt" }).fee, 5.1);
  assert.strictEqual(fees.referralFee({ category: "Electronics", price: 150, title: "USB-C cable 6ft charger" }).fee, 19, "15% to $100 plus 8% above");
  assert.strictEqual(fees.referralFee({ category: "Electronics", price: 100, title: "4K Television" }).fee, 8, "consumer electronics 8%");
  assert.strictEqual(fees.referralFee({ category: "Books", price: 10 }).fee, 3.3, "15% + $1.80 closing fee");
  assert.strictEqual(fees.referralFee({ category: "Automotive", price: 20 }).fee, 2.4);
  assert.strictEqual(fees.referralFee({ category: "Something New", price: 20 }).checkCategory, true);
  assert.strictEqual(fees.referralFee({ category: "Toys & Games", price: 0 }).ok, false);
});

// ---------------- size tier + FBA fee ----------------

test("size tier: small standard, large standard, dimensional weight, bulky and extra-large", () => {
  const sz = (l, w, h, oz) => fees.sizeTier({ dims: { lengthIn: l, widthIn: w, heightIn: h }, weightOz: oz });
  assert.strictEqual(sz(8, 5, 0.5, 6).tier, "small-standard");
  assert.strictEqual(sz(8, 5, 1, 6).tier, "large-standard", "over 0.75 inch thick");
  assert.strictEqual(sz(9.4, 7.1, 3.5, 17.6).tier, "large-standard");
  const light = sz(14, 12, 8, 6);
  assert.ok(light.dimWeightOz > 90 && light.billedOz === light.dimWeightOz, "a big light box is billed on dimensional weight");
  assert.strictEqual(sz(30, 20, 10, 200).tier, "small-bulky");
  assert.strictEqual(sz(40, 12, 12, 200).tier, "large-bulky");
  assert.strictEqual(sz(70, 30, 30, 200).tier, "extra-large");
  assert.strictEqual(sz(10, 10, 10, 400).tier, "small-bulky", "over 20 lb leaves standard size");
  assert.strictEqual(sz(5, 5, 5, 0).ok, false);
  assert.strictEqual(fees.sizeTier({ dims: null, weightOz: 5 }).ok, false);
  assert.strictEqual(sz(30, 20, 10, 200).oversize, true);
});

test("FBA fee: rate card rows, price bands, over 3 lb, peak card and the 3.5% surcharge", () => {
  const f = (dims, oz, price, extra = {}) => fees.fbaFulfillmentFee({ size: fees.sizeTier({ dims, weightOz: oz }), price, ...extra });
  const small = { lengthIn: 8, widthIn: 5, heightIn: 0.5 };
  assert.strictEqual(f(small, 6, 12, { surchargePercent: 0 }).fee, 3.45, "small standard 4+ to 6 oz, $10 to $50");
  assert.strictEqual(f(small, 6, 9.99, { surchargePercent: 0 }).fee, 2.56, "under $10 column");
  assert.strictEqual(f(small, 6, 60, { surchargePercent: 0 }).fee, 3.71, "over $50 column");
  assert.strictEqual(f(small, 6, 10, { surchargePercent: 0 }).fee, 3.45, "exactly $10 is the middle band");
  assert.strictEqual(f(small, 6, 50, { surchargePercent: 0 }).fee, 3.45, "exactly $50 is the middle band");
  near(f(small, 6, 12).fee, 3.45 * 1.035);
  near(f(small, 6, 12, { peak: true, surchargePercent: 0 }).fee, 3.65);
  const box = { lengthIn: 7, widthIn: 5, heightIn: 3 };
  assert.strictEqual(f(box, 14, 30, { surchargePercent: 0 }).fee, 4.6, "large standard 12+ to 16 oz");
  // 4 lb unit in a small box: first 3 lb $6.97 + 4 steps of 4 oz at $0.08 each
  const heavy = { lengthIn: 8, widthIn: 6, heightIn: 4 };
  near(f(heavy, 64, 20, { surchargePercent: 0 }).fee, 6.97 + 4 * 0.08);
  near(f(heavy, 64, 20, { peak: true, surchargePercent: 0 }).fee, 7.51 + 4 * 0.08);
  const bulky = f({ lengthIn: 30, widthIn: 20, heightIn: 10 }, 200, 80, { surchargePercent: 0 });
  assert.strictEqual(bulky.tier, "small-bulky");
  near(bulky.fee, 7.55 + 0.38 * (Math.ceil(Math.max(200, 30 * 20 * 10 / 139 * 16) / 16) - 1));
  assert.strictEqual(fees.fbaFulfillmentFee({ size: { ok: false, reason: "x" }, price: 10 }).ok, false);
});

test("peak window, storage rate by month, inbound placement modes", () => {
  assert.strictEqual(fees.isPeak(new Date(2026, 9, 15)), true);
  assert.strictEqual(fees.isPeak(new Date(2026, 9, 14)), false);
  assert.strictEqual(fees.isPeak(new Date(2027, 0, 14)), true);
  assert.strictEqual(fees.isPeak(new Date(2027, 0, 15)), false);
  assert.strictEqual(fees.isPeak(JUN1, true), true, "an explicit setting wins");
  const size = fees.sizeTier({ dims: { lengthIn: 18, widthIn: 12, heightIn: 8 }, weightOz: 40 }); // 1 cubic foot, large standard
  assert.strictEqual(size.cubicFeet, 1);
  assert.strictEqual(fees.monthlyStoragePerUnit({ size, date: JUN1 }).perMonth, 0.78);
  assert.strictEqual(fees.monthlyStoragePerUnit({ size, date: DEC5 }).perMonth, 2.4);
  const big = fees.sizeTier({ dims: { lengthIn: 30, widthIn: 20, heightIn: 10 }, weightOz: 200 });
  assert.strictEqual(fees.monthlyStoragePerUnit({ size: big, date: JUN1 }).ratePerCubicFoot, 0.56, "oversize storage rate");
  const small = fees.sizeTier({ dims: { lengthIn: 8, widthIn: 5, heightIn: 0.5 }, weightOz: 6 });
  assert.strictEqual(fees.inboundPlacementFee({ size: small, mode: "optimized" }).fee, 0);
  assert.strictEqual(fees.inboundPlacementFee({ size: small, mode: "minimal-low" }).fee, 0.14);
  assert.strictEqual(fees.inboundPlacementFee({ size: small, mode: "minimal-high" }).fee, 0.32);
  assert.strictEqual(fees.inboundPlacementFee({ size: small, mode: "minimal-mid" }).fee, 0.23);
});

test("USPS Ground Advantage from the published price list", () => {
  assert.strictEqual(uspsGroundAdvantage({ weightOz: 8, zone: 5 }).price, 8.24);
  assert.strictEqual(uspsGroundAdvantage({ weightOz: 3, zone: 1 }).price, 7.33);
  assert.strictEqual(uspsGroundAdvantage({ weightOz: 16, zone: 5 }).price, 9.29, "1 lb");
  assert.strictEqual(uspsGroundAdvantage({ weightOz: 20.6, zone: 5 }).price, 10.5, "over 1 lb is the 2 lb row");
  assert.strictEqual(uspsGroundAdvantage({ weightOz: 20.6, zone: 8 }).price, 13.42);
  assert.strictEqual(uspsGroundAdvantage({ weightOz: 80 * 16 }).ok, false, "over 70 lb");
  assert.strictEqual(uspsGroundAdvantage({ weightOz: 0 }).ok, false);
});

// ---------------- settings ----------------

test("settings: known keys only, numbers clamped, unknown keys and bad words ignored", () => {
  const s = getSettings({ usps: { zone: "99", packagingCost: -5, junk: 1 }, fba: { peak: true, inboundPlacement: "bogus" }, stockUnits: "30", evil: { a: 1 }, ebay: { shareOfAmazonUnits: 7 } }, {});
  assert.strictEqual(s.usps.zone, 9); assert.strictEqual(s.usps.packagingCost, 0);
  assert.strictEqual(s.fba.peak, true); assert.strictEqual(s.fba.inboundPlacement, "minimal-mid");
  assert.strictEqual(s.stockUnits, 30); assert.strictEqual(s.ebay.shareOfAmazonUnits, 1);
  assert.strictEqual(s.evil, undefined); assert.strictEqual(s.usps.junk, undefined);
  assert.strictEqual(s.shipFrom.zip, "02740"); assert.match(s.shipFrom.label, /New Bedford/);
  assert.strictEqual(getSettings({}, { SAS_USPS_ZONE: "3", SAS_SHIP_FROM_ZIP: "02740" }).usps.zone, 3);
});

// ---------------- sellers and share ----------------

test("share: Amazon on the listing shrinks your share; FBM gets less than FBA; counts fall back to the page when the list is missing", () => {
  const S = getSettings({}, {});
  const offers = parseOffers(fx("offers-mixed.html"));
  const listing = parseProductPage(fx("product-fba-toy.html"));
  const mix = sellerMix({ offers, listing });
  assert.strictEqual(mix.estimated, false);
  const fba = shareFor({ mix, weights: S.share, joshKind: "FBA" });
  const fbm = shareFor({ mix, weights: S.share, joshKind: "FBM" });
  assert.ok(fba > fbm && fba < 0.2 && fba > 0.05);
  const noAmazon = { ...mix, amazon: 0 };
  assert.ok(shareFor({ mix: noAmazon, weights: S.share, joshKind: "FBA" }) > fba);
  const alone = { fba: 0, fbm: 0, amazon: 0, unknown: 0, buyBoxFulfillment: null };
  assert.strictEqual(shareFor({ mix: alone, weights: S.share, joshKind: "FBA" }), 1);
  const fallback = sellerMix({ offers: null, listing });
  assert.strictEqual(fallback.estimated, true);
  assert.strictEqual(fallback.fba, 1); assert.strictEqual(fallback.unknown, 6, "7 new offers, one is the Buy Box");
});

// ---------------- profit, winner, ROI, turnover ----------------

function analyzed(extra = {}) {
  return analyzeListing({
    listing: parseProductPage(fx("product-fba-toy.html")), offers: parseOffers(fx("offers-mixed.html")),
    cost: 6.5, date: DEC5, ...extra,
  });
}

test("profit: every channel's lines add back to the price, monthly = per sale x units, cash = (cost + upfront) x stock", () => {
  const r = analyzed();
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.channels.map((c) => c.id), ["fba", "fbm", "ebay"]);
  for (const c of r.channels) {
    const fe = c.perUnit.reduce((s, x) => s + x.amount, 0);
    near(c.price - fe - r.cost, c.profit, 0.03);
    near(c.profit * c.monthlyUnits, c.monthlyProfit, Math.max(0.5, c.monthlyUnits * 0.02));
    near(c.cashTied, (r.cost + c.upfrontPerUnit) * r.settings.stockUnits, 0.03);
    near(c.roiPercent, (c.profit / (r.cost + c.upfrontPerUnit)) * 100, 0.2);
    assert.ok(c.breakEvenCost > 0);
  }
  const fba = r.channels[0];
  // FBA by hand: referral 2.55, fulfillment large standard 26.89 oz billed (up to 28 oz) $5.57 non-peak band $10-$50... peak +0.32, x1.035
  near(fba.perUnit.find((x) => x.key === "referral").amount, 2.55);
  near(fba.perUnit.find((x) => x.key === "fulfillment").amount, (5.57 + 0.32) * 1.035);
  assert.strictEqual(fba.perUnit.find((x) => x.key === "inbound").amount, 0.6);
});

test("profit: FBM uses USPS from New Bedford and eBay uses the existing Listofa fee maths", () => {
  const r = analyzed();
  const fbm = r.channels[1]; const ebay = r.channels[2];
  // 17.6 oz item + 3 oz packaging = 20.6 oz -> 2 lb row, zone 5 = $10.50
  assert.strictEqual(fbm.perUnit.find((x) => x.key === "postage").amount, 10.5);
  assert.match(fbm.label, /New Bedford/);
  // eBay: price x 0.9 = 15.29; 13.25% + $0.30 = 2.33; promoted 2% = 0.31
  assert.strictEqual(ebay.price, 15.29);
  near(ebay.perUnit.find((x) => x.key === "ebayFee").amount, 15.29 * 0.1325 + 0.3);
  near(ebay.perUnit.find((x) => x.key === "promoted").amount, 15.29 * 0.02);
  assert.match(ebay.priceBasis, /ASSUMPTION/);
  assert.match(ebay.unitsBasis, /ASSUMPTION/);
});

test("winner is the channel with the highest monthly profit, and a custom zone changes postage", () => {
  const r = analyzed();
  const best = r.channels.filter((c) => !c.unavailable).sort((a, b) => b.monthlyProfit - a.monthlyProfit)[0];
  assert.strictEqual(r.winner.id, best.id); assert.strictEqual(r.winner.basis, "monthly-profit");
  const near1 = analyzed({ settings: { usps: { zone: 1 } } });
  assert.ok(near1.channels[1].profit > r.channels[1].profit, "zone 1 postage is cheaper than zone 5");
  const own = analyzed({ ebayMonthlyUnits: 40 });
  assert.strictEqual(own.channels[2].monthlyUnits, 40); assert.match(own.channels[2].unitsBasis, /your own/);
  // a cheaper buy makes more money everywhere
  assert.ok(analyzed({ cost: 3 }).channels[0].profit > r.channels[0].profit);
});

test("no cost typed: no profit or winner is invented, but break-even cost is shown", () => {
  const r = analyzed({ cost: null });
  assert.strictEqual(r.winner.id, null); assert.strictEqual(r.winner.basis, "needs-cost");
  for (const c of r.channels) { assert.strictEqual(c.needsCost, true); assert.strictEqual(c.profit, undefined); assert.ok(c.breakEvenCost >= 0); }
});

test("a product that loses money everywhere says so and has no winner", () => {
  const r = analyzed({ cost: 30 });
  assert.strictEqual(r.winner.id, null);
  assert.match(r.winner.message, /None of the three/);
  assert.ok(r.alerts.some((a) => a.code === "no-profit"));
});

test("turnover: days to sell the stock, turns a year, and the >90 day flag", () => {
  const slow = analyzed({ overrides: { rank: 400000, category: "Toys & Games" }, listing: { ...parseProductPage(fx("product-fba-toy.html")), boughtPastMonth: null } });
  const fba = slow.channels[0];
  assert.ok(fba.daysToSell > 90, `days ${fba.daysToSell}`);
  assert.strictEqual(fba.sitsLong, true);
  assert.ok(slow.alerts.some((a) => a.code === "sit-fba"));
  assert.match(slow.alerts.find((a) => a.code === "sit-fba").reason, /181 days/);
  const fast = analyzed();
  assert.strictEqual(fast.channels[0].sitsLong, false);
  near(fast.channels[0].turnsPerYear, 365 / fast.channels[0].daysToSell, fast.channels[0].turnsPerYear * 0.03);
  // more stock -> more cash tied and more days
  assert.ok(analyzed({ settings: { stockUnits: 100 } }).channels[0].cashTied > fast.channels[0].cashTied * 5);
});

test("storage in the FBA channel grows with slow sales", () => {
  const fastStorage = analyzed().channels[0].perUnit.find((x) => x.key === "storage").amount;
  const slow = analyzed({ overrides: { rank: 400000, category: "Toys & Games" }, listing: { ...parseProductPage(fx("product-fba-toy.html")), boughtPastMonth: null } });
  assert.ok(slow.channels[0].perUnit.find((x) => x.key === "storage").amount > fastStorage * 4);
});

test("missing package size: FBA is not priced and the answer says why; missing price is refused", () => {
  const l = { ...parseProductPage(fx("product-fba-toy.html")), dims: null, weightOz: null };
  const r = analyzeListing({ listing: l, offers: null, cost: 5, date: DEC5 });
  assert.strictEqual(r.channels[0].unavailable, true);
  assert.match(r.channels[0].reason, /size/);
  assert.ok(r.alerts.some((a) => a.code === "no-size"));
  assert.strictEqual(analyzeListing({ listing: { ...l, price: null } }).ok, false);
  // typed-in size fixes it without another Amazon request
  const fixed = analyzeListing({ listing: l, offers: null, cost: 5, date: DEC5, overrides: { dims: { lengthIn: 8, widthIn: 5, heightIn: 0.5 }, weightOz: 6 } });
  assert.strictEqual(fixed.channels[0].unavailable, undefined);
});

// ---------------- alerts ----------------

test("alerts: Amazon on the listing is red and first", () => {
  const r = analyzed();
  assert.strictEqual(r.alerts[0].code, "amazon-on-listing"); assert.strictEqual(r.alerts[0].level, "red");
  assert.strictEqual(r.sellers.amazonSells, true);
  const sold = analyzeListing({ listing: parseProductPage(fx("product-amazon-sold.html")), offers: null, cost: 20, date: DEC5 });
  assert.strictEqual(sold.alerts[0].code, "amazon-on-listing");
  assert.match(sold.alerts[0].reason, /Buy Box/);
});

test("alerts: lithium battery, hazmat wording, oversize, low price, many FBA sellers, sell-check pass-through", () => {
  const sold = analyzeListing({ listing: parseProductPage(fx("product-amazon-sold.html")), offers: null, cost: 20, date: DEC5 });
  assert.ok(sold.alerts.some((a) => a.code === "batteries" && /Lithium/i.test(a.title)));

  const base = parseProductPage(fx("product-fba-toy.html"));
  const haz = analyzeListing({ listing: { ...base, title: "Aerosol spray paint 12 oz flammable", details: {} }, offers: null, cost: 3, date: DEC5 });
  assert.ok(haz.alerts.some((a) => a.code === "hazmat" && a.level === "red"));

  const liquid = analyzeListing({ listing: { ...base, title: "Hand lotion 8 fl oz", details: {}, bullets: "" }, offers: null, cost: 3, date: DEC5 });
  assert.ok(liquid.alerts.some((a) => a.code === "liquid"));

  const over = analyzeListing({ listing: { ...base, dims: { lengthIn: 30, widthIn: 20, heightIn: 10 }, weightOz: 200 }, offers: null, cost: 3, date: DEC5 });
  assert.ok(over.alerts.some((a) => a.code === "oversize"));

  const cheap = analyzeListing({ listing: { ...base, price: 7.5 }, offers: null, cost: 1, date: DEC5 });
  assert.ok(cheap.alerts.some((a) => a.code === "low-price"));
  assert.ok(!analyzed().alerts.some((a) => a.code === "low-price"));

  const crowd = { ok: true, offers: [], counts: { newOffers: 9, fba: 7, fbm: 2, amazon: 0, unknown: 0 }, totalOffers: 9, complete: true };
  const many = analyzeListing({ listing: base, offers: crowd, cost: 3, date: DEC5 });
  assert.ok(many.alerts.some((a) => a.code === "many-fba"));

  const gated = analyzeListing({ listing: base, offers: null, cost: 3, date: DEC5, sellability: { verdict: "yellow", label: "Check first", issues: [{ title: "Nike has an official eBay VeRO participant profile" }] } });
  assert.ok(gated.alerts.some((a) => a.code === "restricted" && a.level === "amber"));
  const red = analyzeListing({ listing: base, offers: null, cost: 3, date: DEC5, sellability: { verdict: "red", label: "Do not sell", issues: [{ title: "Recalled" }] } });
  assert.ok(red.alerts.some((a) => a.code === "restricted" && a.level === "red"));
  // levels sorted red, amber, info
  const order = { red: 0, amber: 1, info: 2 };
  for (let i = 1; i < red.alerts.length; i++) assert.ok(order[red.alerts[i - 1].level] <= order[red.alerts[i].level]);
});

// ---------------- lookup with a fake Amazon ----------------

function fakeAmazon({ blocked = false, searchHtml, productHtml, offersHtml } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (blocked) return { ok: true, status: 202, text: async () => "" };
    let body = "";
    if (url.includes("/s?k=")) body = searchHtml == null ? fx("search-spatula.html") : searchHtml;
    else if (url.includes("/gp/aod/ajax")) body = offersHtml == null ? fx("offers-mixed.html") : offersHtml;
    else if (url.includes("/dp/")) body = productHtml == null ? fx("product-fba-toy.html") : productHtml;
    return { ok: true, status: 200, text: async () => body };
  };
  impl.calls = calls;
  return impl;
}
const NO_RESULTS = "<html><body><div id=\"search\"><span>No results for your search.</span></div></body></html>";
const green = async () => ({ ok: true, verdict: "green", label: "No match", issues: [] });
const fast = { gapMs: 0, retryPauseMs: 0, sellabilityImpl: green, date: DEC5 };

test("lookup by ASIN: product page then offers list, one request each, in order", async () => {
  const f = fakeAmazon();
  const r = await lookupProduct("B0C1234567", { ...fast, fetchImpl: f, cost: 6.5 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(f.calls.length, 2);
  assert.match(f.calls[0], /\/dp\/B0C1234567$/); assert.match(f.calls[1], /gp\/aod\/ajax\?asin=B0C1234567/);
  assert.strictEqual(r.matchedBy, "ASIN"); assert.strictEqual(r.offersRead, true);
  assert.strictEqual(r.sellers.total, 4); assert.strictEqual(r.sellers.amazonSells, true);
  assert.strictEqual(r.sellability.verdict, "green");
});

test("lookup by Amazon link, by name and by barcode", async () => {
  const f1 = fakeAmazon();
  const link = await lookupProduct("https://www.amazon.com/Kids-Beads/dp/B0C1234567?ref=x", { ...fast, fetchImpl: f1 });
  assert.strictEqual(link.ok, true); assert.strictEqual(link.matchedBy, "Amazon link");

  const f2 = fakeAmazon();
  const byName = await lookupProduct("silicone spatula set", { ...fast, fetchImpl: f2 });
  assert.strictEqual(byName.ok, true);
  assert.match(f2.calls[0], /\/s\?k=silicone%20spatula%20set/);
  assert.match(f2.calls[1], /\/dp\/B08SPATULA/, "the first NON-sponsored result is opened");
  assert.strictEqual(byName.candidates.length, 2);
  assert.match(byName.matchedBy, /name search/);

  const f3 = fakeAmazon();
  const byCode = await lookupProduct("036000291452", { ...fast, fetchImpl: f3 });
  assert.strictEqual(byCode.ok, true);
  assert.match(f3.calls[0], /s\?k=036000291452/);
  assert.match(byCode.matchedBy, /barcode 036000291452/);

  const picked = await lookupProduct("silicone spatula set", { ...fast, fetchImpl: fakeAmazon(), pick: "B09OTHER22" });
  assert.strictEqual(picked.asin !== undefined, true);
});

test("lookup: a bad barcode or empty search answers in plain words and never calls Amazon", async () => {
  const f = fakeAmazon();
  const bad = await lookupProduct("036000291453", { ...fast, fetchImpl: f });
  assert.strictEqual(bad.ok, false); assert.match(bad.error, /check digit/);
  const none = await lookupProduct("zzz nothing", { ...fast, fetchImpl: fakeAmazon({ searchHtml: NO_RESULTS }) });
  assert.strictEqual(none.ok, false); assert.match(none.error, /No Amazon results/);
  assert.strictEqual(f.calls.length, 0);
  const upcNone = await lookupProduct("036000291452", { ...fast, fetchImpl: fakeAmazon({ searchHtml: NO_RESULTS }) });
  assert.match(upcNone.error, /no listing for barcode/);
});

test("lookup when Amazon blocks: reported as blocked, PC fallback named, nothing invented", async () => {
  const r = await lookupProduct("B0C1234567", { ...fast, fetchImpl: fakeAmazon({ blocked: true }) });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.blocked, true);
  assert.match(r.fallback, /scripts\/sas-lookup\.js/);
  assert.strictEqual(r.channels, undefined);
  const search = await lookupProduct("spatula", { ...fast, fetchImpl: fakeAmazon({ blocked: true }) });
  assert.strictEqual(search.blocked, true);
  const real403 = await lookupProduct("B0C1234567", { ...fast, fetchImpl: async () => ({ ok: false, status: 403, text: async () => "" }) });
  assert.strictEqual(real403.blocked, true);
});

test("lookup when only the offers list is blocked: the product still works with page-based seller counts", async () => {
  const f = async (url) => (url.includes("/gp/aod/ajax") ? { ok: true, status: 202, text: async () => "" } : { ok: true, status: 200, text: async () => fx("product-fba-toy.html") });
  const r = await lookupProduct("B0C1234567", { ...fast, fetchImpl: f, cost: 6 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.offersRead, false);
  assert.strictEqual(r.sellers.estimated, true);
  assert.ok(r.alerts.some((a) => a.code === "seller-counts-estimated"));
});

test("lookup from a saved page (PC / browser fallback) needs no network", async () => {
  const r = await lookupProduct("B0C1234567", { ...fast, fetchImpl: async () => { throw new Error("no network allowed"); }, pageHtml: fx("product-fba-toy.html"), offersHtml: fx("offers-mixed.html"), cost: 5 });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.source, "saved page");
});

test("lookups are spaced apart: the gate makes the second request wait", async () => {
  const stamps = [];
  const f = async (url) => { stamps.push(Date.now()); return { ok: true, status: 200, text: async () => (url.includes("/gp/aod") ? fx("offers-mixed.html") : fx("product-fba-toy.html")) }; };
  await lookupProduct("B0C1234567", { gapMs: 120, retryPauseMs: 0, fetchImpl: f, sellabilityImpl: green, date: DEC5 });
  assert.ok(stamps[1] - stamps[0] >= 100, `gap ${stamps[1] - stamps[0]}ms`);
});

// ---------------- photo ----------------

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
function ean13Modules(code) {
  const d = code.split("").map(Number);
  let bits = "101";
  for (let i = 0; i < 6; i++) bits += (PARITY[d[0]][i] === "L" ? L : G)[d[i + 1]];
  bits += "01010";
  for (let i = 0; i < 6; i++) bits += R[d[i + 7]];
  return bits + "101";
}
async function barcodePng(code, { scale = 3, quiet = 12, height = 110 } = {}) {
  const bits = ean13Modules(code);
  const w = (bits.length + quiet * 2) * scale;
  const px = Buffer.alloc(w * height, 255);
  for (let i = 0; i < bits.length; i++) if (bits[i] === "1") for (let x = 0; x < scale; x++) for (let y = 10; y < height - 10; y++) px[y * w + (i + quiet) * scale + x] = 0;
  return sharp(px, { raw: { width: w, height, channels: 1 } }).png().toBuffer();
}

test("photo: a real EAN-13 barcode image is decoded locally, also rotated and in a larger photo", async () => {
  const png = await barcodePng("4006381333931");
  const r = await decodeBarcode(png);
  assert.strictEqual(r.found, true); assert.strictEqual(r.code, "4006381333931");
  const rotated = await sharp(png).rotate(90).png().toBuffer();
  assert.strictEqual((await decodeBarcode(rotated)).code, "4006381333931");
  const upcA = await barcodePng("0036000291452");
  assert.strictEqual((await decodeBarcode(upcA)).code, "036000291452", "an EAN-13 with a leading 0 is a UPC-A");
  const big = await sharp({ create: { width: 1200, height: 900, channels: 3, background: "#cccccc" } }).composite([{ input: await sharp(png).resize({ width: 700 }).toBuffer(), left: 250, top: 300 }]).jpeg().toBuffer();
  assert.strictEqual((await decodeBarcode(big)).code, "4006381333931");
});

test("photo: no barcode in the picture is reported, not guessed", async () => {
  const blank = await sharp({ create: { width: 600, height: 400, channels: 3, background: "#888" } }).png().toBuffer();
  const r = await decodeBarcode(blank);
  assert.strictEqual(r.found, false);
  assert.strictEqual((await decodeBarcode(Buffer.from("not an image"))).found, false);
});

test("photo: barcode first; vision model names the product when there is no barcode; neither -> a plain limit message", async () => {
  const png = await barcodePng("4006381333931");
  const withCode = await identifyPhoto(png, "image/png", { visionIdentify: async () => ({ ok: false, reason: "No vision model is available on this server." }) });
  assert.strictEqual(withCode.ok, true); assert.strictEqual(withCode.upc, "4006381333931"); assert.deepStrictEqual(withCode.methods, ["barcode in photo"]);

  const blank = await sharp({ create: { width: 600, height: 400, channels: 3, background: "#888" } }).png().toBuffer();
  const vision = async () => ({ ok: true, productName: "Water Bead Sensory Kit", brand: "BeadCo", query: "BeadCo water bead sensory kit", upc: null, confidence: 0.8 });
  const named = await identifyPhoto(blank, "image/png", { visionIdentify: vision });
  assert.strictEqual(named.ok, true); assert.strictEqual(named.query, "BeadCo water bead sensory kit"); assert.deepStrictEqual(named.methods, ["vision model"]);

  const nothing = await identifyPhoto(blank, "image/png", { visionIdentify: async () => ({ ok: false, reason: "No vision model is available on this server." }) });
  assert.strictEqual(nothing.ok, false);
  assert.match(nothing.error, /could not identify/); assert.match(nothing.limit, /vision model/);
  assert.strictEqual((await identifyPhoto(Buffer.alloc(0), "image/png")).ok, false);
});

test("photo lookup: barcode is searched first, then the product phrase if Amazon has no listing for it", async () => {
  const png = await barcodePng("4006381333931");
  const f = fakeAmazon();
  const r = await lookupFromPhoto(png, "image/png", { ...fast, fetchImpl: f, photoDeps: { visionIdentify: async () => ({ ok: false, reason: "none" }) } });
  assert.strictEqual(r.ok, true); assert.deepStrictEqual(r.photo.methods, ["barcode in photo"]);
  assert.match(f.calls[0], /s\?k=4006381333931/);

  const calls = [];
  const f2 = async (url) => { calls.push(url); const body = url.includes("k=4006381333931") ? "<html><body><div id=\"search\"><span>No results for your search.</span></div></body></html>" : url.includes("/s?k=") ? fx("search-spatula.html") : url.includes("/gp/aod") ? fx("offers-mixed.html") : fx("product-fba-toy.html"); return { ok: true, status: 200, text: async () => body }; };
  const r2 = await lookupFromPhoto(png, "image/png", { ...fast, fetchImpl: f2, photoDeps: { visionIdentify: async () => ({ ok: true, productName: "Spatula set", brand: "", query: "silicone spatula set", upc: null }) } });
  assert.strictEqual(r2.ok, true);
  assert.ok(calls.some((u) => u.includes("silicone%20spatula%20set")));
  assert.ok(r2.photo.notes.some((n) => /found no Amazon listing/.test(n)));

  const blank = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#888" } }).png().toBuffer();
  const lost = await lookupFromPhoto(blank, "image/png", { ...fast, fetchImpl: fakeAmazon(), photoDeps: { visionIdentify: async () => ({ ok: false, reason: "No vision model is available on this server." }) } });
  assert.strictEqual(lost.ok, false); assert.match(lost.limit, /vision model/);
});

// ---------------- sources and safety ----------------

test("fee tables carry their sources and dates, and the rate card has the published first rows", () => {
  const dir = path.join(__dirname, "..", "lib", "research", "sas", "tables");
  const ref = require(path.join(dir, "referral-fees.json"));
  const fba = require(path.join(dir, "fba-fees.json"));
  const usps = require(path.join(dir, "usps-ground-advantage.json"));
  const bsr = require(path.join(dir, "bsr-sales.json"));
  assert.strictEqual(ref.sourceUrl, "https://sell.amazon.com/pricing"); assert.strictEqual(ref.fetchedAt, "2026-12-05");
  assert.ok(fba.sources.length >= 3 && fba.sources.every((s) => /^https:\/\//.test(s.url)));
  assert.strictEqual(fba.effective, "2026-01-15"); assert.strictEqual(fba.surchargePercent, 3.5);
  assert.deepStrictEqual(fba.tiers["small-standard"].bands[0].fee, [2.43, 3.32, 3.58]);
  assert.deepStrictEqual(fba.tiers["large-standard"].over3lb.base, [6.15, 6.97, 7.23]);
  assert.match(usps.sourceUrl, /usps\.com/); assert.strictEqual(usps.effective, "2026-10-04");
  assert.match(bsr.sourceUrl, /ecominsights/); assert.strictEqual(bsr.ranks.length, 4);
  for (const [name, row] of Object.entries(bsr.categories)) assert.ok(row.units.length === 4 && row.units[0] > row.units[3], name);
  assert.ok(fs.existsSync(path.join(dir, "README.md")));
});

test("no key, token or password is written into the Amazon check files", () => {
  const roots = [path.join(__dirname, "..", "lib", "research", "sas"), path.join(__dirname, "fixtures", "sas"), path.join(__dirname, "..", "pages", "api", "research"), path.join(__dirname, "..", "components", "SasCheck.js"), path.join(__dirname, "..", "scripts", "sas-lookup.js")];
  const bad = /(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{12,}|ghp_[A-Za-z0-9]{20,}|xox[bp]-|-----BEGIN [A-Z ]*KEY|(?:api[_-]?key|secret|password|token)["']?\s*[:=]\s*["'][A-Za-z0-9_\-]{16,})/i;
  const walk = (d) => (!fs.existsSync(d) ? [] : fs.statSync(d).isFile() ? [d] : fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])));
  for (const r of roots) for (const f of walk(r)) assert.ok(!bad.test(fs.readFileSync(f, "utf8")), `possible secret in ${f}`);
});

// ---------------- recalculation, API logic, text report ----------------

test("recalculate from a saved lookup: new cost, no network, same facts", async () => {
  const f = fakeAmazon();
  const first = await lookupProduct("B0C1234567", { ...fast, fetchImpl: f, cost: 6.5 });
  assert.strictEqual(first.ok, true);
  const calls = f.calls.length;
  const saved = JSON.parse(JSON.stringify(first.snapshot));   // as if it went through a JSON file from the PC
  const again = recompute(saved, { cost: 3, date: DEC5 });
  assert.strictEqual(again.ok, true); assert.strictEqual(f.calls.length, calls, "no request");
  assert.ok(again.channels[0].profit > first.channels[0].profit);
  assert.strictEqual(again.sellers.fba, first.sellers.fba);
  assert.strictEqual(recompute(null).ok, false);
  const noSize = recompute({ ...saved, listing: { ...saved.listing, dims: null, weightOz: null } }, { cost: 3, date: DEC5 });
  assert.strictEqual(noSize.channels[0].unavailable, true);
  const typed = recompute({ ...saved, listing: { ...saved.listing, dims: null, weightOz: null } }, { cost: 3, date: DEC5, overrides: { dims: { lengthIn: 9, widthIn: 7, heightIn: 3 }, weightOz: 12 } });
  assert.ok(!typed.channels[0].unavailable, "typed size prices FBA");
});

test("saved browser page: read without any Amazon request, with or without its offers list", async () => {
  const f = fakeAmazon();
  const r = await lookupProduct("saved page", { ...fast, fetchImpl: f, pageHtml: fx("product-fba-toy.html"), offersHtml: fx("offers-mixed.html"), cost: 5 });
  assert.strictEqual(r.ok, true); assert.strictEqual(f.calls.length, 0); assert.strictEqual(r.source, "saved page"); assert.strictEqual(r.offersRead, true);
  const bare = await lookupProduct("saved page", { ...fast, fetchImpl: f, pageHtml: fx("product-fba-toy.html"), offersHtml: "", cost: 5 });
  assert.strictEqual(bare.ok, true); assert.strictEqual(bare.offersRead, false); assert.strictEqual(bare.sellers.estimated, true);
});

test("API logic: modes, input limits, overrides are cleaned, errors are plain", async () => {
  const deps = { lookupOpts: { ...fast, fetchImpl: fakeAmazon() } };
  const empty = await handleSas({ mode: "lookup", query: "  " }, deps);
  assert.strictEqual(empty.status, 400);
  const ok = await handleSas({ mode: "lookup", query: "B0C1234567", cost: "6.5", settings: { usps: { zone: 99 }, evil: 1 }, overrides: { weightOz: -4, rank: 500 } }, deps);
  assert.strictEqual(ok.status, 200); assert.strictEqual(ok.json.ok, true);
  assert.strictEqual(ok.json.settings.usps.zone, 9, "zone clamped to 9");
  assert.strictEqual(ok.json.settings.evil, undefined);
  const re = await handleSas({ mode: "recompute", snapshot: ok.json.snapshot, cost: 2 }, deps);
  assert.strictEqual(re.status, 200); assert.strictEqual(re.json.ok, true);
  assert.strictEqual((await handleSas({ mode: "photo", image: "" }, deps)).status, 400);
  assert.strictEqual((await handleSas({ mode: "page", html: "tiny" }, deps)).status, 400);
  assert.strictEqual((await handleSas({ mode: "nope" }, deps)).status, 400);
  const blocked = await handleSas({ mode: "lookup", query: "B0C1234567" }, { lookupOpts: { ...fast, fetchImpl: fakeAmazon({ blocked: true }) } });
  assert.strictEqual(blocked.status, 200); assert.strictEqual(blocked.json.blocked, true); assert.match(blocked.json.fallback, /sas-lookup\.js/);
  const clean = cleanOverrides({ dims: { lengthIn: 5, widthIn: 0, heightIn: 2 }, weightOz: 9, price: "x", category: "Toys & Games", junk: 1 });
  assert.deepStrictEqual(clean, { weightOz: 9, category: "Toys & Games" });
  const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#888" } }).png().toBuffer();
  const photo = await handleSas({ mode: "photo", image: "data:image/png;base64," + png.toString("base64") }, { lookupOpts: { ...fast, fetchImpl: fakeAmazon(), photoDeps: { visionIdentify: async () => ({ ok: false, reason: "No vision model is available on this server." }) } } });
  assert.strictEqual(photo.status, 422); assert.match(photo.json.limit, /vision model/);
});

test("text report: names the winner, the Amazon warning, estimates and the way out when blocked", async () => {
  const sold = analyzeListing({ listing: parseProductPage(fx("product-amazon-sold.html")), offers: null, cost: 20, date: DEC5 });
  const t = toText(sold);
  assert.match(t, /WARNING: AMAZON SELLS THIS ITEM/); assert.match(t, /ESTIMATE/); assert.match(t, /Amazon FBA/);
  const noCost = toText(analyzed({ cost: null }));
  assert.match(noCost, /type a buy cost/);
  assert.match(toText(analyzed()), /WINNER/);
  const blocked = toText({ ok: false, error: "Amazon blocked the search.", fallback: "run it on your PC" });
  assert.match(blocked, /blocked/); assert.match(blocked, /your PC/);
});

// ---------------- real Amazon pages (Internet Archive snapshots, trimmed) ----------------

const real = (asin) => parseProductPage(fx(`real-${asin}.html`));

test("real pages: reviews, brand, size, weight and Amazon-as-seller are read from the real markup", () => {
  const lego = real("B00NHQFA1I");
  assert.strictEqual(lego.brand, "LEGO"); assert.strictEqual(lego.reviews, 58501); assert.strictEqual(lego.mainRank, 79);
  assert.deepStrictEqual(lego.dims, { lengthIn: 14.55, widthIn: 7.05, heightIn: 7.09 }); near(lego.weightOz, 35.27, 0.05, "1 kg");
  assert.strictEqual(lego.buyBox.soldByAmazon, true); assert.strictEqual(lego.buyBox.fulfillment, "AMAZON");
  const hw = real("B000B6MKMO");
  assert.strictEqual(hw.buyBox.soldBy, "Amazon Resale"); assert.strictEqual(hw.buyBox.soldByAmazon, true, "Amazon Resale is Amazon's own used-goods seller");
  near(hw.weightOz, 14.71, 0.01);
  const lf = real("B07B6ZN7P8");
  assert.deepStrictEqual(lf.dims, { lengthIn: 9.17, widthIn: 9.37, heightIn: 1.89 }, "three measures beat the two-measure row");
  const ab = real("B00MNV8E0C");
  assert.strictEqual(ab.buyBox.soldBy, "Amazon.com"); assert.strictEqual(ab.mainCategory, "Our Brands");
  assert.strictEqual(real("B07FZ8S74R").unavailable, true);
  assert.strictEqual(real("B07FZ8S74R").asin, "B07FZ8S74R");
});

test("real pages: a hidden Buy Box price is never invented, the fallback price says where it came from", () => {
  const owala = real("B085DTZQNZ");
  assert.strictEqual(owala.priceHidden, true); assert.strictEqual(owala.price, 22.49);
  assert.match(owala.priceSource, /lowest new offer/); assert.strictEqual(owala.newOfferCount, 16);
  assert.strictEqual(owala.noFeaturedOffer, true); assert.strictEqual(owala.dims.twoSidesOnly, true);
  assert.strictEqual(owala.boughtPastMonth, 20000);
  assert.match(real("B000B6MKMO").priceSource, /Frequently Bought Together/);
  assert.strictEqual(real("B07B6ZN7P8").price, null, "no price anywhere on the page: stays null");
  const r = analyzeListing({ listing: owala, offers: null, cost: 8, date: DEC5 });
  assert.ok(r.alerts.some((a) => a.code === "price-not-shown"));
  assert.ok(r.alerts.some((a) => a.code === "size-two-sides"));
  assert.ok(r.alerts.some((a) => a.code === "no-buy-box"));
});

test("real pages: no price at all asks for one; a typed price works and is labelled typed", () => {
  const slinky = real("B00000IZKX");
  const none = analyzeListing({ listing: slinky, offers: null, cost: 2, date: DEC5 });
  assert.strictEqual(none.ok, false); assert.strictEqual(none.needsPrice, true); assert.match(none.error, /Type the price/);
  const typed = analyzeListing({ listing: slinky, offers: null, cost: 2, date: DEC5, overrides: { price: 5.99 } });
  assert.strictEqual(typed.ok, true); assert.strictEqual(typed.listing.priceSource, "typed by you");
  assert.ok(!typed.alerts.some((a) => a.code === "price-not-shown"));
  assert.ok(typed.alerts.some((a) => a.code === "low-price"));
  assert.strictEqual(typed.sellers.total, null, "no seller information at all is n/a, not 0");
});

test("your monthly sales are capped by what you would buy, so rank 2 is not thousands of sales for you", () => {
  const r = analyzeListing({ listing: real("B085DTZQNZ"), offers: null, cost: 8, date: DEC5 });
  assert.ok(r.sales.monthly > 20000);
  for (const c of r.channels.filter((x) => !x.unavailable)) assert.ok(c.monthlyUnits <= 100, `${c.id} ${c.monthlyUnits}`);
  assert.match(r.channels[0].unitsNote, /Capped at 100/);
  const loose = analyzeListing({ listing: real("B085DTZQNZ"), offers: null, cost: 8, date: DEC5, settings: { capacity: { maxUnitsPerMonth: 1000 } } });
  assert.ok(loose.channels[0].monthlyUnits > 100);
});

test("lithium battery rows count; generic 'batteries required' filler on a LEGO page does not", () => {
  const lego = analyzeListing({ listing: real("B00NHQFA1I"), offers: null, cost: 8, date: DEC5 });
  assert.ok(!lego.alerts.some((a) => a.code === "batteries"));
  const yes = analyzeListing({ listing: { ...real("B00NHQFA1I"), details: { "batteries required?": "Yes" } }, offers: null, cost: 8, date: DEC5 });
  assert.ok(yes.alerts.some((a) => a.code === "batteries"));
});

test("saved real page through the lookup, with the price typed in", async () => {
  const r = await lookupProduct("saved page", { ...fast, pageHtml: fx("real-B0149MC426.html"), offersHtml: "", cost: 3, overrides: { price: 8.99 } });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.asin, "B0149MC426");
  const blocked = await lookupProduct("saved page", { ...fast, pageHtml: fx("real-B0149MC426.html"), offersHtml: "", cost: 3 });
  assert.strictEqual(blocked.ok, false); assert.strictEqual(blocked.needsPrice, true);
  const again = recompute(blocked.snapshot, { cost: 3, date: DEC5, overrides: { price: 8.99 } });
  assert.strictEqual(again.ok, true, "typing the price recalculates from the snapshot");
});

// ---------------- eBay real data ----------------

const TERAPEAK = 'Listing,Avg sold price,Avg shipping,Total sold,Item sales,Bids,Date last sold\n"Kids Water Bead Kit, 12 colors",$14.50,$4.00,30,$435.00,0,"Dec 3, 2026"\nWater beads sensory toy 8000 pack,$9.99,$0.00,70,$699.30,0,"Dec 5, 2026"\nTotal,,,100,,,\n';

test("eBay CSV: Product research columns, quoted commas, total row ignored, weighted by units sold, scaled to 30 days", () => {
  const r = eb.parseSoldTable(TERAPEAK, { days: 90 });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.units, 100); assert.strictEqual(r.rows, 2);
  near(r.avgSoldPrice, (14.5 * 30 + 9.99 * 70) / 100, 0.011); assert.strictEqual(r.avgSoldPrice, 11.34);
  near(r.avgShipping, (4 * 30) / 100, 0.011); assert.strictEqual(r.freeShippingShare, 70);
  near(r.monthlyUnits, 33.3, 0.05);
  assert.strictEqual(r.periodBasis, "the days you entered");
  const noDays = eb.parseSoldTable(TERAPEAK, {});
  assert.match(noDays.periodBasis, /assumed/); assert.ok(noDays.notes.some((n) => /30 days is assumed/.test(n)));
  assert.strictEqual(eb.parseSoldTable(TERAPEAK, { days: 30, match: "beads sensory" }).units, 70, "match keeps only titles with every word");
  assert.strictEqual(eb.parseSoldTable(TERAPEAK, { days: 30, match: "zzz" }).ok, false);
});

test("eBay copied table (tabs) and the Orders report (one row per sale, dates give the period)", () => {
  const pasted = "Listing\tAvg sold price\tAvg shipping\tTotal sold\nWater beads\t$12.00\t$3.50\t12\n";
  const p = eb.parseSoldTable(pasted, { days: 30 });
  assert.strictEqual(p.ok, true); assert.strictEqual(p.avgSoldPrice, 12); assert.strictEqual(p.monthlyUnits, 12);
  const orders = "Sales report for Dec 2026\n\nItem Title,Sold For,Sale Date\nWater beads,$12.00,2026-11-05\nWater beads,$11.00,2026-11-20\nWater beads,$13.00,2026-12-04\n";
  const o = eb.parseSoldTable(orders, {});
  assert.strictEqual(o.ok, true); assert.strictEqual(o.units, 3); assert.strictEqual(o.avgSoldPrice, 12);
  assert.strictEqual(o.days, 30); assert.match(o.periodBasis, /sale date/);
  assert.strictEqual(eb.parseSoldTable("hello", {}).ok, false);
  assert.strictEqual(eb.parseSoldTable("a,b\n1,2\n", {}).ok, false);
});

test("eBay Browse: no token means skipped, a token is sent to eBay only, asking prices are labelled asking", async () => {
  assert.strictEqual((await eb.searchBrowse({ query: "water beads" })).skipped, true);
  let seen = null;
  const fake = async (url, init) => { seen = { url, headers: init.headers }; return { ok: true, status: 200, text: async () => JSON.stringify({ total: 412, itemSummaries: [{ price: { value: "9.99" }, shippingOptions: [{ shippingCost: { value: "0.00" } }] }, { price: { value: "14.50" } }, { price: { value: "11.00" }, shippingOptions: [{ shippingCost: { value: "3.00" } }] }] }) }; };
  const b = await eb.searchBrowse({ query: "water beads", token: "TEST-TOKEN-VALUE", fetchImpl: fake });
  assert.strictEqual(b.ok, true); assert.strictEqual(b.askMedian, 11); assert.strictEqual(b.count, 412);
  assert.match(seen.url, /item_summary\/search\?q=water\+beads/); assert.strictEqual(seen.headers.Authorization, "Bearer TEST-TOKEN-VALUE");
  assert.ok(!JSON.stringify(b).includes("TEST-TOKEN-VALUE"), "the token is never returned");
  const gt = await eb.searchBrowse({ gtin: "036000291452", token: "t", fetchImpl: fake }); assert.match(seen.url, /gtin=036000291452/); assert.strictEqual(gt.ok, true);
  const dead = await eb.searchBrowse({ query: "x", token: "t", fetchImpl: async () => ({ ok: false, status: 401, text: async () => "" }) });
  assert.strictEqual(dead.ok, false); assert.match(dead.reason, /token/);
  const ebay = eb.resolveEbay({ browse: b });
  assert.strictEqual(ebay.priceKind, "asking"); assert.strictEqual(ebay.price, 11); assert.match(ebay.priceBasis, /NOT what buyers paid/);
  assert.strictEqual(ebay.unitsKind, "assumed"); assert.match(ebay.summary, /PART REAL/);
});

test("eBay real-vs-assumed: assumed by default, real with sold CSV, typed numbers win over the CSV", () => {
  assert.match(eb.resolveEbay({}).summary, /ASSUMED/);
  const csv = eb.parseSoldTable(TERAPEAK, { days: 30 });
  const real = eb.resolveEbay({ csv });
  assert.strictEqual(real.allReal, true); assert.match(real.summary, /REAL/);
  assert.strictEqual(real.price, 11.34); assert.strictEqual(real.monthlyUnits, 100);
  const typed = eb.resolveEbay({ csv, manual: { soldPrice: 10, monthlyUnits: 7 } });
  assert.strictEqual(typed.price, 10); assert.strictEqual(typed.monthlyUnits, 7); assert.strictEqual(typed.priceKind, "typed");
  const bad = eb.resolveEbay({ csv: eb.parseSoldTable("nope", {}) });
  assert.ok(bad.csvError); assert.match(bad.summary, /ASSUMED/);
});

test("eBay channel uses real sold price and units instead of the 90% and 5% guesses, and says so", () => {
  const assumed = analyzed();
  assert.match(assumed.channels[2].priceBasis, /ASSUMPTION/); assert.strictEqual(assumed.channels[2].real.price, "assumed");
  assert.ok(assumed.alerts.some((a) => a.code === "ebay-assumed"));
  const ebay = eb.resolveEbay({ csv: eb.parseSoldTable(TERAPEAK, { days: 30 }) });
  const r = analyzed({ ebay });
  const c = r.channels[2];
  assert.strictEqual(c.price, 11.34); assert.match(c.priceBasis, /REAL: average sold price/);
  assert.strictEqual(c.monthlyUnits, 100); assert.match(c.unitsBasis, /REAL/); assert.deepStrictEqual(c.real, { price: "sold", units: "sold" });
  assert.ok(c.perUnit.some((x) => x.key === "shipPaid" && x.amount < 0), "shipping the buyer paid counts as money in");
  near(c.perUnit.find((x) => x.key === "ebayFee").amount, (11.34 + 1.2) * 0.1325 + 0.3, 0.02);
  assert.strictEqual(r.ebay.allReal, true);
  assert.ok(!r.alerts.some((a) => a.code === "ebay-assumed"));
  for (const x of r.channels) { const fe = x.perUnit.reduce((s, y) => s + y.amount, 0); near(x.price - fe - r.cost, x.profit, 0.03); }
  // real eBay units are not capped by the Amazon share cap
  const big = eb.resolveEbay({ manual: { monthlyUnits: 400 } });
  assert.strictEqual(analyzed({ ebay: big }).channels[2].monthlyUnits, 400);
});

test("lookup + API: eBay CSV in the request, Browse via token in the environment, recompute keeps it and the token never leaks", async () => {
  const fakeEbay = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ total: 55, itemSummaries: [{ price: { value: "13.00" } }] }) });
  const first = await lookupProduct("B0C1234567", { ...fast, fetchImpl: fakeAmazon(), cost: 6.5, ebayToken: "SECRET-TOKEN-XYZ", ebayFetchImpl: fakeEbay });
  assert.strictEqual(first.ok, true); assert.strictEqual(first.ebay.priceKind, "asking"); assert.strictEqual(first.ebay.activeListings, 55);
  assert.ok(!JSON.stringify(first).includes("SECRET-TOKEN-XYZ"));
  const deps = { lookupOpts: { ...fast, fetchImpl: fakeAmazon(), ebayToken: null } };
  const withCsv = await handleSas({ mode: "lookup", query: "B0C1234567", cost: 6.5, ebay: { csv: TERAPEAK, days: 30 } }, deps);
  assert.strictEqual(withCsv.json.ebay.allReal, true); assert.strictEqual(withCsv.json.channels[2].price, 11.34);
  const re = await handleSas({ mode: "recompute", snapshot: first.snapshot, cost: 6.5, ebay: { csv: TERAPEAK, days: 60 } }, deps);
  assert.strictEqual(re.json.channels[2].monthlyUnits, 50); assert.strictEqual(re.json.ebay.priceKind, "sold");
  const again = await handleSas({ mode: "recompute", snapshot: first.snapshot, cost: 6.5 }, deps);
  assert.strictEqual(again.json.ebay.priceKind, "asking", "the saved Browse result is reused without a new request");
  const badCsv = await handleSas({ mode: "recompute", snapshot: first.snapshot, cost: 6.5, ebay: { csv: "garbage" } }, deps);
  assert.ok(badCsv.json.ebay.csvError);
  const typedOnly = await handleSas({ mode: "recompute", snapshot: first.snapshot, cost: 6.5, ebay: { soldPrice: 10.5, monthlyUnits: 20 } }, deps);
  assert.strictEqual(typedOnly.json.channels[2].price, 10.5); assert.strictEqual(typedOnly.json.channels[2].monthlyUnits, 20);
});

// ---- Phone version (PWA + live camera scan) ----
test("camera scan: a code is accepted only with a good check digit, read on two frames in a row", () => {
  const { createStableReader, usableCode, upcEtoA } = require("../lib/research/sas/scanLogic");
  assert.strictEqual(usableCode("036000291452"), "036000291452");
  assert.strictEqual(usableCode("036000291453"), null); // one digit off: a mis-read frame
  assert.strictEqual(usableCode("hello"), null);
  assert.strictEqual(usableCode("04252614"), "042100005264"); // short UPC-E expands to the full UPC-A
  const r = createStableReader({ need: 2 });
  assert.strictEqual(r.feed("036000291452"), null); // first sighting
  assert.strictEqual(r.feed("036000291453"), null); // a bad-check-digit frame is ignored (neither counted nor accepted)
  assert.strictEqual(r.feed("036000291452"), "036000291452"); // the same good code again: accepted
  const r2 = createStableReader({ need: 2 });
  r2.feed("036000291452");
  assert.strictEqual(r2.feed("0012345678905"), null); // a different valid code resets the count
  assert.strictEqual(r2.feed("0012345678905"), "0012345678905");
});

test("research installs as a phone app: manifest, icons at their stated sizes, per-page manifest link", async () => {
  const fs = require("fs"), path = require("path");
  const pub = path.join(__dirname, "..", "public");
  const m = JSON.parse(fs.readFileSync(path.join(pub, "manifest-research.json"), "utf8"));
  assert.strictEqual(m.display, "standalone");
  assert.ok(m.name && m.short_name && m.start_url.startsWith("/research") && m.id === "/research");
  assert.ok(m.shortcuts.some((x) => /scan=1/.test(x.url)));
  assert.ok(m.icons.some((i) => i.purpose === "maskable") && m.icons.some((i) => i.sizes === "192x192") && m.icons.some((i) => i.sizes === "512x512"));
  const sharp = require("sharp");
  for (const i of m.icons) {
    const meta = await sharp(path.join(pub, i.src.replace(/^\//, ""))).metadata();
    assert.strictEqual(`${meta.width}x${meta.height}`, i.sizes, i.src);
  }
  const doc = fs.readFileSync(path.join(__dirname, "..", "pages", "_document.js"), "utf8");
  assert.match(doc, /"\/research"/);
  assert.match(doc, /manifest-research\.json/);
  assert.match(doc, /href=\{pwa\.manifest\}/); // one manifest link only, chosen per page (two links = the first one wins)
  const page = fs.readFileSync(path.join(__dirname, "..", "pages", "research.js"), "utf8");
  assert.ok(!/rel="manifest"/.test(page));
});

test("the phone screen has the camera scanner, a Take photo button for the rear camera, and a stacked results layout", () => {
  const fs = require("fs"), path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "..", "components", "SasCheck.js"), "utf8");
  assert.match(src, /Scan barcode/);
  assert.match(src, /capture="environment"/);
  assert.match(src, /@media \(max-width:640px\)/);
  const bs = fs.readFileSync(path.join(__dirname, "..", "components", "BarcodeScanner.js"), "utf8");
  assert.match(bs, /BarcodeDetector/);
  assert.match(bs, /@zxing\/library/);
  assert.match(bs, /facingMode: \{ ideal: "environment" \}/);
  assert.match(bs, /track\.stop|getTracks\(\)\.forEach/); // the camera is switched off when done
});
