// lib/buddy/tools.ts
// What the buddy can do. Reading is free and instant. Anything that posts
// live or changes a price is only a PROPOSAL here: it becomes a confirm card
// and runs only when Josh presses Confirm (see pages/api/buddy/confirm.ts).

export type Product = {
  sku: string; title?: string; price?: number | string; quantity?: number; status?: string; condition?: string | null;
  cost?: number | string | null; approved_at?: string | null; updated_at?: string;
};

import type { IntakeItem } from "../intake/store";
import { loungeSummary, searchLoungeItems, proposeLoungeAction } from "./lounge";

export type BuddyDeps = {
  listProducts: () => Promise<Product[]>;
  listOrders: (sinceIso: string) => Promise<any[]>;
  listLoungeItems?: () => Promise<IntakeItem[]>;
  now?: () => number;
};

export type ProposedAction =
  | { type: "set_price"; sku: string; title: string; from: number; to: number; summary: string }
  | { type: "post_listing"; sku: string; title: string; platforms: string[]; summary: string }
  | import("./lounge").LoungeProposal;

export type ToolOutcome = { result: unknown; action?: ProposedAction; navigate?: string };

// Pages the buddy may open for Josh. Only these paths, never a free-typed URL.
export const PAGES: Record<string, string> = {
  storefronts: "/storefronts", stores: "/storefronts", home: "/home", stock: "/stock", inventory: "/inventory",
  orders: "/orders", channels: "/channels", accounts: "/connected-accounts", cards: "/cards", "card-vault": "/card-vault",
  "card-scan": "/card-scan", post: "/post", social: "/social", inbox: "/inbox", research: "/research",
  dropship: "/dropship", history: "/history", capture: "/capture", drafts: "/channels/create-listing", variation: "/channels/create-listing", "create-listing": "/channels/create-listing",
  "stock-sync": "/stock", "stock sync": "/stock", video: "/social", videos: "/social", commercials: "/storefronts", "video-maker": "/social", lounge: "/command", "storefronts-all": "/storefronts-all",
};

export const POST_PLATFORMS = ["ebay", "etsy", "tiktok-shop", "whatnot", "depop", "bonanza", "amazon", "facebook", "instagram"] as const;
const ALIASES: Record<string, string> = { tiktok: "tiktok-shop", "tiktok shop": "tiktok-shop", fb: "facebook", "facebook marketplace": "facebook", ig: "instagram" };

export const TOOL_HELP = `Tools (reply with JSON {"tool":"name","args":{...}} to use one):
- lounge_summary {} : counts of Buddy Lounge items by stage and status, including items waiting on Josh.
- lounge_search {"query":"item title or name","limit":10} : find a Lounge item by name; returns its exact id, stage, status and price.
- propose_lounge_action {"id":"exact Lounge item id","operation":"approve|reject|move|price","stage":"identify|listing|price|draft","price":12.50} : propose one change to a named Lounge item. Josh must press Confirm; nothing changes before then. Never use this to post a listing.
- inventory_summary {} : counts of items by stage and total units.
- inventory_search {"query":"words from the title","limit":10} : find items; returns sku, title, price, quantity, status.
- sales_recent {"days":7} : orders and money in the last N days.
- open_page {"page":"storefronts"} : take Josh to a page in the app. Pages: ${[...new Set(Object.keys(PAGES))].join(", ")}.
- propose_price {"sku":"...","price":12.5} : prepare a price change for Josh to confirm.
- propose_post {"sku":"...","platforms":["ebay","depop"]} : prepare a live listing for Josh to confirm. Platforms: ${POST_PLATFORMS.join(", ")}.
To answer Josh, reply with JSON {"reply":"plain short words"}.`;

export function normalizePlatforms(input: unknown): string[] {
  const list = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[,&]| and /i) : [];
  const out = list.map((p) => String(p).trim().toLowerCase()).filter(Boolean).map((p) => ALIASES[p] || p);
  return [...new Set(out.filter((p) => (POST_PLATFORMS as readonly string[]).includes(p)))];
}

const num = (v: unknown) => Number(v);
const brief = (p: Product) => ({ sku: p.sku, title: p.title, price: num(p.price), quantity: p.quantity, status: p.status });

function orderTotal(o: any): number {
  const direct = [o.order_total, o.total, o.total_amount, o.total_price].map(Number).find((n) => Number.isFinite(n));
  if (direct !== undefined) return direct;
  return (o.order_items || []).reduce((sum: number, i: any) => sum + (Number(i.price || i.unit_price) || 0) * (Number(i.quantity) || 1), 0);
}

export async function runTool(name: string, args: any, deps: BuddyDeps): Promise<ToolOutcome> {
  const a = args && typeof args === "object" ? args : {};
  if (["lounge_summary", "lounge_search", "propose_lounge_action"].includes(name)) {
    if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
    const items = await deps.listLoungeItems();
    if (name === "lounge_summary") return { result: loungeSummary(items) };
    if (name === "lounge_search") return { result: { items: searchLoungeItems(items, a.query, a.limit) } };
    const item = items.find((entry) => entry.id === String(a.id || "")) || null;
    const proposed = proposeLoungeAction(item, a.operation, { stage: a.stage, price: a.price });
    return proposed.action ? { result: { ok: true, note: "Waiting for Josh to confirm; no Lounge item changed." }, action: proposed.action } : { result: { error: proposed.error } };
  }
  if (name === "inventory_summary") {
    const items = await deps.listProducts();
    const byStatus: Record<string, number> = {};
    let units = 0;
    for (const p of items) { byStatus[p.status || "unknown"] = (byStatus[p.status || "unknown"] || 0) + 1; units += Number(p.quantity) || 0; }
    return { result: { items: items.length, units, byStatus } };
  }
  if (name === "inventory_search") {
    const words = String(a.query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const limit = Math.min(Math.max(Number(a.limit) || 10, 1), 25);
    const items = await deps.listProducts();
    const hits = items.filter((p) => words.every((w) => `${p.title || ""} ${p.sku}`.toLowerCase().includes(w)));
    return { result: { found: hits.length, items: hits.slice(0, limit).map(brief) } };
  }
  if (name === "sales_recent") {
    const days = Math.min(Math.max(Number(a.days) || 7, 1), 90);
    const since = new Date((deps.now ? deps.now() : Date.now()) - days * 86400000).toISOString();
    const orders = await deps.listOrders(since);
    const revenue = orders.reduce((s, o) => s + orderTotal(o), 0);
    return { result: { days, orders: orders.length, revenue: Math.round(revenue * 100) / 100,
      recent: orders.slice(0, 8).map((o) => ({ marketplace: o.marketplace, total: orderTotal(o), at: o.created_at })) } };
  }
  if (name === "propose_price") {
    const price = num(a.price);
    if (!Number.isFinite(price) || price <= 0) return { result: { error: "The price must be a number above 0." } };
    const p = (await deps.listProducts()).find((x) => x.sku === String(a.sku));
    if (!p) return { result: { error: "No item with that sku. Search first." } };
    const to = Math.round(price * 100) / 100;
    return { result: { ok: true, note: "Confirm card shown to Josh." },
      action: { type: "set_price", sku: p.sku, title: p.title || p.sku, from: num(p.price), to, summary: `Change the price of "${p.title || p.sku}" from $${num(p.price).toFixed(2)} to $${to.toFixed(2)}` } };
  }
  if (name === "propose_post") {
    const platforms = normalizePlatforms(a.platforms);
    if (!platforms.length) return { result: { error: `Pick platforms from: ${POST_PLATFORMS.join(", ")}` } };
    const p = (await deps.listProducts()).find((x) => x.sku === String(a.sku));
    if (!p) return { result: { error: "No item with that sku. Search first." } };
    return { result: { ok: true, note: "Confirm card shown to Josh." },
      action: { type: "post_listing", sku: p.sku, title: p.title || p.sku, platforms, summary: `List "${p.title || p.sku}" live on ${platforms.join(", ")}` } };
  }
  if (name === "open_page") {
    const key = String(a.page || "").trim().toLowerCase().replace(/^\//, "").replace(/\s+/g, "-");
    const path = PAGES[key] || PAGES[key.replace(/s$/, "")] || PAGES[`${key}s`];
    if (!path) return { result: { error: `I can open: ${Object.keys(PAGES).join(", ")}` } };
    return { result: { ok: true, opened: path }, navigate: path };
  }
  return { result: { error: `Unknown tool ${String(name).slice(0, 40)}` } };
}
