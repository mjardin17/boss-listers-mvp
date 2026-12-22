// pages/api/costs/import.js
// Import item costs from a SKU,cost CSV and update matching products.
//   POST { csv: "sku,cost\nSKU-1,12.50\n..." }
// Returns which SKUs matched and were updated, and which did not match.
// Nothing is listed, posted or bought.
const { requireSession } = require("../../../lib/requireSession");
const { listStock, updateStockItem } = require("../../../lib/supabaseInventory");
const { parseCostCsv, matchCostCsv, parseCost } = require("../../../lib/costs");

const bad = (res, error, status = 400) => res.status(status).json({ ok: false, error });

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return bad(res, "Method not allowed", 405);
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return bad(res, "Supabase is not configured on this server.", 503);
  }

  try {
    const { csv } = req.body || {};
    if (typeof csv !== "string") return bad(res, "Send { csv: \"sku,cost\\n...\" }.", 400);

    const parsed = parseCostCsv(csv);
    if (!parsed.ok) return bad(res, parsed.error, 400);

    const products = await listStock(session.tenantId);
    const { matched, unmatched } = matchCostCsv(parsed.rows, products);

    const updated = [];
    const errors = [];
    for (const row of matched) {
      try {
        const item = await updateStockItem(session.tenantId, row.sku, { cost: row.cost });
        if (item) updated.push({ sku: row.sku, title: item.title, previousCost: row.previousCost, cost: row.cost });
        else errors.push({ sku: row.sku, cost: row.cost, error: "Could not save" });
      } catch (err) {
        errors.push({ sku: row.sku, cost: row.cost, error: err.message || "Could not save" });
      }
    }

    return res.status(200).json({
      ok: true,
      updated: updated.length,
      matched: updated,
      unmatched: unmatched.map((u) => ({ sku: u.sku, cost: u.cost, line: u.line, reason: u.reason })),
      totalRows: parsed.rows.length,
    });
  } catch (err) {
    console.error("[api/costs/import]", err.message);
    return bad(res, "The import could not be completed.", err.statusCode && err.statusCode < 500 ? err.statusCode : 500);
  }
}
