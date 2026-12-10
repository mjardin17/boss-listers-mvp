// pages/api/dropship/cron.js
// pg_cron calls this. It only runs the supplier check. It does not import,
// publish, change a sell price, or place a supplier order.
//
// No owner session: the database job has no browser login. Callers must send
// DROPSHIP_CRON_SECRET in x-dropship-cron-secret. The compare is constant-time,
// matching pages/api/market/search.js. The route is on the reviewed public
// allowlist in scripts/test-api-auth.js for that reason.

const crypto = require("crypto");
const { client, isMissingColumn, isMissingTable } = require("../../../lib/dropship/db");
const { parseSupplierRef } = require("../../../lib/dropship/refs");
const { loadSupplierOffer } = require("../../../lib/dropship/load");
const { runMonitor, observationPatch } = require("../../../lib/dropship/monitor");

function authorized(req) {
  const secret = process.env.DROPSHIP_CRON_SECRET;
  const header = req.headers["x-dropship-cron-secret"];
  if (!secret || !header) return false;
  const got = Buffer.from(String(header));
  const exp = Buffer.from(String(secret));
  if (got.length !== exp.length) return false;
  return crypto.timingSafeEqual(got, exp);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!process.env.DROPSHIP_CRON_SECRET) return res.status(503).json({ ok: false, error: "DROPSHIP_CRON_SECRET is not set" });
  if (!authorized(req)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const supabase = client();
    const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
    let query = supabase.from("products").select("sku,title,price,cost,tenant_id,dropship,supplier_name,supplier_url,supplier_item_id,supplier_price,supplier_stock_state").eq("dropship", true).limit(25);
    if (tenantId) query = query.eq("tenant_id", tenantId);
    const { data, error } = await query;
    if (error) throw error;
    const products = data || [];
    const report = await runMonitor({
      products,
      loadOffer: async (product) => {
        const ref = parseSupplierRef(product.supplier_url || "");
        if (!ref.ok) return { ok: false, reason: ref.error };
        const loaded = await loadSupplierOffer(ref, { env: process.env });
        if (!loaded.ok) return loaded;
        return { ok: true, price: loaded.offer.price, stockState: loaded.offer.stockState || null };
      },
    });
    const checkedAt = new Date().toISOString();
    for (const flag of report.flags) {
      if (!flag.checked) continue;
      const product = products.find((row) => row.sku === flag.sku);
      const patch = observationPatch(flag, checkedAt);
      if ("price" in patch) continue;
      if (product && product.tenant_id) {
        await supabase.from("dropship_monitor_events").insert({
          tenant_id: product.tenant_id,
          product_sku: flag.sku,
          supplier_url: product.supplier_url,
          price: flag.observedPrice,
          stock_state: flag.observedStock,
          previous_price: product.supplier_price,
          previous_stock_state: product.supplier_stock_state,
          price_changed: flag.priceChanged,
          stock_changed: flag.stockChanged,
          suggested_price: flag.suggestedPrice,
          note: flag.reason,
        });
        await supabase.from("products").update(patch).eq("tenant_id", product.tenant_id).eq("sku", flag.sku);
      }
    }
    return res.status(200).json({ ok: true, checked: report.checked, flagged: report.flags.filter((row) => row.flagged).length, writesPrice: false, placesOrder: false });
  } catch (err) {
    if (isMissingColumn(err) || isMissingTable(err)) {
      return res.status(200).json({ ok: true, checked: 0, migrationRequired: true, migration: "supabase/migrations/202612080001_outpost_dropship.sql", writesPrice: false });
    }
    console.error("[dropship/cron]", err.message);
    return res.status(502).json({ ok: false, error: "The supplier check could not finish" });
  }
}
