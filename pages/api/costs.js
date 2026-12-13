// pages/api/costs.js
// Fill in what each item cost (products.cost) so profit, repricing and margin
// floors can work. Owner/signed-in session only, tenant-scoped.
//   GET  → { count, items: [{sku,title,price,cost,suggested:{cost,source}}] }
//   POST { action: "set", sku, cost }           → set one product's cost
//   POST { action: "bulk", skus: [...], cost }  → set one cost for many items
// Nothing is listed, posted or bought. Cost is saved to the existing products.cost column.
const { requireSession } = require("../../lib/requireSession");
const { listStock, updateStockItem } = require("../../lib/supabaseInventory");
const { readBuyList } = require("../../lib/costSuggestions");
const { missingCostProducts, suggestCostFor, parseCost } = require("../../lib/costs");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const bad = (res, error, status = 400) => res.status(status).json({ ok: false, error });

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return bad(res, "Method not allowed", 405);
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return bad(res, "Supabase is not configured on this server.", 503);
  }

  try {
    if (req.method === "GET") {
      const products = await listStock(session.tenantId);
      const missing = missingCostProducts(products);
      const buyList = await readBuyList(session.userId).catch(() => []);
      const items = missing.map((p) => ({
        sku: p.sku,
        title: p.title,
        price: p.price,
        cost: p.cost,
        suggested: suggestCostFor(p, buyList),
      }));
      return res.status(200).json({ ok: true, count: items.length, items });
    }

    const body = req.body || {};
    const { action, sku, cost, skus } = body;

    if (action === "set") {
      if (!sku || typeof sku !== "string") return bad(res, "Missing sku.", 400);
      const parsed = parseCost(cost);
      if (!parsed.ok) return bad(res, parsed.error, 400);
      const item = await updateStockItem(session.tenantId, sku, { cost: parsed.cost });
      if (!item) return bad(res, `Unknown SKU: ${sku}`, 404);
      return res.status(200).json({ ok: true, item });
    }

    if (action === "bulk") {
      if (!Array.isArray(skus) || !skus.length) return bad(res, "Missing skus.", 400);
      const parsed = parseCost(cost);
      if (!parsed.ok) return bad(res, parsed.error, 400);
      let updated = 0;
      const errors = [];
      for (const s of skus) {
        try {
          const item = await updateStockItem(session.tenantId, s, { cost: parsed.cost });
          if (item) updated += 1;
          else errors.push({ sku: s, error: "Unknown SKU" });
        } catch (err) {
          errors.push({ sku: s, error: err.message || "Could not save" });
        }
      }
      return res.status(200).json({ ok: true, updated, errors });
    }

    return bad(res, 'Use action "set" or "bulk".');
  } catch (err) {
    console.error("[api/costs]", err.message);
    return bad(res, "Costs could not be saved right now.", err.statusCode && err.statusCode < 500 ? err.statusCode : 500);
  }
}
