"use strict";
// Turns what a lookup returned into plain lines Josh can read. Used under every
// answer, so he sees the real numbers and not only what the AI said about them,
// and used on its own when the AI looks something up and then says nothing.

const STOCK_TOOLS = new Set(["inventory_summary", "inventory_search", "stale_inventory", "bundle_suggestions", "broken_listings", "propose_daily_photo", "propose_daily_short"]);
const money = (value) => (Number.isFinite(Number(value)) ? `$${Number(value).toFixed(2)}` : "no price");
const plural = (count, word) => `${count} ${word}${Number(count) === 1 ? "" : "s"}`;

const days = (count) => (Number(count) === 1 ? "day" : `${count} days`);

/** What was read, in Josh's words. Empty when nothing real was read. */
function checkedLabel(tool, args, result) {
  if (!result || result.error || result.available === false) return "";
  if (tool === "sales_recent") return `sales records, last ${days(result.days || args?.days || 7)}`;
  if (tool === "morning_money") return "yesterday's sales records";
  if (STOCK_TOOLS.has(tool)) return "your stock list";
  if (tool === "price_check") return `sold prices for ${args?.sku || "that item"}`;
  if (tool === "shipping_status") return `order ${args?.orderId || ""}`.trim();
  if (/^lounge_/.test(tool)) return "the Buddy Lounge";
  if (tool === "weekly_mission") return "this week's mission";
  return "";
}

/** The numbers themselves, or "" when this lookup has no short plain form. */
function plainData(tool, result) {
  if (!result || result.error) return "";
  if (tool === "sales_recent") {
    const head = `${plural(result.orders, "order")}, ${money(result.revenue)} in the last ${days(result.days)}`;
    return [head, ...(result.recent || []).slice(0, 8).map((sale) => `• ${sale.marketplace || "Sale"}: ${money(sale.total)}`)].join("\n");
  }
  if (tool === "inventory_summary") return `${plural(result.items, "item")}, ${plural(result.units, "unit")} (${Object.entries(result.byStatus || {}).map(([status, count]) => `${status} ${count}`).join(", ") || "no items"})`;
  if (tool === "inventory_search") {
    if (!result.found) return "No matching items in your stock.";
    const shown = (result.items || []).slice(0, 10);
    const lines = shown.map((item) => `• ${item.title || item.sku}: ${money(item.price)}, ${item.quantity ?? "?"} in stock`);
    return [`${plural(result.found, "item")} found`, ...lines, ...(result.found > shown.length ? [`…and ${result.found - shown.length} more`] : [])].join("\n");
  }
  if (tool === "broken_listings") return String(result.summary || "");
  if (tool === "weekly_mission") return String(result.summary || "");
  return "";
}

const RECORDS = /\b(?:sold|sales?|revenue|orders?|stock|inventory|in stock|how many|listed|drafts?)\b/i;
/** True when he asked about his records, so an answer with no lookup needs a warning. */
const asksAboutRecords = (text) => RECORDS.test(String(text || ""));

module.exports = { checkedLabel, plainData, asksAboutRecords };
