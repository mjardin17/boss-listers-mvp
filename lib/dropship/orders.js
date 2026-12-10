// lib/dropship/orders.js
// A sale of a dropship item becomes a DRAFT supplier order. Phase 1 never
// places that order. Tracking can be written back onto the marketplace order.

const { money } = require("./score");

function addressOf(order) {
  if (!order) return {};
  const ship = {};
  const fields = {
    name: order.buyer_name,
    line1: order.ship_address_line1,
    line2: order.ship_address_line2,
    city: order.ship_address_city,
    state: order.ship_address_state,
    postalCode: order.ship_address_postal_code,
    country: order.ship_address_country,
  };
  for (const [key, value] of Object.entries(fields)) {
    const text = String(value || "").trim();
    if (text) ship[key] = text;
  }
  return ship;
}

function buildSupplierOrderDraft({ order, item, product } = {}) {
  if (!product || product.dropship !== true) {
    return { ok: false, placed: false, reason: "That sale is not for a dropship item, so no supplier order was created." };
  }
  if (!order || !order.id) return { ok: false, placed: false, reason: "The marketplace order is missing." };
  const qty = Number(item && item.quantity);
  if (!Number.isInteger(qty) || qty < 1) {
    return { ok: false, placed: false, reason: "The order item has no quantity, so no supplier order was created." };
  }
  const unit = product.supplier_price != null ? Number(product.supplier_price) : (product.cost != null ? Number(product.cost) : null);
  const cost = Number.isFinite(unit) && unit >= 0 ? money(unit * qty) : null;
  return {
    ok: true,
    placed: false,
    order: {
      tenant_id: order.tenant_id || product.tenant_id,
      order_id: order.id,
      product_sku: product.sku || (item && item.sku) || null,
      supplier_name: product.supplier_name || null,
      supplier_item_id: product.supplier_item_id || null,
      supplier_url: product.supplier_url || null,
      item_title: (item && item.title) || product.title || null,
      quantity: qty,
      ship_to: addressOf(order),
      cost,
      status: "draft",
      placed_at: null,
    },
  };
}

function placeSupplierOrder() {
  return {
    ok: false,
    placed: false,
    status: "draft",
    reason: "Phase 1 does not place supplier orders. The draft is waiting for approval.",
  };
}

function trackingChanges({ trackingNumber, carrier, now = new Date().toISOString() } = {}) {
  const tracking_number = String(trackingNumber || "").trim();
  if (!tracking_number) return { ok: false, placesOrder: false, changesPrice: false, error: "Enter the supplier tracking number." };
  const changes = { tracking_number, shipped_at: now, updated_at: now };
  const name = String(carrier || "").trim();
  if (name) changes.carrier = name;
  return { ok: true, changes, placesOrder: false, changesPrice: false };
}

module.exports = { buildSupplierOrderDraft, placeSupplierOrder, trackingChanges, addressOf };
