// pages/api/stock/find-photo.js
// Stock Photo Finder (owner session only, like /api/stock).
//   POST { sku }                                        → search free sources (read-only; saves nothing)
//   POST { sku, action: "use", candidate: {...} }       → make the chosen photo photo 1
// Search never adds or replaces a photo automatically. Applying re-checks
// everything server-side (blocked item, New-only condition, not listed)
// and stores the photo's source + licence with it. Josh's own photos stay
// after photo 1 and are never removed.

const { requireOwnerSession } = require("../../../lib/requireSession");
const { getStockItem } = require("../../../lib/supabaseInventory");
const { SKU_RULE } = require("../../../lib/stockActions");
const { searchStockPhotos, applyStockPhoto } = require("../../../lib/stockPhotoFinder");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;

  const sku = String(req.body?.sku || "").trim();
  if (!SKU_RULE.test(sku)) return res.status(400).json({ ok: false, error: "Choose an item first." });

  try {
    if (req.body?.action === "use") {
      const out = await applyStockPhoto({ tenantId: session.tenantId, sku, candidate: req.body?.candidate });
      if (!out.ok) return res.status(out.status || 400).json({ ok: false, error: out.error });
      return res.status(200).json({ ok: true, item: out.item, provenanceStored: out.provenanceStored, note: out.note || null });
    }
    const item = await getStockItem(session.tenantId, sku);
    if (!item) return res.status(404).json({ ok: false, error: "Item not found" });
    const out = await searchStockPhotos(item);
    return res.status(200).json({ ok: true, sku, ...out, ok: out.ok !== false });
  } catch (err) {
    console.error("[api/stock/find-photo]", err?.message || "error");
    return res.status(500).json({ ok: false, error: "Stock photo search could not finish right now. Try again in a minute." });
  }
}
