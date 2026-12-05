// pages/api/research/draft.js
// POST { item, dryRun? } -> "Make listing": saves the finder result as an unlisted DRAFT in the stock list (owner session only).
// Quantity 0, unapproved, no photo, nothing posted to any selling site. Josh sources it, adds photos and approves on the Stock page.
const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { insertStockItem } = require("../../../lib/supabaseInventory");
const { makeDraftRow } = require("../../../lib/research/draft");
const { stockStage, missingForApproval } = require("../../../lib/stockList");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  loadEnvConfig(process.cwd());
  const item = req.body && req.body.item;
  if (!item || typeof item !== "object" || typeof item.title !== "string" || !item.title.trim()) return res.status(400).json({ ok: false, error: "Send the finder result to draft" });
  const made = makeDraftRow(item, { tenantId: session.tenantId });
  if (!made.ok) return res.status(400).json({ ok: false, error: made.error });
  const summary = { title: made.row.title, price: made.row.price, quantity: made.row.quantity, stage: stockStage(made.row), missing: missingForApproval(made.row) };
  if (req.body.dryRun === true) return res.status(200).json({ ok: true, dryRun: true, wouldCreate: summary, note: "Checked only. Nothing was saved." });
  try {
    const saved = await insertStockItem(made.row);
    const row = saved || made.row;
    return res.status(201).json({ ok: true, item: { sku: row.sku, title: row.title, price: row.price, status: row.status }, note: "Saved to your stock list as an unlisted draft. Nothing was posted. Source it, add photos, then approve it on the Stock page." });
  } catch (err) {
    console.error("[research/draft]", err.message);
    return res.status(502).json({ ok: false, error: "That could not be saved right now" });
  }
}
