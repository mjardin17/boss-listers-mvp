// lib/dropship/monitor.js
// Compares a new supplier reading with the last one. A difference is a
// flag and, when a sell price already exists, a suggested price.
// This module never writes products.price and never runs an "apply".

const { money } = require("./score");

function finitePrice(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? money(n) : null;
}

function suggestPrice({ oldBuy, newBuy, sellPrice }) {
  const sell = finitePrice(sellPrice);
  const before = finitePrice(oldBuy);
  const after = finitePrice(newBuy);
  if (!(sell > 0) || before == null || after == null) return null;
  if (Math.abs(after - before) < 0.01) return null;
  const next = money(after + (sell - before));
  return next > 0 ? next : null;
}

function detectChange(previous = {}, observed = {}) {
  const prevPrice = finitePrice(previous.price);
  const nextPrice = finitePrice(observed.price);
  const priceChanged = prevPrice != null && nextPrice != null && Math.abs(prevPrice - nextPrice) >= 0.01;
  const prevStock = previous.stockState ? String(previous.stockState) : "";
  const nextStock = observed.stockState ? String(observed.stockState) : "";
  const stockChanged = Boolean(prevStock && nextStock && prevStock !== nextStock);
  const suggestedPrice = priceChanged ? suggestPrice({ oldBuy: prevPrice, newBuy: nextPrice, sellPrice: previous.sellPrice }) : null;
  return {
    priceChanged,
    stockChanged,
    flagged: priceChanged || stockChanged,
    suggestedPrice,
    observedPrice: nextPrice,
    observedStock: nextStock || null,
    writesPrice: false,
    applies: false,
  };
}

/**
 * Apply is out of scope for the scheduled run. Even an explicit confirm
 * does not change a live listing or the sell price in Phase 1.
 */
function gateApply({ confirm, targetStatus } = {}) {
  if (confirm !== true) {
    return { ok: false, applied: false, writesPrice: false, reason: "Changing a price needs an explicit confirm. Nothing was changed." };
  }
  if (targetStatus === "active" || targetStatus === "listed") {
    return { ok: false, applied: false, writesPrice: false, reason: "A live listing's price is not changed from Outpost Dropship." };
  }
  return { ok: true, applied: false, writesPrice: false, reason: "Confirmed. The suggestion stays a suggestion. The sell price was not changed." };
}

function observationPatch(flag, checkedAt) {
  const patch = { supplier_checked_at: checkedAt };
  if (flag && flag.observedPrice != null) patch.supplier_price = flag.observedPrice;
  if (flag && flag.observedStock) patch.supplier_stock_state = flag.observedStock;
  if (flag && flag.suggestedPrice != null) patch.suggested_price = flag.suggestedPrice;
  return patch;
}

async function runMonitor({ products = [], loadOffer, now = () => new Date().toISOString() } = {}) {
  if (typeof loadOffer !== "function") throw new Error("loadOffer is required");
  const flags = [];
  for (const product of products) {
    if (!product || product.dropship !== true) continue;
    const sku = product.sku || null;
    let observed;
    try {
      observed = await loadOffer(product);
    } catch (err) {
      flags.push({ sku, checked: false, flagged: false, writesPrice: false, reason: err.message || "check failed" });
      continue;
    }
    if (!observed || observed.ok === false) {
      flags.push({ sku, checked: false, flagged: false, writesPrice: false, reason: (observed && observed.reason) || "The supplier page could not be read" });
      continue;
    }
    const change = detectChange({
      price: product.supplier_price != null ? product.supplier_price : product.cost,
      stockState: product.supplier_stock_state,
      sellPrice: Number(product.price) > 0 ? Number(product.price) : null,
    }, observed);
    flags.push({
      sku,
      title: product.title || "",
      checked: true,
      checkedAt: now(),
      ...change,
      reason: change.flagged ? "Supplier price or stock changed. The sell price was not changed." : "No change.",
    });
  }
  return { checked: flags.filter((row) => row.checked).length, flags, writesPrice: false, placesOrder: false };
}

module.exports = { detectChange, suggestPrice, gateApply, runMonitor, observationPatch };
