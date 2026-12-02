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


// ---- the rest of Listofa: Vero, Boxem, arbitrage, Temu, Alibaba, pins, AI step --------------------------------------
const { checkVero, buildVeroPrompt, mergeVero } = require("../lib/listofa/vero");
const boxem = require("../lib/listofa/boxem");
const arb = require("../lib/listofa/arbitrage");
const src = require("../lib/listofa/sourcing");
const pin = require("../lib/listofa/pinGraphic");
const { writeListingWithAi, safeHtml } = require("../lib/listofa/listingAi");
const { parseJsonLoose, runAiJson } = require("../lib/listofa/aiStep");

test("vero: known brand needs care, compatible-with wording is allowed, knock-off words are prohibited, unknown is never 'safe'", () => {
  assert.strictEqual(checkVero({ title: "Apple iPhone 13 case" }).riskLevel, "High VeRO Risk");
  assert.strictEqual(checkVero({ title: "Case compatible with Apple iPhone 13" }).riskLevel, "Moderate Risk");
  assert.strictEqual(checkVero({ title: "Rolex style replica watch" }).riskLevel, "Prohibited");
  assert.strictEqual(checkVero({ brandOrTerm: "Acme Widgets", title: "Acme mug" }).riskLevel, "Unknown brand");
  assert.strictEqual(checkVero({}).riskLevel, "Safe");
  const v = checkVero({ title: "Velcro strips 10 pack" });
  assert.ok(v.safeAlternatives.some((a) => a.includes("hook and loop")));
});

test("vero: an AI answer can raise the risk but never lower the built-in screen, and is length-limited", () => {
  const screen = checkVero({ title: "Apple iPhone 13 case" });
  assert.strictEqual(mergeVero(screen, { riskLevel: "Safe", reason: "x".repeat(5000) }).riskLevel, "High VeRO Risk");
  assert.strictEqual(mergeVero(checkVero({ brandOrTerm: "Acme", title: "Acme mug" }), { riskLevel: "High VeRO Risk" }).riskLevel, "High VeRO Risk");
  assert.strictEqual(mergeVero(screen, null), screen);
  assert.ok(buildVeroPrompt({ brandOrTerm: "Acme" }).includes("never call an unknown brand safe"));
});

test("boxem: brand lookups, plan with distributors, honest note, nothing is contacted", () => {
  assert.ok(boxem.listBrands().length >= 20 && boxem.categories().includes("Toys & Games"));
  const hasbro = boxem.ungatePlan("hasbro");
  assert.strictEqual(hasbro.known, true);
  assert.ok(hasbro.tips.length && /unverified/.test(hasbro.provenance) && /not verified by Amazon/.test(hasbro.note));
  const unknown = boxem.ungatePlan("Zzyzx Brand");
  assert.strictEqual(unknown.known, false);
  assert.ok(unknown.steps.some((s) => /Nothing is submitted/.test(s)));
  assert.ok(boxem.listBrands({ autoOnly: true }).every((b) => b.autoUngateEligible));
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lib/listofa/boxem.js"), "utf8");
  assert.ok(!/fetch\(|https?\.request|axios/.test(src));
});

test("fba economics: net payout = buy box - FBA fee - referral fee, and says when the FBA fee is a guess", () => {
  const r = boxem.fbaEconomics({ buyBoxPrice: 40, fbaFee: 5, referralRate: 15, cogs: 12, inboundShipping: 1 });
  close(r.referralFee, 6); close(r.netPayout, 29); close(r.netProfit, 16); assert.strictEqual(r.fbaFeeEstimated, false);
  const g = boxem.fbaEconomics({ buyBoxPrice: 50 });
  assert.strictEqual(g.fbaFeeEstimated, true); close(g.fbaFee, 3.5 + 2);
});

test("arbitrage: free path computes profit, score and verdict from supplied numbers", () => {
  const r = arb.evaluateArbitrage({ productName: "Gadget", sourcePrice: 6, sourceShipping: 1, soldPrices: [30, 32, 28, 31, 29], activeCount: 5 });
  assert.strictEqual(r.ok, true);
  close(r.sourceCost, 7); close(r.resalePrice, 30);
  close(r.profit.netProfit, 30 - (30 * 0.1325 + 0.3) - 30 * 0.02 - 6.5 - 7);
  assert.strictEqual(r.verdict, "WORTH A TEST BUY");
  assert.ok(r.arbitrageScore >= 60 && r.arbitrageScore <= 100);
  assert.strictEqual(arb.evaluateArbitrage({ sourcePrice: 28, soldPrices: [30, 30, 30] }).verdict, "SKIP");
  assert.strictEqual(arb.evaluateArbitrage({ sourcePrice: 5, soldPrices: [] }).ok, false);
  assert.strictEqual(arb.evaluateArbitrage({ sourcePrice: 5, soldPrices: [30, 30, 30], veroRisk: "High" }).verdict, "CHECK BRAND FIRST");
});

test("arbitrage: an AI idea's own maths is ignored and recomputed; junk is dropped; links are not kept", () => {
  const o = arb.normalizeOpportunity({ productName: "Mini printer", sourcePrice: 10, sourceShipping: 0, ebayResalePrice: 40, shippingToBuyer: 5, netProfit: 9999, roiPercentage: 9999,
    suggestedEbayTitle: "T".repeat(200), imageUrl: "https://evil.example/x.png", veroRisk: "bogus", salesVelocity: "High" });
  close(o.netProfit, 40 - (40 * 0.1325 + 0.3) - 5 - 10);
  assert.ok(o.suggestedEbayTitle.length <= 80 && !("imageUrl" in o) && o.veroRisk === "Medium" && o.provenance === "estimated_inferred_ai");
  const list = arb.normalizeOpportunities({ opportunities: [{ productName: "", ebayResalePrice: 5 }, { productName: "A", sourcePrice: 1, ebayResalePrice: 30 }, { productName: "B", sourcePrice: 25, ebayResalePrice: 30 }] });
  assert.deepStrictEqual(list.map((x) => x.productName), ["A", "B"]);
  assert.ok(arb.buildArbitragePrompt({ niche: "toys" }).includes("IDEAS TO CHECK"));
});

test("temu: waterfall, sell-through, break-even and verdict from sold data; asking prices are not accepted", () => {
  const r = src.evaluateTemu({ temuPrice: 6, soldPrices: [22, 25, 24, 26, 23, 27], unitsSold90: 60, activeCount: 80 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.ebaySoldMetrics.sellThroughRatePct, 75);
  const w = r.financialWaterfall;
  close(w.netClearedProfit, 24.5 - (24.5 * 0.1325 + 0.3) - 24.5 * 0.02 - 5 - 6);
  close(src.evaluateTemu({ temuPrice: 6, medianSold: w.breakEvenMinimumPrice, unitsSold90: 60, activeCount: 80 }).financialWaterfall.netClearedProfit, 0);
  assert.strictEqual(r.fulfillmentAudit.verdict, "STRONG BUY / WINNER");
  assert.ok(/orange/.test(r.fulfillmentAudit.temuPackagingAlert));
  assert.strictEqual(src.evaluateTemu({ temuPrice: 20, soldPrices: [22, 22, 22], unitsSold90: 30, activeCount: 10 }).fulfillmentAudit.verdict, "DO NOT ARBITRAGE");
  assert.strictEqual(src.evaluateTemu({ temuPrice: 6, soldPrices: [30, 30, 30], unitsSold90: 3, activeCount: 100 }).fulfillmentAudit.verdict, "DO NOT ARBITRAGE");   // sell-through 3%
  assert.strictEqual(src.evaluateTemu({ temuPrice: 6 }).ok, false);
});

test("alibaba: tier price by batch size, freight quote or labelled assumption, duty, batch totals", () => {
  const tiers = { sampleUnitPrice: 9, microBatchUnitPrice: 7, wholesaleUnitPrice: 5, bulkUnitPrice: 4 };
  assert.strictEqual(src.alibabaUnitPrice(tiers, 5), 9);
  assert.strictEqual(src.alibabaUnitPrice(tiers, 20), 7);
  assert.strictEqual(src.alibabaUnitPrice(tiers, 60), 5);
  assert.strictEqual(src.alibabaUnitPrice(tiers, 500), 4);
  const r = src.evaluateAlibaba({ pricingTiers: tiers, orderQuantity: 60, unitWeightKg: 0.5, dutyPct: 10, soldPrices: [30, 28, 32, 29], unitsSold90: 50, activeCount: 40 });
  assert.strictEqual(r.ok, true);
  close(r.freightPerUnit, 3.5); assert.strictEqual(r.freightIsAssumption, true);
  close(r.totalLandedCogsPerUnit, 5 + 3.5 + 0.5);
  assert.ok(Math.abs(r.financialWaterfall.batchTotalNetProfit - r.financialWaterfall.netClearedProfit * 60) < 0.6);   // unit profit is rounded to cents
  const q = src.evaluateAlibaba({ factoryUnitPrice: 5, freightPerUnit: 2, soldPrices: [30, 28, 32], unitsSold90: 30, activeCount: 30 });
  assert.strictEqual(q.freightIsAssumption, false); close(q.freightPerUnit, 2);
  assert.strictEqual(src.evaluateAlibaba({ soldPrices: [30, 30, 30] }).ok, false);
  assert.ok(src.evaluateAlibaba({ factoryUnitPrice: 40, soldPrices: [30, 30, 30], unitsSold90: 30, activeCount: 30 }).fulfillmentAudit.verdict === "DO NOT SOURCING");
});

test("temu and alibaba AI extras keep only safe text and numbers", () => {
  const e = src.pickAiExtras({ temuPrice: "7.5", suggestedEbayListing: { seoTitle: "T".repeat(200), descriptionSummary: "<script>x</script>" }, veroRiskLevel: "weird", netClearedProfit: 5000 }, "temu");
  assert.ok(e.suggestedEbayListing.seoTitle.length <= 80 && e.veroRisk === undefined && !("netClearedProfit" in e) && e.temuPrice === 7.5);
  assert.ok(src.buildTemuPrompt({ query: "x" }).includes("never invent sold data") && src.buildAlibabaPrompt({ query: "x" }).includes("Do not invent supplier names"));
});

test("pin copy and pin graphic: free copy, AI copy cleaned, SVG is 2:3, escapes text, ignores web images", () => {
  const facts = { productTitle: "Sony <b>Headphones</b>", brand: "Sony", price: 60, comparePrice: 120, condition: "Very Good", category: "Audio", keyFeatures: ["Tested", "Case included"] };
  const c = pin.fallbackPinCopy(facts);
  assert.strictEqual(c.headlineHooks.length, 4); assert.strictEqual(c.highlightPills.length, 3); assert.ok(c.pinTitle.length <= 100 && c.suggestedBadge === "STEAL DEAL");
  const n = pin.normalizePinCopy({ headlineHooks: ["A", "B"], pinTitle: "t".repeat(300), highlightPills: ["only one"], hashtags: ["#Deal Alert!", "x", "y"] }, facts);
  assert.ok(n.pinTitle.length <= 100 && n.highlightPills.length === 3 && n.hashtags[0] === "dealalert" && n.provenance === "estimated_inferred_ai");
  const svg = pin.renderPinSvg(c, { price: 60, comparePrice: 120, imageDataUrl: "https://evil.example/a.png" });
  assert.ok(svg.startsWith("<svg") && svg.includes('viewBox="0 0 1000 1500"') && !svg.includes("evil.example") && !svg.includes("<b>"));
  assert.ok(pin.renderPinSvg(c, { imageDataUrl: "data:image/png;base64,AAAA" }).includes("<image href=\"data:image/png"));
  assert.ok(pin.buildPinCopyPrompt(facts).includes("no invented discounts"));
});

test("AI step: JSON parsing is forgiving and the listing writer uses Listofa's prompt through an injected model", async () => {
  assert.deepStrictEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepStrictEqual(parseJsonLoose('Sure! {"a":2} done'), { a: 2 });
  assert.throws(() => parseJsonLoose("no json here"));
  let seen = "";
  const model = async (prompt) => { seen = prompt; return JSON.stringify({ title: "Sony WH-1000XM4 Wireless Headphones Black Used", brand: "Sony", model: "WH-1000XM4", condition: "Good (Pre-owned)",
    descriptionHtml: "<h3>Item Overview</h3><p onclick=\"x()\">Great headphones for travel and daily use.</p><script>bad()</script><a href=\"http://x\">link</a>",
    amazonListing: { title: "Sony WH-1000XM4", bulletPoints: ["a", "b", "c", "d", "e", "f"], backendSearchTerms: "é".repeat(300) } }); };
  const r = await writeListingWithAi({ facts: { title: "Headphones", brand: "Sony", features: ["a", "b", "c", "d", "e"] }, notes: "light wear" }, { callModel: model });
  assert.ok(seen.includes("under 80 characters") && seen.includes("light wear"));
  assert.strictEqual(r.source, "ai"); assert.strictEqual(r.aiUsed, true);
  assert.ok(!/script|onclick|<a /i.test(r.listing.ebay.descriptionHtml));
  assert.strictEqual(r.listing.amazon.bulletPoints.length, 5);
  assert.ok(Buffer.byteLength(r.listing.amazon.backendSearchTerms) <= 250 && r.check.ok);
  assert.ok(safeHtml("<p style='x'>hi</p><iframe src=x></iframe>") === "<p>hi</p>");
});

test("AI step: a failing or off AI falls back to the free draft and says so; a bad AI answer is rejected", async () => {
  const off = await writeListingWithAi({ facts: { title: "Radio", brand: "X", condition: "used" } }, { callModel: async () => { throw Object.assign(new Error("off"), { code: "ai_off" }); } });
  assert.strictEqual(off.source, "drafted_from_facts"); assert.strictEqual(off.aiUsed, false); assert.ok(/not configured/.test(off.aiError));
  const boom = await writeListingWithAi({ facts: { title: "Radio" } }, { callModel: async () => { throw new Error("HTTP 500 sk-secret"); } });
  assert.ok(!/sk-secret/.test(JSON.stringify(boom)) && boom.source === "drafted_from_facts");
  const junk = await writeListingWithAi({ facts: { title: "Radio", brand: "X" } }, { callModel: async () => "not json at all" });
  assert.strictEqual(junk.source, "drafted_from_facts");
  const spammy = await writeListingWithAi({ facts: { title: "Radio", brand: "X" } }, { callModel: async () => JSON.stringify({ title: "WOW look at this radio!!!", descriptionHtml: "<p>short</p>" }) });
  assert.strictEqual(spammy.source, "drafted_from_facts"); assert.ok(spammy.aiRejected.includes("ebay_title_spam"));
  assert.deepStrictEqual(await runAiJson("p", { callModel: async () => '{"ok":true}' }), { ok: true });
});

test("the route calls every tool name it advertises and sends nothing anywhere itself", () => {
  const route = require("node:fs").readFileSync(require("node:path").join(__dirname, "../pages/api/listofa/tools.js"), "utf8");
  for (const t of ["profit", "max-buy", "comps", "listing", "listing-ai", "vero", "vero-ai", "boxem", "fba", "temu", "alibaba", "arbitrage", "arbitrage-ai", "pin-copy", "pin-copy-ai", "pin-svg"]) assert.ok(route.includes(`case "${t}"`), t);
  assert.ok(!/fetch\(|supabase|publish|process\.env/i.test(route.replace(/\/\/.*$/gm, "")));
});
