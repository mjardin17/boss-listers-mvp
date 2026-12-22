// pages/api/dropship/orders.js
// Creates a DRAFT supplier order for a dropship sale, or writes a supplier
// tracking number onto the marketplace order. Nothing is placed.

const { requireOwnerSession } = require("../../../lib/requireSession");
const { client, isMissingTable } = require("../../../lib/dropship/db");
const { buildSupplierOrderDraft, placeSupplierOrder, trackingChanges } = require("../../../lib/dropship/orders");

const MIGRATION = "supabase/migrations/202612080001_outpost_dropship.sql";

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (req.body && req.body.place) {
    return res.status(409).json(placeSupplierOrder());
  }
  const supabase = (() => {
    try { return client(); } catch (err) {
      res.status(err.statusCode || 503).json({ ok: false, error: err.message });
      return null;
    }
  })();
  if (!supabase) return;

  if (req.method === "GET") {
    const { data, error } = await supabase
      .from("dropship_supplier_orders")
      .select("id,order_id,product_sku,supplier_name,supplier_item_id,supplier_url,item_title,quantity,ship_to,cost,status,placed_at,created_at")
      .eq("tenant_id", session.tenantId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) {
      if (isMissingTable(error)) return res.status(200).json({ ok: true, orders: [], migrationRequired: true, migration: MIGRATION });
      console.error("[dropship/orders]", error.message);
      return res.status(502).json({ ok: false, error: "Supplier orders could not be read" });
    }
    return res.status(200).json({ ok: true, orders: data || [], placed: false });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const body = req.body || {};
  const orderId = String(body.orderId || "").trim();
  if (!orderId) return res.status(400).json({ ok: false, error: "Send the marketplace order id." });

  if (body.trackingNumber) {
    const change = trackingChanges({ trackingNumber: body.trackingNumber, carrier: body.carrier });
    if (!change.ok) return res.status(400).json({ ok: false, error: change.error, placesOrder: false });
    const { data, error } = await supabase
      .from("orders")
      .update(change.changes)
      .eq("id", orderId)
      .eq("tenant_id", session.tenantId)
      .select("id,tracking_number,carrier,shipped_at,order_status")
      .single();
    if (error) {
      console.error("[dropship/orders] tracking", error.message);
      return res.status(502).json({ ok: false, error: "The tracking number could not be saved" });
    }
    return res.status(200).json({ ok: true, order: data, placesOrder: false, changesPrice: false });
  }

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("*, order_items(*)")
    .eq("id", orderId)
    .eq("tenant_id", session.tenantId)
    .single();
  if (orderError || !order) return res.status(404).json({ ok: false, error: "Order not found" });

  const drafts = [];
  const skipped = [];
  for (const item of order.order_items || []) {
    const sku = item.sku;
    if (!sku) {
      skipped.push({ title: item.title || "", reason: "The order item has no SKU." });
      continue;
    }
    const { data: product, error: productError } = await supabase
      .from("products")
      .select("sku,title,tenant_id,dropship,supplier_name,supplier_url,supplier_item_id,supplier_price,cost")
      .eq("tenant_id", session.tenantId)
      .eq("sku", sku)
      .maybeSingle();
    if (productError) {
      if (isMissingTable(productError) || productError.code === "42703") {
        return res.status(200).json({ ok: false, migrationRequired: true, migration: MIGRATION, drafts: [], error: "Apply the dropship migration before supplier orders can be saved." });
      }
      skipped.push({ sku, reason: "The product could not be read." });
      continue;
    }
    const made = buildSupplierOrderDraft({ order, item, product });
    if (!made.ok) {
      skipped.push({ sku, reason: made.reason });
      continue;
    }
    if (made.order.status !== "draft" || made.placed !== false) {
      skipped.push({ sku, reason: "Refused to create a supplier order that is not a draft." });
      continue;
    }
    const existing = await supabase
      .from("dropship_supplier_orders")
      .select("id,status")
      .eq("tenant_id", session.tenantId)
      .eq("order_id", order.id)
      .eq("product_sku", made.order.product_sku)
      .maybeSingle();
    if (existing.error && isMissingTable(existing.error)) {
      return res.status(200).json({ ok: false, migrationRequired: true, migration: MIGRATION, drafts: [], wouldCreate: [made.order], error: "Apply the dropship migration. Nothing was placed." });
    }
    if (existing.data) {
      drafts.push({ ...existing.data, already: true, placed: false });
      continue;
    }
    const inserted = await supabase.from("dropship_supplier_orders").insert(made.order).select("id,status,product_sku,quantity,cost").single();
    if (inserted.error) {
      if (isMissingTable(inserted.error)) {
        return res.status(200).json({ ok: false, migrationRequired: true, migration: MIGRATION, drafts: [], wouldCreate: [made.order], error: "Apply the dropship migration. Nothing was placed." });
      }
      console.error("[dropship/orders] insert", inserted.error.message);
      skipped.push({ sku, reason: "The draft supplier order could not be saved." });
      continue;
    }
    drafts.push({ ...inserted.data, placed: false });
  }
  return res.status(drafts.length ? 201 : 200).json({ ok: drafts.length > 0, drafts, skipped, placed: false });
}
