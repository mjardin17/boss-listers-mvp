const test = require("node:test");
const assert = require("node:assert");
const { ebayProfit, amazonProfit, calculateProfit, maxBuyPrice } = require("../lib/listofa/profitCalculator");
const { summarizeComps } = require("../lib/listofa/compsSummary");
const { draftListing, checkListing, buildListingPrompt, ebayTitle } = require("../lib/listofa/listingWriter");

const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.011, `${msg || ""} ${a} vs ${b}`);

test("eBay profit matches Listofa's calculator: 13.25% + $0.30, 2% promoted, postage, cost", () => {
  const r = ebayProfit({ listPrice: 50, cogs: 20, actualPostage: 6.5 });
  close(r.finalValueFee, 50 * 0.1325 + 0.3);
  close(r.promotedAdFee, 1);
  close(r.totalFees, 50 * 0.1325 + 0.3 + 1);
  close(r.netProfit, 50 - (50 * 0.1325 + 0.3 + 1) - 6.5 - 20);
  const exact = 50 - (50 * 0.1325 + 0.3 + 1) - 6.5 - 20;
  close(r.marginPercent, (exact / 50) * 100);
  close(r.roiPercent, (exact / 26.5) * 100);
  assert.strictEqual(r.profitable, true);
});

test("eBay profit: buyer-paid shipping counts in the fee base; 0 promoted rate and loss detection", () => {
  const r = ebayProfit({ listPrice: 40, shippingCharged: 5, promotedRate: 0, actualPostage: 5, cogs: 0 });
  close(r.grossBuyerPaid, 45);
  close(r.finalValueFee, 45 * 0.1325 + 0.3);
  assert.strictEqual(r.promotedAdFee, 0);
  assert.strictEqual(ebayProfit({ listPrice: 10, cogs: 30 }).profitable, false);
});

test("profit tolerates bad input without NaN", () => {
  for (const bad of [undefined, {}, { listPrice: "abc" }, { listPrice: -5, cogs: "x" }, { listPrice: "$25.50", cogs: "$5" }]) {
    const r = calculateProfit(bad);
    for (const v of Object.values(r)) if (typeof v === "number") assert.ok(Number.isFinite(v));
  }
  close(calculateProfit({ listPrice: "$25.50", cogs: "$5" }).grossBuyerPaid, 25.5);
});

test("Amazon FBA profit uses referral fee and FBA fee", () => {
  const r = amazonProfit({ listPrice: 30, cogs: 8, referralRate: 15, fbaFee: 3.5, inboundShipping: 0.5 });
  close(r.referralFee, 4.5);
  close(r.totalFees, 8);
  close(r.netProfit, 30 - 8 - 0.5 - 8);
  assert.strictEqual(calculateProfit({ marketplace: "Amazon", listPrice: 30 }).marketplace, "amazon");
});

test("max buy price leaves the target profit", () => {
  const max = maxBuyPrice({ listPrice: 50, actualPostage: 6.5 }, 5);
  close(ebayProfit({ listPrice: 50, actualPostage: 6.5, cogs: max }).netProfit, 5);
  assert.strictEqual(maxBuyPrice({ listPrice: 3, actualPostage: 6.5 }, 5), 0);
});

test("comps: median, low, high and price tiers from supplied sold prices; honest provenance", () => {
  const c = summarizeComps([10, "$12", { price: 14 }, 16, 18, 20, 22, 24, 26, 28], { activeCount: 10 });
  assert.strictEqual(c.ok, true);
  assert.strictEqual(c.count, 10);
  assert.strictEqual(c.lowSoldComp, 10);
  assert.strictEqual(c.highSoldComp, 28);
  assert.strictEqual(c.medianSoldComp, 19);
  assert.ok(c.fastSalePrice < c.recommendedPrice && c.recommendedPrice < c.highProfitPrice);
  assert.strictEqual(c.sellThroughPercent, 50);
  assert.strictEqual(c.confidence, "good");
  assert.strictEqual(c.provenance, "seller_supplied_sold_prices");
});

test("comps: ignores junk, says thin with few, and refuses to invent when empty", () => {
  assert.strictEqual(summarizeComps([0, -1, "n/a", null]).ok, false);
  assert.strictEqual(summarizeComps(undefined).count, 0);
  const t = summarizeComps([20, 25]);
  assert.strictEqual(t.confidence, "thin");
  assert.strictEqual(t.sellThroughPercent, null);
});

const FACTS = { title: "Wireless Over-Ear Headphones", brand: "Sony", model: "WH-1000XM4", color: "Black", condition: "used",
  features: ["Noise cancelling", "30 hour battery", "Bluetooth 5.0", "Foldable design", "Quick charge"], flaws: ["light wear on the headband"],
  keywords: ["anc", "audio"], included: "Headphones, case, USB-C cable" };

test("listing writer: eBay title is under 80 characters, has brand and model, no repeats", () => {
  const l = draftListing(FACTS);
  assert.ok(l.ebay.title.length <= 80 && l.ebay.title.startsWith("Sony WH-1000XM4"), l.ebay.title);
  assert.ok(/Used/.test(l.ebay.title));
  assert.strictEqual(ebayTitle({ title: "x ".repeat(100), brand: "B" }).length <= 80, true);
  assert.strictEqual((ebayTitle({ brand: "Sony", title: "Sony Headphones" }).match(/Sony/g) || []).length, 1);
});

test("listing writer: HTML has Listofa's five sections, shows flaws, escapes markup, invents nothing", () => {
  const l = draftListing({ ...FACTS, title: "Radio <script>alert(1)</script>" });
  for (const h of ["Item Overview", "Key Features &amp; Specs", "Condition &amp; Cosmetic Details", "Included Items", "Shipping &amp; Handling"]) assert.ok(l.ebay.descriptionHtml.includes(h), h);
  assert.ok(l.ebay.descriptionHtml.includes("light wear on the headband"));
  assert.ok(!l.ebay.descriptionHtml.includes("<script>"));
  const bare = draftListing({ title: "Mystery box" });
  assert.deepStrictEqual(bare.amazon.bulletPoints, []);           // no facts -> no made-up bullets
  assert.strictEqual(bare.amazon.needsMoreBullets, true);
  assert.strictEqual(bare.ebay.condition, "Good (Pre-owned)");
});

test("listing writer: Amazon block has 5 bullets and backend terms under 250 bytes; checker enforces the limits", () => {
  const l = draftListing({ ...FACTS, keywords: Array.from({ length: 200 }, (_, i) => `keyword${i}`) });
  assert.strictEqual(l.amazon.bulletPoints.length, 5);
  assert.ok(Buffer.byteLength(l.amazon.backendSearchTerms) <= 250);
  assert.strictEqual(checkListing(l).ok, true);
  const bad = checkListing({ ebay: { title: "WOW look at this " + "x".repeat(80), descriptionHtml: "short" }, amazon: { title: "t", bulletPoints: ["a"], backendSearchTerms: "é".repeat(200) } });
  assert.strictEqual(bad.ok, false);
  const failed = bad.checks.filter((c) => c.status === "FAIL").map((c) => c.id);
  for (const id of ["ebay_title_length", "ebay_title_spam", "ebay_description", "amazon_bullets", "amazon_search_terms"]) assert.ok(failed.includes(id), id);
});

test("listing prompt carries Listofa's rules and forbids invented data", () => {
  const p = buildListingPrompt({ notes: "scuffed corner", itemTitle: "Sony headphones" });
  assert.ok(p.includes("under 80 characters") && p.includes("exactly 5") && p.includes("250 bytes") && p.includes("never invent"));
  assert.ok(p.includes("scuffed corner"));
});

test("the API route is owner-safe: needs a session, only POST, and never posts anything", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../pages/api/listofa/tools.js"), "utf8");
  assert.ok(src.includes("requireSession") && src.includes('req.method !== "POST"'));
  assert.ok(!/fetch\(|supabase|ebay.*publish|process\.env/i.test(src.replace(/\/\/.*$/gm, "")));
});
