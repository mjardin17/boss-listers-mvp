// pages/api/dropship/dashboard.js
// One table of dropship drafts and any store they are actually listed on.

const { requireOwnerSession } = require("../../../lib/requireSession");
const { client, isMissingColumn } = require("../../../lib/dropship/db");
const { dashboardRows } = require("../../../lib/dropship/dashboard");

const MIGRATION = "supabase/migrations/202612080001_outpost_dropship.sql";
const COLUMNS = "id,sku,title,price,cost,quantity,status,published,ebay_listing_id,dropship,supplier_name,supplier_url,supplier_price,supplier_stock_state";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  try {
    const supabase = client();
    const products = await supabase.from("products").select(COLUMNS).eq("tenant_id", session.tenantId).eq("dropship", true).limit(500);
    if (products.error) {
      if (isMissingColumn(products.error)) {
        return res.status(200).json({ ok: true, rows: [], migrationRequired: true, migration: MIGRATION });
      }
      throw products.error;
    }
    const ids = (products.data || []).map((row) => row.id).filter(Boolean);
    let listings = [];
    if (ids.length) {
      const listed = await supabase
        .from("marketplace_listings")
        .select("product_id,marketplace,status,listed_price")
        .eq("tenant_id", session.tenantId)
        .in("product_id", ids);
      if (!listed.error) {
        const skuById = new Map((products.data || []).map((row) => [row.id, row.sku]));
        listings = (listed.data || [])
          .map((row) => ({ ...row, sku: skuById.get(row.product_id) }))
          .filter((row) => row.sku && row.status !== "ended");
      }
    }
    return res.status(200).json({
      ok: true,
      rows: dashboardRows({ products: products.data || [], listings }),
      shop: "https://jardinsoutpost.pages.dev",
    });
  } catch (err) {
    if (err.statusCode === 503) return res.status(503).json({ ok: false, error: err.message });
    console.error("[dropship/dashboard]", err.message);
    return res.status(502).json({ ok: false, error: "The dropship table could not be read" });
  }
}
