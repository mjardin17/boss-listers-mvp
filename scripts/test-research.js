const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { parseBestsellers } = require("../lib/research/amazonBestsellers");
const { parseSearch, parseSold } = require("../lib/research/aliexpress");
const { parseTrendsRss, parseTrafficNumber } = require("../lib/research/googleTrends");
const { genericQuery, sharesWords, looksLikeAccessory } = require("../lib/research/keywords");
const score = require("../lib/research/score");
const { ebayProfit } = require("../lib/listofa/profitCalculator");
const { runResearch } = require("../lib/research/pipeline");
const { ebayActivePrices } = require("../lib/research/ebayActive");
const { buildDraftInput, makeDraftRow } = require("../lib/research/draft");
const { toText } = require("../lib/research/report");
const { fetchPage } = require("../lib/research/http");
const { stockStage } = require("../lib/stockList");
const { excludeReason } = require("../lib/research/filters");

const fx = (n) => fs.readFileSync(path.join(__dirname, "fixtures", "research", n), "utf8");
const AMZ = fx("amazon-bestsellers-sample.html");
const ALI = fx("aliexpress-sample.html");
const TRENDS = fx("trends-sample.xml");
const reply = (body, status = 200) => ({ ok: status < 400, status, text: async () => body, json: async () => JSON.parse(body) });

test("Amazon Best Sellers parser reads rank, title, price, rating, reviews and ASIN from a real page", () => {
  const items = parseBestsellers(AMZ);
  assert.strictEqual(items.length, 5);
  assert.deepStrictEqual(items.map((i) => i.rank), [1, 2, 3, 4, 5]);
  assert.match(items[0].asin, /^[A-Z0-9]{10}$/);
  assert.ok(items[0].title.length > 10 && items[0].price > 0 && items[0].reviews > 0 && items[0].rating > 0);
  assert.ok(items[0].url.endsWith(`/dp/${items[0].asin}`));
  assert.deepStrictEqual(parseBestsellers("<html>nothing</html>"), []);
});

test("AliExpress parser reads price, orders and free shipping from the embedded result list", () => {
  const items = parseSearch(ALI);
  assert.strictEqual(items.length, 6);
  assert.ok(items.every((i) => i.price > 0 && i.url.includes("/item/")));
  assert.strictEqual(items[2].sold, 100000);
  assert.strictEqual(items[0].freeShipping, true);
  assert.deepStrictEqual(parseSearch("<html></html>"), []);
  assert.strictEqual(parseSold("1K+ sold"), 1000);
  assert.strictEqual(parseSold("10,000+ sold"), 10000);
  assert.strictEqual(parseSold("65 sold"), 65);
  assert.strictEqual(parseSold("no sales"), null);
});

test("Google Trends parser reads term and traffic", () => {
  const items = parseTrendsRss(TRENDS);
  assert.strictEqual(items.length, 3);
  assert.ok(items[0].term && items[0].traffic && items[0].trafficNumber > 0);
  assert.strictEqual(parseTrafficNumber("200K+"), 200000);
  assert.strictEqual(parseTrafficNumber("2M+"), 2000000);
});

test("generic query drops a leading brand but keeps product words; matching needs most of the words", () => {
  assert.strictEqual(genericQuery("Horizon Group USA Slimygloop Gelli Gels, Kpop Demon Hunters").query, "slimygloop gelli gels");
  assert.strictEqual(genericQuery("LED Strip Lights 50ft Smart RGB, Music Sync").query.startsWith("led strip lights"), true);
  assert.strictEqual(sharesWords("squishy toys", "Creative Soap Shape Squishy Toy Sensory"), true);
  assert.strictEqual(sharesWords("friends words book", "COZY GIRL & FRIENDS Coloring Book"), false);
  assert.strictEqual(sharesWords("single", "single"), false, "a one-word query is never trusted");
  assert.strictEqual(looksLikeAccessory("For Nex Playground Game System Silicone Cover", "Nex Playground - Active Play System"), true);
  assert.strictEqual(looksLikeAccessory("Silicone Case for kids", "Silicone Case for kids"), false);
});

test("profit uses Listofa's eBay fee rules and labels an assumed sell price", () => {
  const ev = score.evaluate({ amazonPrice: 20, sourcing: { cost: 3, low: 3, top: [{ freeShipping: true }], best: { freeShipping: true } } });
  const sell = 20 * 0.9;
  assert.strictEqual(ev.sellPrice, sell);
  assert.strictEqual(ev.sellPriceAssumed, true);
  assert.match(ev.sellPriceBasis, /ASSUMPTION: 90%/);
  const expected = ebayProfit({ listPrice: sell, cogs: 3, actualPostage: 6.5, promotedRate: 2 });
  assert.strictEqual(ev.profit.netProfit, expected.netProfit);
  assert.ok(Math.abs(expected.netProfit - (sell - (sell * 0.1325 + 0.3) - sell * 0.02 - 6.5 - 3)) < 0.011);
  const real = score.evaluate({ amazonPrice: 20, ebay: { ok: true, median: 25, count: 12 }, sourcing: null });
  assert.strictEqual(real.sellPrice, 25);
  assert.strictEqual(real.sellPriceAssumed, false);
  assert.ok(real.maxBuy > 0 && real.maxBuy < 25);
});

test("sourcing needs enough orders and stars; no sourcing is never invented", () => {
  const hits = [{ price: 2, sold: 10, rating: 5 }, { price: 3, sold: 500, rating: 4.1 }, { price: 4, sold: 900, rating: 4.8 }, { price: 6, sold: 700, rating: 4.7 }];
  const pick = score.pickSourcing(hits, score.DEFAULTS);
  assert.strictEqual(pick.top.length, 2);
  assert.strictEqual(pick.cost, 5);
  assert.strictEqual(score.pickSourcing([{ price: 1, sold: 3, rating: 5 }], score.DEFAULTS), null);
  const none = score.evaluate({ amazonPrice: 30, sourcing: null });
  assert.strictEqual(none.profit, null);
  assert.strictEqual(none.cost, null);
});

test("demand score rises with a better rank and with real evidence", () => {
  const a = score.demandScore({ rank: 1, reviews: 50000 });
  const b = score.demandScore({ rank: 60, reviews: 200 });
  assert.ok(a.score > b.score);
  assert.ok(a.evidence.some((e) => /rank #1/.test(e)));
  assert.ok(score.demandScore({ rank: 5, reviews: 100, trendHit: { term: "x", traffic: "1K+" } }).score > score.demandScore({ rank: 5, reviews: 100 }).score);
});

function mockFetch(routes) {
  const calls = [];
  const f = async (url) => {
    calls.push(String(url));
    for (const [re, fn] of routes) if (re.test(url)) return fn(url);
    return reply("not found", 404);
  };
  f.calls = calls;
  return f;
}

test("pipeline ranks real-shaped data end to end and reports a blocked source instead of faking it", async () => {
  const f = mockFetch([
    [/trends\.google/, () => reply(TRENDS)],
    [/amazon\.com\/Best-Sellers-Toys/, () => reply(AMZ + " ".repeat(25000))],
    [/amazon\.com\/Best-Sellers-Tools/, () => reply("<html>To discuss automated access to Amazon data please contact api-services-support@amazon.com</html>")],
    [/aliexpress\.com/, () => reply(ALI + " ".repeat(25000))],
  ]);
  const run = await runResearch({ categories: ["toys-and-games", "tools"], perCategory: 5, sourcePerCategory: 5, fetchImpl: f, pauseMs: 0, ebayToken: "", opts: { skipRecalls: true } });
  assert.strictEqual(run.results.length, 5);
  const tools = run.sources.find((s) => /Tools/.test(s.source));
  assert.strictEqual(tools.ok, false);
  assert.match(tools.detail, /blocked/);
  assert.strictEqual(run.sources.find((s) => /eBay/.test(s.source)).ok, false);
  assert.ok(run.results.every((r, i) => r.position === i + 1 && (i === 0 || run.results[i - 1].tier < r.tier || (run.results[i - 1].tier === r.tier && run.results[i - 1].opportunity >= r.opportunity))));
  for (const r of run.results) {
    assert.ok(r.amazon.url.includes("/dp/") && r.demand.evidence.length);
    if (r.money.profit) assert.ok(r.sourcing.top[0].url.includes("aliexpress.com/item/"));
    else assert.strictEqual(r.money.cost, null);
  }
  assert.ok(f.calls.some((u) => /aliexpress/.test(u)));
});

test("a brand-name item gets no look-alike sourcing, only a max buy price", async () => {
  const brand = AMZ.replace(/Horizon Group USA Slimygloop Gelli Gels/g, "Disney Store Official Slimygloop Gelli Gels");
  const f = mockFetch([[/trends\.google/, () => reply(TRENDS)], [/amazon\.com/, () => reply(brand + " ".repeat(25000))], [/aliexpress\.com/, () => reply(ALI + " ".repeat(25000))]]);
  const run = await runResearch({ categories: ["toys-and-games"], perCategory: 5, sourcePerCategory: 5, fetchImpl: f, pauseMs: 0, ebayToken: "", opts: { skipRecalls: true } });
  const d = run.results.find((r) => /Disney/.test(r.title));
  assert.ok(d.brandRisk);
  assert.strictEqual(d.lane, "buy-genuine");
  assert.strictEqual(d.money.profit, null);
  assert.ok(d.money.maxBuy >= 0);
  assert.match(d.sourcing.note, /Brand-name/);
});

test("a source price far below the Amazon price is flagged and pushed down the ranking", async () => {
  const cheap = ALI.replace(/"minPrice":[0-9.]+/g, '"minPrice":0.5');
  const f = mockFetch([[/trends\.google/, () => reply(TRENDS)], [/amazon\.com/, () => reply(AMZ + " ".repeat(25000))], [/aliexpress\.com/, () => reply(cheap.replace(/displayTitle":"[^"]*"/g, 'displayTitle":"Slimygloop Gelli Gels Squishy Toy"') + " ".repeat(25000))]]);
  const run = await runResearch({ categories: ["toys-and-games"], perCategory: 5, sourcePerCategory: 5, fetchImpl: f, pauseMs: 0, ebayToken: "", opts: { skipRecalls: true } });
  const flagged = run.results.filter((r) => r.matchWarning);
  assert.ok(flagged.length > 0);
  assert.ok(flagged.every((r) => /under 12%/.test(r.matchWarning) && r.money.profit === null && r.lane !== "source-cheap" && r.rejectedSource && r.rejectedSource.url));
});

test("eBay active prices: skipped without a token; median from the official API shape with one", async () => {
  const none = await ebayActivePrices("x", { token: "" });
  assert.strictEqual(none.skipped, true);
  const body = JSON.stringify({ total: 40, itemSummaries: [5, 7, 9, 11].map((p, i) => ({ itemId: `v1|${i}`, title: `t${i}`, price: { value: String(p), currency: "USD" }, itemWebUrl: `https://www.ebay.com/itm/${i}` })) });
  let seen;
  const r = await ebayActivePrices("x y", { token: "TEST", fetchImpl: async (url, init) => { seen = { url, init }; return reply(body); } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.median, 8);
  assert.match(seen.url, /item_summary\/search\?q=x%20y/);
  assert.strictEqual(seen.init.headers.Authorization, "Bearer TEST");
  const few = await ebayActivePrices("x", { token: "T", fetchImpl: async () => reply(JSON.stringify({ itemSummaries: [] })) });
  assert.strictEqual(few.ok, false);
  const err = await ebayActivePrices("x", { token: "T", fetchImpl: async () => reply("no", 500) });
  assert.match(err.reason, /HTTP 500/);
});

test("Make listing builds an unlisted, unapproved, quantity-0 draft with no photo", async () => {
  const f = mockFetch([[/trends\.google/, () => reply(TRENDS)], [/amazon\.com/, () => reply(AMZ + " ".repeat(25000))], [/aliexpress\.com/, () => reply(ALI + " ".repeat(25000))]]);
  const run = await runResearch({ categories: ["toys-and-games"], perCategory: 5, sourcePerCategory: 5, fetchImpl: f, pauseMs: 0, ebayToken: "", opts: { skipRecalls: true } });
  const r = run.results[0];
  const input = buildDraftInput(r);
  assert.ok(input.title.length > 0 && input.title.length <= 80);
  assert.strictEqual(input.quantity, 0);
  assert.match(input.description, /RESEARCH DRAFT/);
  assert.ok(input.description.includes(r.amazon.url));
  const made = makeDraftRow(r, { tenantId: "t1", now: 1 });
  assert.strictEqual(made.ok, true);
  assert.strictEqual(made.row.status, "draft");
  assert.strictEqual(made.row.published, false);
  assert.strictEqual(made.row.approved_at, null);
  assert.strictEqual(made.row.image_url, null);
  assert.strictEqual(stockStage(made.row), "intake");
  assert.strictEqual(makeDraftRow({ title: "" }, { tenantId: "t1" }).ok, false);
});

test("report is plain words and carries the evidence links", async () => {
  const f = mockFetch([[/trends\.google/, () => reply(TRENDS)], [/amazon\.com/, () => reply(AMZ + " ".repeat(25000))], [/aliexpress\.com/, () => reply(ALI + " ".repeat(25000))]]);
  const run = await runResearch({ categories: ["toys-and-games"], perCategory: 3, sourcePerCategory: 3, fetchImpl: f, pauseMs: 0, ebayToken: "", opts: { skipRecalls: true } });
  const text = toText(run, { limit: 3 });
  assert.match(text, /Why it sells/);
  assert.match(text, /amazon\.com\/dp\//);
  assert.match(text, /Honest limits/);
});

test("fetchPage treats a short bot-check page as blocked and a timeout as a failure", async () => {
  const blocked = await fetchPage("https://x.test", { fetchImpl: async () => reply("<html>captcha</html>") });
  assert.strictEqual(blocked.ok, false);
  assert.match(blocked.reason, /blocked/);
  const boom = await fetchPage("https://x.test", { fetchImpl: async () => { const e = new Error("t"); e.name = "TimeoutError"; throw e; } });
  assert.match(boom.reason, /timed out/);
  const http = await fetchPage("https://x.test", { fetchImpl: async () => reply("x", 503) });
  assert.strictEqual(http.status, 503);
});

function walkFiles(dir, acc = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walkFiles(p, acc);
    else acc.push(p);
  }
  return acc;
}

test("no key or secret is read or written by the finder (only the optional EBAY_APP_TOKEN name is referenced)", () => {
  const dir = path.join(__dirname, "..", "lib", "research");
  for (const file of walkFiles(dir)) {
    const src = fs.readFileSync(file, "utf8");
    const envs = [...src.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]);
    for (const e of envs) assert.ok(["EBAY_APP_TOKEN", "EBAY_MARKETPLACE_ID"].includes(e), `${path.relative(dir, file)} reads ${e}`);
    assert.ok(!/sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer [A-Za-z0-9._-]{30,}/.test(src), `${path.relative(dir, file)} looks like it holds a secret`);
  }
});

test("items Josh cannot resell are skipped with a reason, and everything else is kept", () => {
  assert.match(excludeReason("blink plus plan with monthly auto-renewal"), /digital/);
  assert.match(excludeReason("Amazon Echo Show 11 (newest model)"), /Amazon's own/);
  assert.match(excludeReason("Dr. Elsey's Clumping Clay Cat Litter 40 lb. Bag"), /heavy|bulky/);
  assert.match(excludeReason("Nature Made Vitamin D3 supplements 100 count"), /health/);
  assert.match(excludeReason("Kettle Bell Weight 25 lb"), /heavy/);
  assert.strictEqual(excludeReason("BN-LINK Outdoor 24-Hour Mechanical Timer Outlet"), null);
  assert.strictEqual(excludeReason("Squishy Making Kit for Kids"), null);
});

test("pipeline skips non-resellable rows and stops asking AliExpress after two bot checks in a row", async () => {
  const bad = AMZ.replace(/Horizon Group USA Slimygloop Gelli Gels/g, "blink plus plan with monthly auto-renewal").replace(/Disney|LEGO/g, "Plainco");
  let aliCalls = 0;
  const f = mockFetch([
    [/trends\.google/, () => reply(TRENDS)],
    [/amazon\.com/, () => reply(bad + " ".repeat(25000))],
    [/aliexpress\.com/, () => { aliCalls++; return reply("<html>captcha</html>"); }],
  ]);
  const run = await runResearch({ categories: ["toys-and-games"], perCategory: 5, sourcePerCategory: 5, fetchImpl: f, pauseMs: 0, ebayToken: "", opts: { skipRecalls: true } });
  assert.strictEqual(run.skipped.length, 1);
  assert.match(run.skipped[0].reason, /digital/);
  assert.ok(!run.results.some((r) => /blink plus plan/.test(r.title)));
  assert.ok(aliCalls <= 4, `asked AliExpress ${aliCalls} times (2 lookups x up to 2 tries)`);
  assert.ok(run.results.some((r) => /blocked this run/.test(r.sourcing.note || "")));
  assert.ok(run.results.every((r) => r.money.profit === null), "no profit is shown when no source answered");
});

test("price outliers among the top sellers are dropped, and a brand's Amazon rank is not counted for a plain version", async () => {
  const hits = [{ price: 4, sold: 5000, rating: 4.8 }, { price: 19, sold: 4000, rating: 4.9 }, { price: 5, sold: 3000, rating: 4.7 }, { price: 6, sold: 2000, rating: 4.6 }];
  const pick = score.pickSourcing(hits, score.DEFAULTS);
  assert.ok(pick.top.every((t) => t.price !== 19), "the $19 listing is an outlier");
  assert.strictEqual(pick.cost, 5);
  const f = mockFetch([[/trends\.google/, () => reply(TRENDS)], [/amazon\.com/, () => reply(AMZ + " ".repeat(25000))], [/aliexpress\.com/, () => reply(ALI.replace(/displayTitle":"[^"]*"/g, 'displayTitle":"Slimygloop Gelli Gels Squishy Toy Sensory"') + " ".repeat(25000))]]);
  const run = await runResearch({ categories: ["toys-and-games"], perCategory: 5, sourcePerCategory: 5, fetchImpl: f, pauseMs: 0, ebayToken: "", opts: { skipRecalls: true } });
  const sourced = run.results.filter((r) => r.lane === "source-cheap" && r.brandNote);
  for (const r of sourced) assert.ok(r.demand.evidence.some((e) => /not counted for a plain version/.test(e)) && !r.demand.evidence.some((e) => /^Amazon rank #\d+$/.test(e)));
});
