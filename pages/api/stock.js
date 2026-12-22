// pages/api/stock.js
// The in-house stock list: everything Josh physically has, listed or not. Owner session only.
//   GET  → { items: [...with stage and what is missing], summary, stages }
//   POST → { action: "add" | "update" | "approve" | "unapprove" | "archive" | "restore" | "photo", ... }
//          "photo" adds one more photo (up to 9); with replace: true it swaps the main photo.
// Nothing here lists, posts or changes any selling site. The count of an item that is live on
// a selling site is kept by the automatic sync and cannot be typed in here.

const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../lib/requireSession");
const { listStock } = require("../../lib/supabaseInventory");
const { act } = require("../../lib/stockActions");
const { STAGES, stockStage, missingForApproval, summarize, canBringBack, isDigital, profitPerUnit } = require("../../lib/stockList");
const { digitalSkus: DIGITAL_SKUS = [] } = require("../../config/inventory-sync.json");

export const config = { api: { bodyParser: { sizeLimit: "12mb" } } };

const present = (p) => ({ ...p, stage: stockStage(p), missing: missingForApproval(p), digital: isDigital(p, DIGITAL_SKUS), canBringBack: canBringBack(p), profit: profitPerUnit(p) });
const bad = (res, error, status = 400) => res.status(status).json({ ok: false, error });

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return bad(res, "Method not allowed", 405);
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  loadEnvConfig(process.cwd());

  try {
    if (req.method === "GET") {
      const products = await listStock(session.tenantId);
      return res.status(200).json({ ok: true, stages: STAGES, summary: summarize(products, { digitalSkus: DIGITAL_SKUS }), items: products.map(present) });
    }
    const out = await act(session, req.body || {});
    if (out.error) return bad(res, out.error, out.status);
    return res.status(200).json({ ok: true, item: present(out.item) });
  } catch (err) {
    console.error("[api/stock]", err.message);
    return bad(res, req.method === "GET" ? "Your stock list could not be loaded right now" : "That could not be saved right now", err.statusCode && err.statusCode < 500 ? err.statusCode : 500);
  }
}
