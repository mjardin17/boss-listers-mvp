// GET  /api/where-to-post/registry — destinations, history, terms report, product types
// POST /api/where-to-post/registry — record Joshua's taps (nothing posts by itself):
//   { action: "add",    name, url, platform?, product_types?, rules_note?, allows_selling?, audience_note? }
//   { action: "join",   id }                 — "I joined"
//   { action: "posted", id, productType? }   — "I posted it"
//   { action: "result", id, result: { product_type, views, saves, messages, sale, note } }
//   { action: "remove", id }
// Auth: session required. Registry data lives in gitignored DATA_DIR.

const { requireSession } = require("../../../lib/requireSession");
const {
  getState,
  addDestination,
  markJoined,
  markPosted,
  recordResult,
  removeDestination,
} = require("../../../lib/whereToPost/registry");
const { termsReport } = require("../../../lib/whereToPost/termsStatus");
const { PRODUCT_TYPES, loadSeed } = require("../../../lib/whereToPost/seed");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    if (req.method === "GET") {
      const state = await getState();
      const seed = loadSeed();
      return res.status(200).json({
        ok: true,
        destinations: Object.values(state.destinations),
        history: state.history,
        productTypes: PRODUCT_TYPES,
        terms: termsReport(process.env),
        seedSource: seed.source,
        safeWeeklyPlan: seed.safeWeeklyPlan,
        postingWindows: seed.postingWindows,
        tiktokHashtags: seed.tiktokHashtags,
      });
    }

    const body = req.body || {};
    const action = String(body.action || "").trim();

    if (action === "add") {
      const out = await addDestination(body);
      if (!out.ok) return res.status(400).json({ ok: false, error: out.error });
      return res.status(201).json({ ok: true, destination: out.destination });
    }
    if (action === "join") {
      const out = await markJoined(String(body.id || ""));
      if (!out.ok) return res.status(400).json({ ok: false, error: out.error });
      return res.status(200).json({ ok: true, destination: out.destination });
    }
    if (action === "posted") {
      const out = await markPosted(String(body.id || ""), {
        productType: String(body.productType || ""),
        captionVar: Number.isFinite(body.captionVar) ? body.captionVar : null,
      });
      if (!out.ok) return res.status(400).json({ ok: false, error: out.error });
      return res.status(200).json({ ok: true, destination: out.destination });
    }
    if (action === "result") {
      if (!body.id || typeof body.result !== "object" || !body.result) {
        return res.status(400).json({ ok: false, error: "id and result are required." });
      }
      const out = await recordResult(String(body.id), body.result);
      if (!out.ok) return res.status(400).json({ ok: false, error: out.error });
      return res.status(200).json({ ok: true, result: out.result, destination: out.destination });
    }
    if (action === "remove") {
      const out = await removeDestination(String(body.id || ""));
      if (!out.ok) return res.status(400).json({ ok: false, error: out.error });
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ ok: false, error: `Unknown action: ${action || "(none)"}` });
  } catch (err) {
    console.error("[where-to-post/registry]", err);
    return res.status(500).json({ ok: false, error: "Where-to-post registry failed" });
  }
}
