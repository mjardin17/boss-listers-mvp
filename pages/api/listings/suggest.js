// GET /api/listings/suggest?sku=…
// Works out on its own whether this item should go up SOLO or with its set/wave mates as
// ONE group listing — same-set cards, same-wave toys, same product line — using only the
// real data on the rows (card_details.set, title, category, stock). Session required;
// every query is tenant-scoped. Read-only.
const { requireSession } = require("../../../lib/requireSession");
const { suggestGroup } = require("../../../lib/listingSuggest");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const POOL_COLUMNS =
  "sku,title,price,quantity,image_url,image_urls,category,card_details,status,parent_sku,listing_config";

function headers() {
  return {
    apikey: SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
  };
}

/**
 * The "item" half of the input for an item with no products row yet (a scanned toy
 * or a vault card heading straight to the listing page): same set in stock still
 * finds its siblings, without inventing a product.
 */
function syntheticItem(query) {
  const set = String(query.set || "").trim();
  return {
    sku: "",
    title: String(query.title || "").trim(),
    category: String(query.category || "").trim() || null,
    card_details: { set: set || null },
    price: null,
    quantity: null,
    image_url: null,
  };
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return res.status(503).json({ ok: false, error: "Supabase not configured" });
  }

  const { sku, title, category, set } = req.query;
  const hasSku = typeof sku === "string" && sku.trim();
  const hasTitle = typeof title === "string" && title.trim();
  if (!hasSku && !hasTitle) {
    return res.status(400).json({ ok: false, error: "Missing sku (or title for a not-yet-saved item)" });
  }

  try {
    const tenant = encodeURIComponent(session.tenantId);
    const poolPromise = fetch(
      `${SUPABASE_URL}/rest/v1/products?tenant_id=eq.${tenant}&select=${POOL_COLUMNS}` +
        `&quantity=gte.1&status=in.(active,out_of_stock)&order=updated_at.desc&limit=1000`,
      { headers: headers() }
    );
    let item = null;
    if (hasSku) {
      const itemRes = await fetch(
        `${SUPABASE_URL}/rest/v1/products?sku=${encodeURIComponent(String(sku).trim())}&tenant_id=eq.${tenant}&select=${POOL_COLUMNS}&limit=1`,
        { headers: headers() }
      );
      if (!itemRes.ok) return res.status(502).json({ ok: false, error: "Inventory lookup failed" });
      [item] = await itemRes.json();
      if (!item) return res.status(404).json({ ok: false, error: `Unknown SKU: ${sku}` });
    } else {
      item = syntheticItem({ title, category, set });
    }
    const poolRes = await poolPromise;
    if (!poolRes.ok) return res.status(502).json({ ok: false, error: "Inventory lookup failed" });
    const pool = await poolRes.json();
    const suggestion = suggestGroup(item, pool);
    return res.status(200).json({ ok: true, suggestion });
  } catch (err) {
    console.error("[api/listings/suggest]", err.message);
    return res.status(500).json({ ok: false, error: "Suggestion failed" });
  }
}
