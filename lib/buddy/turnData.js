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
  if (tool === "variation_drafts_list" || tool === "variation_ebay_status") return "your variation drafts";
  if (tool === "lot_preview" || tool === "lot_create" || tool === "lot_edit") return "your lot drafts";
  if (tool === "lot_video_draft") return "your video drafts";
  if (tool === "card_draft_preview") return "eBay card draft preview";
  if (tool === "stock_commercial_options" || tool === "stock_commercial_banner" || tool === "stock_commercial_styles") return "your stock commercial setup";
  if (tool === "video_drafts_list" || tool === "video_draft_manage" || tool === "make_video_draft") return "your video drafts";
  if (tool === "video_calendar") return "your weekly video calendar";
  if (tool === "ebay_listing_video") return "your eBay listing videos";
  if (tool === "connected_accounts_status") return "your connected accounts";
  if (tool === "signin_checklist") return "your sign-in checklist";
  if (tool === "reconnect_account") return "your account logins";
  if (tool === "pinterest_connect") return "your Pinterest sign-in";
  if (tool === "pinterest_boards") return "your Pinterest boards";
  if (tool === "key_keeper_alerts") return "Key Keeper alerts";
  if (tool === "posting_phone_alerts") return "your posting-login phone alerts";
  if (tool === "orders_list") return "your orders and sales";
  if (tool === "sales_profit_summary") return "your true profit and costs";
  if (tool === "stock_counts_and_sync_status") return "your stock counts and sync status";
  if (tool === "run_stock_sync") return "stock sync";
  if (tool === "stock_alerts") return "your stock alerts";
  if (tool === "repricing_suggestions") return "repricing suggestions";
  if (tool === "shipping_plan") return "your shipping plans";
  if (tool === "ebay_sold_link") return "eBay sold search link";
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
  if (tool === "variation_ebay_status" && result.options) return [
    `${result.title || "Variation listing"} — ${result.live ? "live on eBay" : result.listing?.endedAt ? "ended on eBay" : "not live"}`,
    result.listing?.id ? `eBay listing: ${result.listing.id}` : "",
    ...result.options.map((o) => `• ${o.name}: ${o.price ? `$${o.price}` : "no price"}, ${o.quantity == null ? "quantity not set" : plural(o.quantity, "unit")}`),
  ].filter(Boolean).join("\n");
  if (tool === "lot_preview" && result.ok && result.lot) {
    const p = result.lot;
    return [
      `${p.title} — $${Number(p.price).toFixed(2)} for everything (${plural(p.quantity, "complete lot")})`,
      `${result.condition ? `Condition: ${result.condition}` : "Condition: not settled"}${result.categoryId ? ` · Category ${result.categoryId}` : " · category not set"}`,
      result.description ? `Draft description: ${result.description}` : "",
      "Members:",
      ...(result.members || []).map((m) => `• ${m.sku} "${m.title}" — ${m.price != null ? money(m.price) : "no price"}, ${plural(m.quantity, "unit")}, ${plural(m.photoCount, "photo")}`),
      "Listing photo order: group photo first, then each member's photos",
      ...(result.photoOrder || []).slice(0, 24).map((ph, i) => `${i + 1}. ${ph.role === "group" ? "GROUP photo" : ph.from} — ${ph.url}`),
      result.readyForLive ? "Ready for live eBay — still needs your Approve with PUBLISH_LIVE." : `Not ready to post yet: ${(result.missing || []).join(", ") || "missing pieces"}.`,
      "Dry run only — nothing was posted.",
    ].filter(Boolean).join("\n");
  }
  if (tool === "lot_video_draft" && result.ok && result.draft) {
    const d = result.draft;
    return [
      `Lot commercial draft "${d.title}" (${d.totalSeconds || "?"}s)`,
      `Format: short · Channel: ${d.channel || "pick one in Video Drafts"}`,
      "Draft-only — nothing was posted.",
    ].join("\n");
  }
  if (tool === "lot_preview" && Array.isArray(result.errors)) {
    return ["The lot dry run refused it:", ...result.errors.map((e) => `• ${e}`)].join("\n");
  }
  if (tool === "weekly_mission") return String(result.summary || "");
  if (tool === "lounge_ebay_preview" && result.preview?.show) {
    const { ready, problems = [], show, rules } = result.preview;
    if (result.preview.kind === "variation") {
      const options = show.options || show.variations || [];
      return [
        `${show.title || "Untitled variation draft"} — ${show.price ? `from $${show.price}` : "no option price"} (${ready ? "ready for eBay" : "not ready yet"})`,
        `Brand: ${show.brand || "not set"}; varying aspect: ${rules?.varyingAspect || "Type"}`,
        rules?.countRule || "2 to 250 options in one eBay listing.",
        rules?.photoRule || "At least one photo for each option.",
        ...options.map((o) => `• ${o.name || "Unnamed option"}: ${o.price ? `$${o.price}` : "no price"}, ${o.quantity == null ? "quantity not set" : plural(o.quantity, "unit")}, ${o.photoUrl ? "photo" : "no photo"}${o.active === false ? " (switched off or split to solo)" : ""}`),
        show.inactiveOptions?.length ? `Not shown to buyers: ${show.inactiveOptions.map((o) => o.name || "Unnamed option").join(", ")}.` : "",
        ...problems.map((p) => `• Fix: ${p.text}`),
        "Read-only preview. Nothing has been posted.",
      ].filter(Boolean).join("\n");
    }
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
  if (tool === "posting_phone_alerts") {
    if (Array.isArray(result.alerts)) {
      if (!result.alerts.length) return result.note || "No posting-login phone alerts have been sent yet.";
      return result.alerts.slice(0, 8).map((a) => `• ${a.label}: ${a.status === "broken" ? "login alert sent" : "working again alert sent"}${a.sentAt ? ` (${a.sentAt.slice(0, 10)})` : ""}`).join("\n");
    }
    if (result.alerts) return `${plural(result.alerts.sent?.length || 0, "phone alert")} sent; ${plural(result.alerts.recovered?.length || 0, "recovery alert")} sent; ${plural(result.alerts.duplicate?.length || 0, "repeat")} skipped.`;
  }
  if (tool === "pinterest_connect") return String(result.detail || "");
  if (tool === "pinterest_boards" && Array.isArray(result.boards)) {
    const picked = result.selectedBoardName || result.selectedBoardId || "none picked yet";
    return [
      `Default Pinterest board: ${picked}`,
      ...result.boards.slice(0, 8).map((b) => `• ${b.name} (${b.id})`),
    ].join("\n");
  }
  if (tool === "orders_list" && Array.isArray(result.orders)) {
    const head = `${plural(result.paidOrders ?? result.orders.length, "paid order")}, ${money(result.revenue)} (${result.unshippedCount || 0} unshipped)`;
    return [
      head,
      ...result.orders.slice(0, 8).map((o) => `• ${o.marketplaceOrderId || o.id} (${o.marketplace}): ${money(o.total)} — ${o.orderStatus}`),
    ].join("\n");
  }
  if (tool === "stock_counts_and_sync_status" && result.counts) {
    const c = result.counts;
    const syncLine = result.lastSync
      ? `Last sync (${result.lastSync.marketplace}): ${result.lastSync.status}, ${result.lastSync.itemsSeen} seen`
      : "Last sync: none recorded";
    return [
      `${plural(c.totalItems, "item")}, ${plural(c.totalUnits, "unit")} (${c.linkedToEbay} linked to eBay)`,
      syncLine,
      result.schedule?.text?.headline || "",
    ].filter(Boolean).join("\n");
  }
  if (tool === "repricing_suggestions" && Array.isArray(result.suggestions)) {
    if (!result.suggestions.length) return `No repricing suggestions pending (margin floor: ${result.marginPct ?? "not set"}%).`;
    return [
      `${plural(result.pendingCount ?? result.suggestions.length, "repricing suggestion")} (suggest only — no prices changed)`,
      ...result.suggestions.slice(0, 8).map((s) => `• ${s.title} (${s.sku}): ${money(s.currentPrice)} → suggested ${money(s.suggestedPrice)}`),
    ].join("\n");
  }
  if (tool === "shipping_plan" && Array.isArray(result.plans)) {
    const capLine = result.dailyLabelCap != null ? `Daily cap: ${money(result.dailyLabelCap)} (spent ${money(result.spentToday)})` : "";
    return [
      `${plural(result.unshippedOrderCount || 0, "unshipped order")}, ${result.pendingBuyableCount || 0} buyable Shippo plan${result.pendingBuyableCount === 1 ? "" : "s"}`,
      capLine,
      ...result.plans.slice(0, 6).map((p) => `• ${p.marketplaceOrderId || p.id}: ${p.carrier || "carrier"} ${money(p.labelCost)} (${p.state})`),
    ].filter(Boolean).join("\n");
  }
  if (tool === "ebay_sold_link" && result.soldUrl) {
    return `See sold on eBay (${result.query}): ${result.soldUrl}`;
  }
  return "";
}

const RECORDS = /\b(?:sold|sales?|revenue|orders?|stock|inventory|in stock|how many|listed|drafts?)\b/i;
/** True when he asked about his records, so an answer with no lookup needs a warning. */
const asksAboutRecords = (text) => RECORDS.test(String(text || ""));

module.exports = { checkedLabel, plainData, asksAboutRecords };
