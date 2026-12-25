// pages/api/demand-factory/index.js
// Demand factory API. Every action creates DRAFTS only. Nothing lists or
// posts without Joshua's Approve (action: "approve"). Owner session only.
const { requireSession } = require("../../../lib/requireSession");
const store = require("../../../lib/demandFactory/store");
const signals = require("../../../lib/demandFactory/signals");
const { rankIdeas } = require("../../../lib/demandFactory/ranker");
const { NICHES } = require("../../../lib/demandFactory/niches");
const printables = require("../../../lib/demandFactory/printables");
const pod = require("../../../lib/demandFactory/pod");
const listings = require("../../../lib/demandFactory/listings");
const pins = require("../../../lib/demandFactory/pinterest");
const promo = require("../../../lib/demandFactory/promo");
const learn = require("../../../lib/demandFactory/learn");
const bundles = require("../../../lib/demandFactory/bundles");
const { moneySummary } = require("../../../lib/demandFactory/moneyPage");

export const config = { api: { bodyParser: { sizeLimit: "2mb" } }, maxDuration: 60 };

async function runScan({ tenantId, fetchImpl } = {}) {
  const results = await Promise.allSettled([
    signals.googleTrendsSignal({ fetchImpl }),
    signals.amazonSignal({ category: "toys-and-games", fetchImpl, pauseMs: 0 }),
    signals.amazonSignal({ category: "arts-crafts", fetchImpl, pauseMs: 0 }),
    signals.pinterestSignal({ fetchImpl }),
    signals.etsySignal({ query: "printable planner", fetchImpl }),
    signals.redditSignal({ query: "printable planner", fetchImpl }),
    signals.ownSoldSignal({ tenantId }),
  ]);
  const sigs = results.map((r) => (r.status === "fulfilled" ? r.value : { source: "unknown", ok: false, reason: String(r.reason && r.reason.message || r.reason) }));
  const ideas = rankIdeas(sigs, { niches: NICHES });
  const saved = [];
  for (const idea of ideas.slice(0, 20)) {
    saved.push(await store.insert("ideas", { tenantId, ...idea }));
  }
  return { signals: sigs.map((s) => ({ source: s.source, ok: s.ok, reason: s.reason || null, count: (s.evidence || []).length, sourceUrl: s.sourceUrl || null })), ideas: saved };
}

export default async function handler(req, res) {
  const session = await requireSession(req, res);
  if (!session) return undefined;
  const tenantId = session.tenantId;
  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  if (req.method === "GET") {
    const view = String(req.query.view || "money");
    if (view === "money") return res.status(200).json({ ok: true, money: await moneySummary({ tenantId }) });
    if (view === "ideas") return res.status(200).json({ ok: true, ideas: await store.list("ideas", { tenantId }) });
    if (view === "products") return res.status(200).json({ ok: true, products: await store.list("products", { tenantId }) });
    if (view === "listings") return res.status(200).json({ ok: true, listings: await store.list("listings", { tenantId }) });
    if (view === "pins") return res.status(200).json({ ok: true, pins: await store.list("pins", { tenantId }) });
    if (view === "promos") return res.status(200).json({ ok: true, promos: await store.list("promos", { tenantId }) });
    if (view === "bundles") {
      const products = await store.list("products", { tenantId });
      return res.status(200).json({ ok: true, bundles: bundles.buildBundles(products), seasonal: bundles.seasonalQueue() });
    }
    if (view === "channels") {
      return res.status(200).json({
        ok: true,
        channels: listings.CHANNELS.map((c) => ({ ...c, status: listings.channelStatus(c.id) })),
        pinterest: pins.pinterestStatus(process.env, await pins.pinterestConnection(tenantId)),
        printful: pod.printfulStatus(),
      });
    }
    return res.status(400).json({ ok: false, error: "Unknown view" });
  }

  if (req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const body = req.body || {};
  const action = String(body.action || "");
  try {
    if (action === "scan") {
      const out = await runScan({ tenantId });
      return res.status(200).json({ ok: true, ...out, note: "Ideas saved as drafts. Nothing lists without Approve." });
    }
    if (action === "make-printables") {
      const count = Math.max(1, Math.min(20, Number(body.count) || 10));
      const ideas = await store.list("ideas", { tenantId });
      const batch = printables.buildBatch({ ideas, count });
      const saved = [];
      for (const p of batch) saved.push(await store.insert("products", { tenantId, ...p, kind: "printable" }));
      return res.status(201).json({ ok: true, products: saved, note: "Printables saved as drafts with real PDF + mockup. Nothing lists without Approve." });
    }
    if (action === "make-pod") {
      const idea = body.ideaId ? await store.get("ideas", body.ideaId) : null;
      const draft = pod.buildPodDraft({ idea, designId: body.designId });
      const saved = await store.insert("products", { tenantId, ...draft, kind: "pod" });
      return res.status(201).json({ ok: true, product: saved, printful: pod.printfulStatus(), note: "POD draft only. Nothing publishes." });
    }
    if (action === "make-listings") {
      const product = await store.get("products", body.productId);
      if (!product) return res.status(404).json({ ok: false, error: "Product not found" });
      const drafts = listings.buildAllChannelDrafts({ product: { ...product, priceEvidence: product.priceEvidence || null, price: product.price || null } });
      const saved = [];
      for (const d of drafts) saved.push(await store.insert("listings", { tenantId, ...d }));
      return res.status(201).json({ ok: true, listings: saved, note: "Listing drafts only. Nothing lists without Approve." });
    }
    if (action === "make-pins") {
      const product = await store.get("products", body.productId);
      if (!product) return res.status(404).json({ ok: false, error: "Product not found" });
      const connection = await pins.pinterestConnection(tenantId);
      const drafts = pins.buildPinDrafts({ product, connection });
      const saved = [];
      for (const d of drafts) saved.push(await store.insert("pins", { tenantId, ...d, productId: product.id }));
      return res.status(201).json({ ok: true, pins: saved, pinterest: pins.pinterestStatus(process.env, connection), note: "Pin drafts only, spread over weeks. Nothing posts without Approve." });
    }
    if (action === "make-promo") {
      const product = await store.get("products", body.productId);
      if (!product) return res.status(404).json({ ok: false, error: "Product not found" });
      const draft = promo.buildPromoDraft({ product });
      const saved = await store.insert("promos", { tenantId, ...draft });
      return res.status(201).json({ ok: true, promo: saved, note: "Promo video draft only. Nothing posts." });
    }
    if (action === "approve") {
      const kind = String(body.kind || "");
      const allowed = ["ideas", "products", "listings", "pins", "promos"];
      if (!allowed.includes(kind)) return res.status(400).json({ ok: false, error: "kind must be one of ideas, products, listings, pins, promos" });
      const updated = await store.approve(kind, body.id);
      if (!updated) return res.status(404).json({ ok: false, error: "Not found" });
      return res.status(200).json({ ok: true, item: updated, note: "Approved. Nothing posts automatically — Joshua still lists/posts from the channel." });
    }
    if (action === "record-sale") {
      const rec = learn.recordSale(body);
      if (!rec.ok) return res.status(400).json(rec);
      const saved = await store.insert("sales", { tenantId, ...rec.sale });
      return res.status(201).json({ ok: true, sale: saved, learn: learn.summarizeSales(await store.list("sales", { tenantId })) });
    }
    return res.status(400).json({ ok: false, error: "Unknown action" });
  } catch (err) {
    console.error("[demand-factory]", err.message);
    return res.status(500).json({ ok: false, error: "That could not be done right now" });
  }
}
