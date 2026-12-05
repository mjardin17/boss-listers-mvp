// pages/api/research/run.js
// POST { categories?, kind?, perCategory?, sourcePerCategory?, ebayFactor? } -> a fresh product finder run (owner session only).
// GET -> the last run this server made (kept in memory 6 hours). Reads free public pages only. Nothing is posted, bought or listed.
// Amazon and AliExpress can block a cloud server's address; the answer then says which source failed, and the same finder runs
// from the PC with `node scripts/research-products.js`, whose research-output/latest.json can be loaded on the page.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { runResearch } = require("../../../lib/research/pipeline");
const { CATEGORIES } = require("../../../lib/research/amazonBestsellers");

const KEEP_MS = 6 * 60 * 60 * 1000;
let last = null;
let running = false;
const clampInt = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (req.method === "GET") {
    const fresh = last && Date.now() - last.at < KEEP_MS;
    return res.status(200).json({ ok: true, categories: Object.entries(CATEGORIES).map(([id, c]) => ({ id, label: c.label })), run: fresh ? last.run : null });
  }
  if (req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  if (running) return res.status(409).json({ ok: false, error: "A run is already going. Wait for it to finish." });
  const b = req.body && typeof req.body === "object" ? req.body : {};
  const categories = (Array.isArray(b.categories) ? b.categories : ["toys-and-games"]).filter((c) => CATEGORIES[c]).slice(0, 2);
  if (!categories.length) return res.status(400).json({ ok: false, error: "Pick a category" });
  const opts = {};
  if (b.ebayFactor !== undefined) { const f = Number(b.ebayFactor); if (f > 0.3 && f <= 1.5) opts.ebayFactor = f; }
  if (b.postage !== undefined) { const p = Number(b.postage); if (p >= 0 && p < 100) opts.postage = p; }
  running = true;
  try {
    const run = await runResearch({
      categories, kind: b.kind === "new" ? "new" : "bestsellers",
      perCategory: clampInt(b.perCategory, 5, 20, 12), sourcePerCategory: clampInt(b.sourcePerCategory, 0, 6, 5), pauseMs: 2500, maxLookups: 8, opts,
    });
    last = { at: Date.now(), run };
    return res.status(200).json({ ok: true, run });
  } catch (err) {
    console.error("[research/run]", err.message);
    return res.status(502).json({ ok: false, error: "The finder could not finish that run" });
  } finally { running = false; }
}
