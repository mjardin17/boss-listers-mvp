// pages/api/research/sas.js
// Amazon sourcing check (SellerAmp-style). Owner session only. Reads free public Amazon pages, politely: one request at a time,
// a pause between pages, no login, no cookies. Nothing is posted, bought or listed.
//   GET  -> default settings, the limits, and the PC fallback text.
//   POST { mode: "lookup", query, pick?, cost?, settings?, ebayMonthlyUnits?, overrides? }   name, Amazon link, ASIN or barcode
//   POST { mode: "photo", image (data URL or base64), cost?, settings?, ... }                 barcode in the photo, else the vision model
//   POST { mode: "page", html, offersHtml?, cost?, ... }                                      a page saved from the browser (no Amazon request)
//   POST { mode: "recompute", snapshot, cost?, settings?, overrides?, ebayMonthlyUnits? }     new numbers from a saved lookup (no network)
// When Amazon blocks this server the answer says so (blocked: true) and gives the PC fallback; nothing is invented.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { PC_FALLBACK } = require("../../../lib/research/sas/lookup");
const { handleSas } = require("../../../lib/research/sas/api");
const { DEFAULTS } = require("../../../lib/research/sas/settings");

export const config = { api: { bodyParser: { sizeLimit: "12mb" } } };

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (req.method === "GET") {
    return res.status(200).json({
      ok: true, defaults: DEFAULTS, fallback: PC_FALLBACK,
      limits: "Amazon can block a cloud server's address. If it does, run node scripts/sas-lookup.js on your PC and load the file here. Monthly sales, your share and eBay figures are estimates.",
    });
  }
  if (req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  try {
    const { status, json } = await handleSas(req.body);
    return res.status(status).json(json);
  } catch (err) {
    console.error("[research/sas]", err.message);
    return res.status(502).json({ ok: false, error: "The Amazon check could not finish" });
  }
}
