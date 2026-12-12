export type StockRecord = { title: string; category?: string | null; sku?: string | null; condition?: string | null; quantity?: number | null };
export type BookKind = "ornament_checklist" | "diecast_checklist" | "reseller_logbook" | "inventory_tracker";

/** Build a review-only low-content interior from inventory observations. No category facts are invented. */
export function buildLowContentBook(kind: BookKind, stock: StockRecord[]) {
  const titles = stock.map((item) => String(item.title || "").trim()).filter(Boolean);
  const categories = [...new Set(stock.map((item) => String(item.category || "").trim()).filter(Boolean))].sort();
  const names: Record<BookKind, string> = {
    ornament_checklist: "Holiday Ornament Collector Checklist",
    diecast_checklist: "Die-Cast Car Collector Checklist",
    reseller_logbook: "Reseller Sales & Sourcing Logbook",
    inventory_tracker: "Inventory Tracker"
  };
  const title = names[kind];
  const lines = [title, "Review draft — generated from your inventory; verify all entries before use.", ""];
  if (kind === "ornament_checklist" || kind === "diecast_checklist") {
    lines.push("Collection checklist", "Owned | Item / observed category | Notes", "--------------------------------------");
    if (!titles.length) lines.push("No matching inventory items were found. Add verified items before publishing.");
    else for (const item of stock) if (item.title?.trim()) lines.push(`[ ] | ${item.title.trim()} | ${String(item.category || "Uncategorized")}`);
    if (categories.length) lines.push("", `Observed inventory categories: ${categories.join(", ")}`);
  } else {
    lines.push("Date | SKU | Item | Category | Qty in | Qty out | Cost | Sale price | Notes", "------------------------------------------------------------------------");
    for (const item of stock) lines.push(`________ | ${item.sku || "________"} | ${item.title || "________"} | ${item.category || "________"} | ____ | ____ | ____ | ____ | __________`);
    for (let i = 0; i < Math.max(30, stock.length); i++) lines.push("________ | ________ | ____________________ | ____________________ | ____ | ____ | ____ | ____ | __________");
  }
  return { title, subtitle: "A practical, editable collector and inventory workbook", description: `A low-content ${title.toLowerCase()} prepared as a review draft. Entries are based only on supplied inventory records.`, keywords: ["collector checklist", "inventory tracker", "reseller logbook", ...categories].slice(0, 7), categories, manuscript: lines.join("\n"), status: "review_draft" as const, uploadToKdp: false as const };
}
