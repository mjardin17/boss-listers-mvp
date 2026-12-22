// pages/api/dropship/monitor.js
// Checks supplier price and stock. Records the reading and a suggestion.
// Does not change products.price. Apply is refused unless confirm is true,
// and even then the sell price stays as it is.

const { requireOwnerSession } = require("../../../lib/requireSession");
const { client, isMissingColumn, isMissingTable } = require("../../../lib/dropship/db");
const { parseSupplierRef } = require("../../../lib/dropship/refs");
const { loadSupplierOffer } = require("../../../lib/dropship/load");
const { runMonitor, gateApply, observationPatch } = require("../../../lib/dropship/monitor");

const MIGRATION = "supabase/migrations/202612080001_outpost_dropship.sql";

async function loadProducts(tenantId) {
  const supabase = client();
  const { data, error } = await supabase
    .from("products")
    .select("sku,title,price,cost,status,dropship,supplier_name,supplier_url,supplier_item_id,supplier_price,supplier_stock_state,suggested_price")
    .eq("tenant_id", tenantId)
    .eq("dropship", true)
    .limit(25);
  if (error) throw error;
  return data || [];
}

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (req.method === "GET") {
    try {
      const supabase = client();
      const { data, error } = await supabase
        .from("dropship_monitor_events")
        .select("product_sku,observed_at,price,stock_state,previous_price,previous_stock_state,price_changed,stock_changed,suggested_price,note")
        .eq("tenant_id", session.tenantId)
        .order("observed_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return res.status(200).json({ ok: true, events: data || [], writesPrice: false });
    } catch (err) {
      if (isMissingTable(err)) return res.status(200).json({ ok: true, events: [], migrationRequired: true, migration: MIGRATION, writesPrice: false });
      console.error("[dropship/monitor]", err.message);
      return res.status(502).json({ ok: false, error: "Monitor history could not be read" });
    }
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const body = req.body || {};
  if (body.apply) {
    const gate = gateApply({ confirm: body.confirm === true, targetStatus: body.status });
    return res.status(gate.ok ? 200 : 409).json({ ...gate, priceUnchanged: true });
  }
  try {
    const products = await loadProducts(session.tenantId);
    const report = await runMonitor({
      products,
      loadOffer: async (product) => {
        const ref = parseSupplierRef(product.supplier_url || `${String(product.supplier_name || "").toLowerCase()}:${product.supplier_item_id || ""}`);
        if (!ref.ok) return { ok: false, reason: ref.error };
        const loaded = await loadSupplierOffer(ref, { env: process.env });
        if (!loaded.ok) return loaded;
        return { ok: true, price: loaded.offer.price, stockState: loaded.offer.stockState || null };
      },
    });
    const checkedAt = new Date().toISOString();
    let migrationRequired = false;
    const supabase = client();
    for (const flag of report.flags) {
      if (!flag.checked) continue;
      const product = products.find((row) => row.sku === flag.sku);
      const patch = observationPatch(flag, checkedAt);
      if ("price" in patch) throw new Error("monitor patch must not include the sell price");
      const event = {
        tenant_id: session.tenantId,
        product_sku: flag.sku,
        supplier_url: product && product.supplier_url,
        price: flag.observedPrice,
        stock_state: flag.observedStock,
        previous_price: product ? product.supplier_price : null,
        previous_stock_state: product ? product.supplier_stock_state : null,
        price_changed: flag.priceChanged,
        stock_changed: flag.stockChanged,
        suggested_price: flag.suggestedPrice,
        note: flag.reason,
      };
      const saved = await supabase.from("dropship_monitor_events").insert(event);
      if (saved.error && isMissingTable(saved.error)) migrationRequired = true;
      else if (saved.error) console.error("[dropship/monitor] event", saved.error.message);
      const updated = await supabase.from("products").update(patch).eq("tenant_id", session.tenantId).eq("sku", flag.sku);
      if (updated.error && isMissingColumn(updated.error)) migrationRequired = true;
      else if (updated.error) console.error("[dropship/monitor] product", updated.error.message);
    }
    return res.status(200).json({ ...report, migrationRequired, migration: migrationRequired ? MIGRATION : null });
  } catch (err) {
    if (err.statusCode === 503) return res.status(503).json({ ok: false, error: err.message });
    if (isMissingColumn(err)) {
      return res.status(200).json({ ok: true, checked: 0, flags: [], migrationRequired: true, migration: MIGRATION, writesPrice: false, error: "Apply the dropship migration before monitoring can read supplier columns." });
    }
    console.error("[dropship/monitor]", err.message);
    return res.status(502).json({ ok: false, error: "The supplier check could not finish" });
  }
}
