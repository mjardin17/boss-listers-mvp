// POST /api/empire/item-edit: Shelfline may rename a stock item or add a photo, nothing else.
// Needs X-Edit-Key (EDIT_FEED_KEY), a key separate from the read feed's. Uses the same rules as the
// app's own stock screen: a live or sold item's photo is managed on its selling site, and a new photo
// sends the item back for review. Nothing is listed or posted from here.
//   { action: "title", sku, title }
//   { action: "photo", sku, photo: "data:image/jpeg;base64,...", replace?: true }
const { loadEnvLocal } = require("../../../lib/storefrontsAll");
const { checkEditKey, editRequest, stockItem } = require("../../../lib/readOnlyFeed");
const { act } = require("../../../lib/stockActions");
const { stockStage } = require("../../../lib/stockList");

export const config = { api: { bodyParser: { sizeLimit: "12mb" } } };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  loadEnvLocal();
  const check = checkEditKey(req.headers || {});
  if (!check.ok) return res.status(check.status).json({ ok: false, error: check.error });
  const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
  if (!tenantId) return res.status(503).json({ ok: false, error: "Owner tenant is not set in Boss Listers" });
  const parsed = editRequest(req.body);
  if (!parsed.ok) return res.status(400).json({ ok: false, error: parsed.error });
  try {
    const out = await act({ tenantId }, parsed.request);
    if (out.error) return res.status(out.status || 400).json({ ok: false, error: out.error });
    return res.status(200).json({ ok: true, item: stockItem(out.item, stockStage(out.item)) });
  } catch (err) {
    console.error("[empire/item-edit]", err.message);
    return res.status(500).json({ ok: false, error: "That could not be saved right now" });
  }
}
