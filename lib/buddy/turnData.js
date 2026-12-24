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
  if (tool === "ebay_shipping_policy") return "your eBay shipping policy choice";
  if (tool === "draft_ebay_matches") return "live eBay matches";
  if (tool === "variation_drafts_list") return "your variation drafts";
  if (tool === "card_draft_preview") return "eBay card draft preview";
  if (tool === "stock_commercial_options" || tool === "stock_commercial_banner" || tool === "stock_commercial_styles") return "your stock commercial setup";
  if (tool === "video_drafts_list" || tool === "video_draft_manage" || tool === "make_video_draft") return "your video drafts";
  if (tool === "video_calendar") return "your weekly video calendar";
  if (tool === "ebay_listing_video") return "your eBay listing videos";
  if (tool === "connected_accounts_status") return "your connected accounts";
  if (tool === "signin_checklist") return "your sign-in checklist";
  if (tool === "reconnect_account") return "your account logins";
  if (tool === "pinterest_boards") return "your Pinterest boards";
  if (tool === "key_keeper_alerts") return "Key Keeper alerts";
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
  if (tool === "lounge_ebay_preview" && result.preview?.show) {
    const { ready, problems = [], show } = result.preview;
    const lines = [
      `${show.title || "Untitled draft"} — ${show.price ? `$${show.price}` : "no price"} (${ready ? "ready for eBay" : "not ready yet"})`,
      show.categoryId ? `Category: ${show.categoryName || "eBay"} (${show.categoryId})` : "Category: none yet",
      show.condition ? `Condition: ${show.condition}` : "Condition: not settled",
      show.policies?.shipping ? `Shipping: ${show.policies.shipping}` : "Shipping: not read",
      ...problems.map((p) => `• Fix: ${p.text}`),
    ];
    return lines.join("\n");
  }
  if (tool === "card_draft_preview" && result.preview) {
    const p = result.preview;
    if (!p.ok) return [`Card preview not ready:`, ...(result.errors || []).map((e) => `• ${e}`)].join("\n");
    return [
      `${p.title} — $${p.ownerPrice} (category ${p.categoryId})`,
      p.feeEstimate?.warning ? `Fee note: ${p.feeEstimate.warning}` : "",
    ].filter(Boolean).join("\n");
  }
  if (tool === "video_drafts_list" && Array.isArray(result.drafts)) {
    if (!result.drafts.length) return "No video drafts in the queue yet.";
    return [
      `${plural(result.total ?? result.drafts.length, "video draft")}`,
      ...result.drafts.slice(0, 8).map((d) => `• ${d.title} (${d.status}${d.scheduledFor ? `, ${d.scheduledFor}` : ""})`),
    ].join("\n");
  }
  if (tool === "connected_accounts_status" && Array.isArray(result.accounts)) {
    const head = result.summary || `${plural(result.accounts.length, "account")}`;
    return [
      head,
      ...result.accounts
        .filter((acc) => acc.status !== "not_used")
        .slice(0, 10)
        .map((acc) => `• ${acc.label}: ${acc.status.replace(/_/g, " ")}${acc.lastPost?.postedAt ? ` (last post ${String(acc.lastPost.postedAt).slice(0, 10)})` : ""}`),
    ].join("\n");
  }
  if (tool === "key_keeper_alerts" && Array.isArray(result.alerts)) {
    if (!result.alerts.length) return "No active Key Keeper alerts.";
    return [
      result.summary || `${plural(result.alerts.length, "alert")}`,
      ...result.alerts.slice(0, 8).map((a) => `• ${a.text}`),
    ].join("\n");
  }
  if (tool === "pinterest_boards" && Array.isArray(result.boards)) {
    const picked = result.selectedBoardName || result.selectedBoardId || "none picked yet";
    return [
      `Default Pinterest board: ${picked}`,
      ...result.boards.slice(0, 8).map((b) => `• ${b.name} (${b.id})`),
    ].join("\n");
  }
  return "";
}

const RECORDS = /\b(?:sold|sales?|revenue|orders?|stock|inventory|in stock|how many|listed|drafts?)\b/i;
/** True when he asked about his records, so an answer with no lookup needs a warning. */
const asksAboutRecords = (text) => RECORDS.test(String(text || ""));

module.exports = { checkedLabel, plainData, asksAboutRecords };
