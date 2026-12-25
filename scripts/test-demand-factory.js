"use strict";
// scripts/test-demand-factory.js — demand factory tests (real modules, HTTP faked)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-demand-factory-"));
process.env.DATA_DIR = tmpDir;

const { NICHES, isBlocked } = require("../lib/demandFactory/niches");
const { parseEtsySearch, parsePinterestTrends } = require("../lib/demandFactory/signals");
const { rankIdeas, confidenceFor, whyLine } = require("../lib/demandFactory/ranker");
const printables = require("../lib/demandFactory/printables");
const pod = require("../lib/demandFactory/pod");
const listings = require("../lib/demandFactory/listings");
const pins = require("../lib/demandFactory/pinterest");
const promo = require("../lib/demandFactory/promo");
const learn = require("../lib/demandFactory/learn");
const bundles = require("../lib/demandFactory/bundles");
const store = require("../lib/demandFactory/store");
const { moneySummary } = require("../lib/demandFactory/moneyPage");
const { FEES, feeFor } = require("../lib/demandFactory/fees");

const reply = (body, status = 200) => ({ ok: status < 400, status, text: async () => body, json: async () => JSON.parse(body) });

test("niches are generic and block trademarked terms", () => {
  assert.ok(NICHES.length >= 8);
  assert.ok(isBlocked("Pokemon binder pages"));
  assert.ok(isBlocked("Hot Wheels storage"));
  assert.ok(!isBlocked("card collector binder pages"));
  assert.ok(!isBlocked("die-cast garage organizer"));
  for (const n of NICHES) assert.ok(!isBlocked(n.label), n.label);
});

test("Etsy parser reads listing id, title and price from a public page", () => {
  const html = `<div data-listing-id="123456789"><h3><a aria-label="Printable binder checklist for collectors">x</a></h3><span>$9.99</span></div>`;
  const items = parseEtsySearch(html);
  assert.equal(items.length, 1);
  assert.equal(items[0].listingId, "123456789");
  assert.equal(items[0].price, 9.99);
  assert.deepEqual(parseEtsySearch("<html>nothing</html>"), []);
});

test("Pinterest parser reads trend terms and skips blocked terms", () => {
  const html = `<a href="/trends/home-organizers/">home organizers</a><a href="/trends/x/">Pokemon cards</a>`;
  const items = parsePinterestTrends(html);
  assert.equal(items.length, 1);
  assert.equal(items[0].term, "home organizers");
});

test("confidence: High 3+, Medium 2, Low 1, zero dropped", () => {
  assert.equal(confidenceFor(3), "High");
  assert.equal(confidenceFor(2), "Medium");
  assert.equal(confidenceFor(1), "Low");
  assert.equal(confidenceFor(0), null);
});

test("ranker only keeps ideas with evidence and adds a why line with links", () => {
  const signals = [
    { source: "amazon-bestsellers", ok: true, sourceUrl: "https://www.amazon.com/x", fetchedAt: "2026-12-23T00:00:00Z", evidence: [{ kind: "bestseller", rank: 1, title: "Binder page checklist printable", price: 12.99, reviews: 100, url: "https://www.amazon.com/dp/1" }] },
    { source: "google-trends", ok: true, sourceUrl: "https://trends.google.com/x", fetchedAt: "2026-12-23T00:00:00Z", evidence: [{ kind: "trend", term: "Binder page checklist printable", traffic: "200K+" }] },
    { source: "pinterest-trends", ok: false, reason: "blocked", evidence: [] },
  ];
  const ideas = rankIdeas(signals, { niches: NICHES });
  assert.equal(ideas.length, 1);
  assert.equal(ideas[0].confidence, "Medium");
  assert.ok(ideas[0].why.includes("amazon-bestsellers"));
  assert.ok(ideas[0].sourceLinks.length >= 1);
  assert.ok(whyLine(ideas[0]).includes("Confidence: Medium"));
  assert.equal(rankIdeas([{ source: "x", ok: false, evidence: [] }]).length, 0);
});

test("printables build a real PDF and a mockup from real output", () => {
  const p = printables.buildPrintable({ idea: { id: "idea-1", title: "Binder page checklist printable", nicheId: "card-collector", nicheLabel: "Card collector" }, templateId: "binder-checklist" });
  assert.ok(p.title.includes("Binder Page Checklist"));
  assert.ok(p.pdfBase64.startsWith("JVBERi0")); // %PDF-1.4
  assert.ok(p.pdfBytes > 500);
  assert.ok(p.mockupSvg.includes("<svg"));
  assert.ok(p.mockupSvg.includes("Binder Page Checklist"));
  assert.ok(p.tags.length >= 3);
  assert.ok(!isBlocked(p.title));
  const batch = printables.buildBatch({ ideas: [{ id: "i1", title: "x", nicheId: "home", nicheLabel: "Home" }], count: 10 });
  assert.equal(batch.length, 6); // 1 idea x 6 templates; more ideas -> up to 10
});

test("POD drafts are typography-only, draft-only, and honestly not connected", () => {
  const d = pod.buildPodDraft({ idea: { id: "i1", title: "x", nicheId: "card-collector", nicheLabel: "Card collector" } });
  assert.equal(d.status, "draft");
  assert.equal(d.publishes, false);
  assert.ok(d.designSvg.includes("BINDER"));
  assert.ok(!isBlocked(d.title));
  const st = pod.printfulStatus({});
  assert.equal(st.connected, false);
  assert.equal(st.status, "not_connected");
  assert.ok(st.signinHubUrl === "/signin");
});

test("listing drafts default to free channels; Etsy is optional; price from evidence", () => {
  const product = { id: "p1", title: "Binder Page Checklist — Card collector", description: "Printable.", tags: ["binder"], priceEvidence: { median: 9.5, count: 4 } };
  const all = listings.buildAllChannelDrafts({ product, env: {} });
  assert.equal(all.length, 4);
  const jardins = all.find((d) => d.channel === "jardins-outpost");
  assert.equal(jardins.channelDefault, true);
  assert.equal(jardins.price, 9.99);
  assert.ok(jardins.priceBasis.includes("Median"));
  const etsy = all.find((d) => d.channel === "etsy");
  assert.equal(etsy.channelDefault, false);
  assert.ok(etsy.channelLabel.includes("costs money"));
  const payhip = all.find((d) => d.channel === "payhip");
  assert.equal(payhip.channelStatus.status, "not_connected");
  assert.equal(payhip.channelStatus.signinHubUrl, "/signin");
  assert.equal(jardins.lists, false);
});

test("fees are never invented: every entry starts needs_verification", () => {
  for (const f of FEES) {
    assert.equal(f.status, "needs_verification");
    assert.equal(f.fee, null);
    assert.ok(f.pricingUrl.startsWith("https://"));
  }
  assert.ok(feeFor("payhip"));
});

test("pin drafts: 3-5 pins, spread over weeks, tracked UTM, draft-only", () => {
  const drafts = pins.buildPinDrafts({ product: { id: "p1", title: "Binder Page Checklist — Card collector", nicheId: "card-collector", nicheLabel: "Card collector", price: 9.99 }, env: {} });
  assert.ok(drafts.length >= 3 && drafts.length <= 5);
  assert.equal(drafts[0].scheduledWeek, 1);
  assert.equal(drafts[drafts.length - 1].scheduledWeek, drafts.length);
  for (const d of drafts) {
    assert.equal(d.status, "draft");
    assert.equal(d.posts, false);
    assert.ok(d.link.includes("utm_source=pinterest"));
    assert.ok(d.link.includes("utm_medium=social"));
    assert.ok(d.mockupSvg.includes("<svg"));
    assert.ok(d.boardSuggestion.length > 0);
  }
  const st = pins.pinterestStatus({});
  assert.equal(st.connected, false);
  assert.equal(st.signinHubUrl, "/connected-accounts?connect=pinterest");
});

test("promo draft is 15-30s vertical with tracked link and captions", () => {
  const d = promo.buildPromoDraft({ product: { id: "p1", title: "Binder Page Checklist — Card collector", description: "Printable.", price: 9.99 } });
  assert.ok(d.seconds >= 15 && d.seconds <= 30, `seconds=${d.seconds}`);
  assert.equal(d.ratio, "9:16");
  assert.ok(d.trackedLink.includes("utm_source=promo-video"));
  assert.ok(d.caption.length > 0);
  assert.equal(d.status, "draft");
  assert.equal(d.posts, false);
});

test("learn loop needs 5 sales before saying anything", () => {
  const few = learn.summarizeSales([{ ideaId: "i1", amount: 10 }, { ideaId: "i1", amount: 10 }]);
  assert.equal(few.enough, false);
  assert.deepEqual(few.winners, []);
  assert.ok(few.note.includes("Not enough data"));
  const many = learn.summarizeSales(Array.from({ length: 5 }, () => ({ ideaId: "i1", amount: 10 })));
  assert.equal(many.enough, true);
  assert.equal(many.winners.length, 1);
  assert.equal(many.winners[0].sales, 5);
  assert.deepEqual(learn.recordSale({ ideaId: "i1", amount: -1 }), { ok: false, error: "amount must be a number, 0 or more" });
});

test("bundles group by niche and seasonal queue looks 6-8 weeks ahead", () => {
  const bs = bundles.buildBundles([
    { id: "a", title: "A", nicheId: "home", nicheLabel: "Home", price: 10 },
    { id: "b", title: "B", nicheId: "home", nicheLabel: "Home", price: 10 },
    { id: "c", title: "C", nicheId: "pets", nicheLabel: "Pets", price: 5 },
  ]);
  assert.equal(bs.length, 1);
  assert.equal(bs[0].bundlePrice, 16);
  assert.equal(bs[0].discountPercent, 20);
  const q = bundles.seasonalQueue(new Date("2026-12-23T00:00:00Z"));
  assert.ok(q.length === 4);
  assert.ok(q.every((s) => s.leadWeeks >= 6 && s.leadWeeks <= 8));
});

test("store keeps everything draft until Approve; money summary counts", async () => {
  const idea = await store.insert("ideas", { tenantId: "t1", title: "Test idea", confidence: "Low", status: "waiting_approve" });
  assert.equal(idea.status, "draft");
  const approved = await store.approve("ideas", idea.id);
  assert.equal(approved.status, "approved");
  await store.insert("sales", { tenantId: "t1", ideaId: idea.id, amount: 9.99 });
  const money = await moneySummary({ tenantId: "t1" });
  assert.equal(money.sales, 1);
  assert.equal(money.moneyIn, 9.99);
  assert.ok(money.updatedAt);
});

test("no trademarked names in any demand factory source file", () => {
  const dir = path.join(__dirname, "..", "lib", "demandFactory");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
  const banned = ["pokemon", "hot wheels", "mattel", "marvel", "disney", "nintendo", "lego", "barbie"];
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), "utf8").toLowerCase();
    // niches.js legitimately lists banned terms as a blocklist.
    const body = f === "niches.js" ? text.replace(/blocked = \[[\s\S]*?\]/, "") : text;
    for (const b of banned) assert.ok(!body.includes(b), `${f} contains ${b}`);
  }
});
