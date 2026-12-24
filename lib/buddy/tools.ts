// lib/buddy/tools.ts
// What the buddy can do. Reading is free and instant. Anything that posts
// live or changes a price is only a PROPOSAL here: it becomes a confirm card
// and runs only when Josh presses Confirm (see pages/api/buddy/confirm.ts).

export type Product = {
  sku: string;
  title?: string;
  price?: number | string;
  quantity?: number;
  status?: string;
  published?: boolean;
  featured?: boolean;
  on_sale?: boolean;
  image_url?: string | null;
  slug?: string | null;
  description?: string | null;
  condition?: string | null;
  cost?: number | string | null;
  approved_at?: string | null;
  updated_at?: string;
  created_at?: string;
  listed_at?: string;
};

import type { IntakeItem } from "../intake/store";
import { dryRunEbayDraft, previewOf, type EbayPolicies, type EbayReads } from "../intake/ebayDraft";
import { loungeSummary, searchLoungeItems, proposeLoungeAction } from "./lounge";
import { buildBrokenListingRepairs } from "./brokenListings";
import { paidOrder, waitsToShip } from "../ads/brain";
const { readLoungeActivity } = require("./loungeActivity");
const { PAGE_LIST, resolvePage, link, commonLinks } = require("./navigation");
const { buildVideoScoreboard } = require("../videoScoreboard");
const { analyzeVideoScoreboard, formatSuggestionsForBuddy } = require("../videoLearnLoop");
const { buildWeeklyMission } = require("../weeklyMission");
const { findBlockedListing } = require("../listingGuards");

export type BuddyDeps = {
  listProducts: () => Promise<Product[]>;
  listOrders: (sinceIso: string) => Promise<any[]>;
  listLoungeItems?: () => Promise<IntakeItem[]>;
  /** Optional read-only eBay client overrides for Lounge draft preview/post dry-runs. */
  ebayReads?: EbayReads;
  /** Read the tenant's saved eBay shipping policy id (lib/ebaySettings.savedShippingPolicyId). */
  getSavedShippingPolicyId?: () => string | null;
  /** Save the tenant's eBay shipping policy id locally (lib/ebaySettings.saveShippingPolicyId). */
  saveShippingPolicyId?: (policyId: string) => void;
  /** Read the tenant's eBay shipping policy options (same read-only resolvePolicies path as ebayDraft). */
  readEbayPolicies?: () => Promise<EbayPolicies>;
  listVideoDrafts?: () => Promise<any[]>;
  listVideoLinks?: () => Promise<any[]>;
  /** Real per-post video stats from Shelfline (views, likes, comments, watch time). */
  listShelflineStats?: () => Promise<any[]>;
  /** Current proposed weekly mission + stored approval status. */
  getWeeklyMission?: () => Promise<{ mission: any; record?: any }>;
  now?: () => number;
  priceCheck?: (title: string) => Promise<any>;
  /** Hands a job to the other AIs. Returns the finished chat answer. */
  sendToLounge?: (job: { who?: string; words: string; kind?: string }) => Promise<any>;
};

export type ProposedAction =
  | {
      type: "set_price";
      sku: string;
      title: string;
      from: number;
      to: number;
      summary: string;
      source?: "sold_comp_repair";
    }
  | { type: "open_listing_photo"; sku: string; summary: string }
  | { type: "post_listing"; sku: string; title: string; platforms: string[]; summary: string }
  | {
      type: "store_edit";
      sku: string;
      title: string;
      changes: Record<string, boolean | number | string>;
      summary: string;
    }
  | { type: "set_parcel"; sku: string; title: string; changes: Record<string, number>; summary: string }
  | { type: "set_label_cap"; amountUsd: number; summary: string }
  | { type: "store_request"; requestText: string; summary: string }
  | { type: "daily_social_post"; sku: string; title: string; summary: string }
  | { type: "tiktok_inbox_short"; sku: string; title: string; summary: string }
  | { type: "kdp_book_draft"; kind: string; summary: string }
  | {
      type: "lounge_ebay_post";
      intakeId: string;
      check: string;
      title: string;
      price: string | null;
      category: string | null;
      shipping: string | null;
      summary: string;
    }
  | import("./lounge").LoungeProposal;

export type ToolOutcome = {
  result: unknown;
  action?: ProposedAction;
  actions?: ProposedAction[];
  /** The page a tool points at. Buddy shows it as a button; it never moves Josh by itself. */
  navigate?: string;
  links?: PageLink[];
};

export type PageLink = { label: string; path: string };

export const POST_PLATFORMS = [
  "ebay",
  "etsy",
  "tiktok-shop",
  "whatnot",
  "depop",
  "bonanza",
  "amazon",
  "facebook",
  "instagram",
] as const;
const CHAT_DEFAULT_CROSSPOST = ["whatnot", "etsy", "facebook"] as const;
const ALIASES: Record<string, string> = {
  tiktok: "tiktok-shop",
  "tiktok shop": "tiktok-shop",
  fb: "facebook",
  "facebook marketplace": "facebook",
  ig: "instagram",
};

export const BUDDY_TOOL_NAMES = [
  "lounge_summary",
  "lounge_search",
  "lounge_activity",
  "send_to_lounge",
  "propose_lounge_action",
  "lounge_ebay_preview",
  "ebay_shipping_policy",
  "propose_lounge_ebay_post",
  "inventory_summary",
  "inventory_search",
  "broken_listings",
  "sales_recent",
  "propose_store_request",
  "propose_store_edit",
  "stale_inventory",
  "price_check",
  "bundle_suggestions",
  "shipping_status",
  "set_parcel",
  "propose_daily_photo",
  "propose_daily_short",
  "video_suggestions",
  "weekly_mission",
  "promotion_capabilities",
  "start_book_draft",
  "make_manual_promo_draft",
  "watcher_offers",
  "short_suggestion",
  "morning_money",
  "open_page",
  "propose_price",
  "crosspost_draft",
  "propose_post",
  "set_label_cap",
] as const;

export type BuddyToolName = (typeof BUDDY_TOOL_NAMES)[number];

/**
 * Action routes in pages/api and app/api currently covered by Buddy tools in
 * this registry (executed directly or via /api/buddy/confirm). Extend this map
 * whenever a new Buddy tool is added in Steps 2–7.
 */
export const BUDDY_TOOL_ROUTES: Partial<Record<BuddyToolName, readonly string[]>> = {
  propose_lounge_action: ["/api/intake/decide"],
  lounge_ebay_preview: ["/api/intake/ebay-preview"],
  ebay_shipping_policy: ["/api/intake/ebay-shipping"],
  propose_lounge_ebay_post: ["/api/intake/ebay-post"],
  propose_post: [
    "/api/inventory/post-to-platforms",
    "/api/channels/ebay/create-listing",
    "/api/channels/etsy/create-listing",
    "/api/channels/facebook/create-listing",
    "/api/channels/whatnot/create-listing",
    "/api/channels/bonanza/create-listing",
  ],
  crosspost_draft: [
    "/api/inventory/post-to-platforms",
    "/api/channels/etsy/create-listing",
    "/api/channels/facebook/create-listing",
    "/api/channels/whatnot/create-listing",
  ],
  propose_store_edit: ["/api/my-store"],
  propose_store_request: ["/api/my-store"],
  start_book_draft: ["/api/kdp/book-draft"],
  propose_daily_photo: ["/api/buddy/ads"],
  propose_daily_short: ["/api/social/post-video"],
};

/** Returns a map of action route -> list of Buddy tool names covering it. */
export function coveredActionRoutes(): Record<string, BuddyToolName[]> {
  const byRoute: Record<string, BuddyToolName[]> = {};
  for (const [tool, routes] of Object.entries(BUDDY_TOOL_ROUTES) as [BuddyToolName, readonly string[] | undefined][]) {
    for (const route of routes || []) {
      if (!byRoute[route]) byRoute[route] = [];
      if (!byRoute[route].includes(tool)) byRoute[route].push(tool);
    }
  }
  return byRoute;
}

export const TOOL_HELP = `Tools (reply with JSON {"tool":"name","args":{...}} to use one):
- lounge_summary {} : counts of Buddy Lounge items by stage and status, including items waiting on Josh.
- lounge_search {"query":"item title or name","limit":10} : find a Lounge item by name; returns its exact id, stage, status and price.
- lounge_activity {"limit":25} : read recent Buddy Lounge activity and AI notes (answers "what did the other AIs do today?").
- send_to_lounge {"who":"any builder"} : hand this to the other AIs when Josh wants something you have no tool for, such as building or fixing an app, research, or checking a website. His exact words are sent. Never use it for stock, sales, prices, orders or listings.
- propose_lounge_action {"id":"exact Lounge item id","operation":"approve|reject|move|price","stage":"identify|listing|price|draft","price":12.50} : propose one change to a named Lounge item. Josh must press Confirm; nothing changes before then. Never use this to post a listing.
- lounge_ebay_preview {"id":"exact Lounge item id"} : read-only preview of what eBay will show for one approved Lounge draft (title, price, category, condition, specifics, photos, shipping policy, and any problems eBay would refuse). Creates or posts nothing.
- ebay_shipping_policy {"policyId":"optional eBay shipping policy id"} : with no policyId, reads the saved shipping policy choice and available eBay shipping policies; with a policyId, saves that shipping policy locally for all Lounge drafts (eBay is not changed).
- propose_lounge_ebay_post {"id":"exact Lounge item id"} : dry-run check and prepare ONE Confirm card to put an approved Lounge draft live on eBay only. Never auto-posts, never touches any other site, and never allows blocked items.
- inventory_summary {} : counts of items by stage and total units.
- inventory_search {"query":"words from the title","limit":10} : find items; returns sku, title, price, quantity, status.
- broken_listings {} : find active listings priced $0.01 or less, or with no photos. Propose saved-price updates only from verified sold-comps medians and open the actual eBay listing for photo repair; both require Josh to confirm first.
- open_page {"page":"sourcing"} : show a button for the Sourcing Finder: rising items, source comparisons and the saved buy list. Nothing is purchased.
- sales_recent {"days":7} : orders and money in the last N days.
- propose_store_request {"text":"..."} : propose saving a larger website change request for Lovable's manual queue; user must confirm, and the request is never sent to Lovable.
- propose_store_edit {"query":"ornaments","field":"on_sale|featured|published|price|description","value":true} : find matching real products and propose store changes; each needs a confirmation card before the shared Supabase row changes.
- stale_inventory {"days":30} : find real active stock old enough and not found in recent order records; propose price drops for confirmation. True relisting is not supported by the existing connector, so never create a duplicate listing.
- price_check {"sku":"..."} : look up current real eBay sold comps before listing; reports no data honestly if unavailable.
- bundle_suggestions {"limit":10} : suggest bundles from real slow stock; suggestions only, no listing is created.
- shipping_status {"orderId":"..."} : inspect real orders; labels are bought only from the daily shipping plan approval (Buddy Live), never from chat, so never claim a label or shipment was made.
- set_parcel {"sku":"...","weightLb":1.2,"lengthIn":9,"widthIn":6,"heightIn":4} : save the real package weight and box size for an item so Shippo can price its labels; requires a Confirm card. Ask for these whenever a shipping plan says they are missing.
- propose_daily_photo {} : suggest one real active, published, in-stock item with a photo for a daily Facebook/Instagram post; requires a Confirm card. Pinterest photo pins can post after PINTEREST_ACCESS_TOKEN and PINTEREST_BOARD_ID are configured.
- propose_daily_short {} : suggest a real active, published, in-stock item and prepare a TikTok Inbox Short action; requires a Confirm card and a connected TikTok creator account.
- video_suggestions {} : read the "What sold from video" scoreboard (views, likes and comments from Shelfline joined by tracked link) and plain rules-only suggestions (view rules need 5 posts, sales rules need 5 real sales in a group). Returns the top three videos by views and by sales plus one thing to do next — read those out in plain words.
- weekly_mission {} : read this week's proposed mission (built from real 7-day and 28-day sales, stock, video results, and Shelfline numbers) with each task's real number, sample size, and approval status. Never approves or posts on its own; returns a button to open /mission.
- promotion_capabilities {} : explain which promotion integrations exist; do not claim unsupported scheduling or attribution.
- start_book_draft {"kind":"ornament_checklist|diecast_checklist|reseller_logbook|inventory_tracker"} : prepare a low-content book from observed inventory and wait for confirmation before saving; never upload to KDP.
- make_manual_promo_draft {"sku":"...","target":"collector group|Facebook Marketplace"} : create editable copy from real saved product fields only; never post it.
- watcher_offers {} : explain the connected API's real offer capability; if no eligible marketplace integration exists, say offers cannot be sent.
- short_suggestion {"orderId":"..."} : use a real sold order and current inventory to suggest a similar in-stock product and open the existing Short/video maker; never post it.
- morning_money {} : yesterday's actual sales, orders to ship and one inventory issue to fix, using real data only.
- open_page {"page":"storefronts"} : show Josh a button that opens a page in the app. It does not move him, so never say you opened it. Use it only when a page really helps. Pages: ${PAGE_LIST.map((page: { label: string }) => page.label).join(", ")}.
- propose_price {"sku":"...","price":12.5} : prepare a price change for Josh to confirm.
- crosspost_draft {"sku":"..."} : prepare one live cross-post confirmation for Whatnot, Etsy, and Facebook Marketplace together, using the existing posters. One yes is required; nothing goes live before it.
- propose_post {"sku":"...","platforms":["ebay","depop"]} : prepare a live listing for Josh to confirm. Platforms: ${POST_PLATFORMS.join(", ")}.
- set_label_cap {"amountUsd":40} : propose a daily cap on label spending (0 removes the cap); approvals never buy past it. Requires a Confirm card.
To answer Josh, reply with JSON {"reply":"plain short words"}.`;

export function normalizePlatforms(input: unknown): string[] {
  const list = Array.isArray(input) ? input : typeof input === "string" ? input.split(/[,&]| and /i) : [];
  const out = list
    .map((p) => String(p).trim().toLowerCase())
    .filter(Boolean)
    .map((p) => ALIASES[p] || p);
  return [...new Set(out.filter((p) => (POST_PLATFORMS as readonly string[]).includes(p)))];
}

const num = (v: unknown) => Number(v);
const brief = (p: Product) => ({
  sku: p.sku,
  title: p.title,
  price: num(p.price),
  quantity: p.quantity,
  status: p.status,
});

function orderTotal(o: any): number {
  const direct = [o.order_total, o.total, o.total_amount, o.total_price]
    .map(Number)
    .find((n) => Number.isFinite(n));
  if (direct !== undefined) return direct;
  return (o.order_items || []).reduce(
    (sum: number, i: any) => sum + (Number(i.price || i.unit_price) || 0) * (Number(i.quantity) || 1),
    0,
  );
}

export async function runTool(name: string, args: any, deps: BuddyDeps): Promise<ToolOutcome> {
  const a = args && typeof args === "object" ? args : {};
  if (name === "start_book_draft") {
    const allowed = ["ornament_checklist", "diecast_checklist", "reseller_logbook", "inventory_tracker"];
    if (!allowed.includes(a.kind)) return { result: { error: `Choose one of: ${allowed.join(", ")}.` } };
    return {
      result: {
        note: "I prepared a review-only book draft proposal from current inventory. Nothing has been saved or uploaded yet.",
      },
      action: {
        type: "kdp_book_draft",
        kind: a.kind,
        summary: `Generate a ${a.kind.replace(/_/g, " ")} using current real inventory, then save only as a review draft. Never upload to KDP.`,
      },
    };
  }
  if (name === "lounge_activity") {
    const limit = Math.min(Math.max(Number(a.limit) || 25, 1), 100);
    return { result: await readLoungeActivity({ limit }) };
  }
  if (["lounge_summary", "lounge_search", "propose_lounge_action"].includes(name)) {
    if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
    const items = await deps.listLoungeItems();
    if (name === "lounge_summary") return { result: loungeSummary(items) };
    if (name === "lounge_search") return { result: { items: searchLoungeItems(items, a.query, a.limit) } };
    const item = items.find((entry) => entry.id === String(a.id || "")) || null;
    const proposed = proposeLoungeAction(item, a.operation, { stage: a.stage, price: a.price });
    return proposed.action
      ? {
          result: { ok: true, note: "Waiting for Josh to confirm; no Lounge item changed." },
          action: proposed.action,
        }
      : { result: { error: proposed.error } };
  }
  if (name === "lounge_ebay_preview") {
    if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
    const id = String(a.id || "").trim();
    const item = (await deps.listLoungeItems()).find((entry) => entry.id === id) || null;
    if (!item) return { result: { error: "No such draft. Search the Lounge first." } };
    if (item.status !== "approved") return { result: { error: "Approve this draft first." } };
    const dry = await dryRunEbayDraft(item, deps.ebayReads);
    const preview = previewOf(dry);
    return {
      result: {
        id: item.id,
        alreadyListed: Boolean(item.ebayListing),
        ebayListing: item.ebayListing || null,
        preview,
        note: preview.ready
          ? "Read-only preview of what eBay will show. Nothing has been posted."
          : "Read-only preview of what eBay will show. Fix the listed problems before posting; nothing has been posted.",
      },
    };
  }
  if (name === "ebay_shipping_policy") {
    const wantsSave = Object.prototype.hasOwnProperty.call(a, "policyId") || a.action === "save";
    if (wantsSave) {
      const policyId = String(a.policyId ?? "").trim();
      if (!/^[\w-]{1,64}$/.test(policyId)) {
        return { result: { error: "Pick a shipping policy first." } };
      }
      if (!deps.saveShippingPolicyId) {
        return { result: { error: "Shipping policy settings are not available right now." } };
      }
      try {
        deps.saveShippingPolicyId(policyId);
      } catch {
        return { result: { error: "Could not save your shipping choice. Nothing changed." } };
      }
      return {
        result: {
          ok: true,
          savedPolicyId: policyId,
          note: "Saved this eBay shipping policy for all Lounge drafts. Saved here only; eBay is not changed.",
        },
      };
    }
    if (!deps.getSavedShippingPolicyId) {
      return { result: { error: "Shipping policy settings are not available right now." } };
    }
    let savedPolicyId: string | null = null;
    try {
      savedPolicyId = deps.getSavedShippingPolicyId();
    } catch (err: any) {
      return { result: { error: err?.message || "Could not read your saved shipping choice." } };
    }
    if (!deps.readEbayPolicies) {
      return {
        result: {
          savedPolicyId,
          options: [],
          note: "Read your saved local shipping policy choice. Pass policyId to save one locally; eBay is not changed.",
        },
      };
    }
    try {
      const policies = await deps.readEbayPolicies();
      return {
        result: {
          savedPolicyId,
          activePolicyId: policies?.fulfillment_policy_id || null,
          activePolicyName: policies?.names?.shipping || null,
          saved: policies?.shipping_choice?.why === "saved",
          why: policies?.shipping_choice?.why || null,
          needsWeight: Boolean(policies?.needs_weight),
          options: policies?.shipping_choice?.options || [],
          note: "Read-only lookup. Pass policyId to save one for all Lounge drafts (saved here only; eBay is not changed).",
        },
      };
    } catch (err: any) {
      return {
        result: {
          savedPolicyId,
          options: [],
          warning: `Could not read your eBay shipping policies right now (${err?.message || "no answer"}).`,
          note: "Read your saved local shipping policy choice only; eBay was not changed.",
        },
      };
    }
  }
  if (name === "propose_lounge_ebay_post") {
    if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
    const id = String(a.id || "").trim();
    const item = (await deps.listLoungeItems()).find((entry) => entry.id === id) || null;
    if (!item) return { result: { error: "No such draft. Search the Lounge first." } };
    if (item.ebayListing) {
      return {
        result: {
          alreadyListed: true,
          ebayListing: item.ebayListing,
          note: "This draft is already listed on eBay. Nothing else was posted.",
        },
      };
    }
    if (item.status !== "approved") return { result: { error: "Approve this draft first." } };
    const sku = item.sku || `IN-${item.id.slice(0, 8).toUpperCase()}`;
    if (
      findBlockedListing({
        title: item.draft?.title,
        sku,
        description: item.draft?.description,
        condition: item.draft?.condition,
        metadata: {
          brand: item.draft?.brand,
          category: item.draft?.category,
          card: item.draft?.card,
          specifics: item.draft?.specifics,
        },
      })
    ) {
      return {
        result: {
          ok: false,
          ready: false,
          error: "This item is on your never-list. It can't be posted.",
        },
      };
    }
    const dry = await dryRunEbayDraft(item, deps.ebayReads);
    const preview = previewOf(dry);
    if (!dry.ok || !preview.ready || !preview.check) {
      return {
        result: {
          ok: false,
          ready: false,
          error: preview.problems[0]?.text || "Not posted. Fix the problems listed first.",
          preview,
        },
      };
    }
    const categoryLabel = preview.show.categoryId
      ? `${preview.show.categoryName || "eBay category"} (${preview.show.categoryId})`
      : "eBay";
    const shippingLabel = preview.show.policies?.shipping || "saved shipping policy";
    return {
      result: {
        ok: true,
        id: item.id,
        preview,
        note: "Confirm card shown to Josh. Nothing has been posted yet; it will go live on eBay only after Confirm.",
      },
      action: {
        type: "lounge_ebay_post",
        intakeId: item.id,
        check: preview.check,
        title: preview.show.title,
        price: preview.show.price,
        category: categoryLabel,
        shipping: shippingLabel,
        summary: `Post "${preview.show.title}" live on eBay only at $${preview.show.price} (${categoryLabel}; shipping: ${shippingLabel}). Buyers can buy it right away. It goes to eBay only.`,
      },
    };
  }
  if (name === "broken_listings") {
    const repair = await buildBrokenListingRepairs(await deps.listProducts(), deps.priceCheck);
    return {
      result: {
        summary: repair.summary,
        found: repair.broken.length,
        items: repair.broken,
        note: "Every price or listing action below waits for explicit confirmation.",
      },
      ...(repair.actions.length ? { actions: repair.actions as ProposedAction[] } : {}),
    };
  }
  if (name === "inventory_summary") {
    const items = await deps.listProducts();
    const byStatus: Record<string, number> = {};
    let units = 0;
    for (const p of items) {
      byStatus[p.status || "unknown"] = (byStatus[p.status || "unknown"] || 0) + 1;
      units += Number(p.quantity) || 0;
    }
    return { result: { items: items.length, units, byStatus } };
  }
  if (name === "inventory_search") {
    const words = String(a.query || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const limit = Math.min(Math.max(Number(a.limit) || 10, 1), 25);
    const items = await deps.listProducts();
    const hits = items.filter((p) =>
      words.every((w) => `${p.title || ""} ${p.sku}`.toLowerCase().includes(w)),
    );
    return { result: { found: hits.length, items: hits.slice(0, limit).map(brief) } };
  }
  if (name === "sales_recent" || name === "morning_money") {
    const now = deps.now ? deps.now() : Date.now();
    const days = name === "morning_money" ? 1 : Math.min(Math.max(Number(a.days) || 7, 1), 90);
    const yesterdayStart = new Date(now);
    yesterdayStart.setUTCHours(0, 0, 0, 0);
    yesterdayStart.setUTCDate(yesterdayStart.getUTCDate() - 1);
    const since =
      name === "morning_money" ? yesterdayStart.toISOString() : new Date(now - days * 86400000).toISOString();
    const fetchedOrders = await deps.listOrders(since);
    const orders = fetchedOrders.filter((o) => {
      const t = new Date(o.sold_at || "").getTime();
      return (
        paidOrder(o) &&
        Number.isFinite(t) &&
        t >= new Date(since).getTime() &&
        (name !== "morning_money" || t < new Date(yesterdayStart.getTime() + 86400000).getTime())
      );
    });
    const revenue = orders.reduce((s, o) => s + orderTotal(o), 0);
    if (name === "morning_money") {
      const pending = await deps.listOrders(
        new Date((deps.now ? deps.now() : Date.now()) - 30 * 86400000).toISOString(),
      );
      const ship = pending
        .filter((o) => waitsToShip(o))
        .slice(0, 20)
        .map((o) => ({
          id: o.marketplace_order_id || o.id,
          marketplace: o.marketplace,
          items: (o.order_items || []).map((i: any) => i.title || i.product_title || i.sku).filter(Boolean),
          status: o.fulfillment_status || o.order_status || "unknown",
        }));
      const slow = (await deps.listProducts())
        .filter(
          (p) =>
            p.status === "active" &&
            p.updated_at &&
            Date.now() - new Date(p.updated_at).getTime() >= 30 * 86400000,
        )
        .slice(0, 10)
        .map(brief);
      return {
        result: {
          period: "last 24 hours",
          orders: orders.length,
          revenue: Math.round(revenue * 100) / 100,
          sales: orders
            .slice(0, 10)
            .map((o) => ({ marketplace: o.marketplace, total: orderTotal(o), at: o.sold_at })),
          toShip: ship,
          oneFix: slow[0]
            ? `Review stale listing ${slow[0].title} (${slow[0].sku})`
            : "No 30-day stale active listings found in current inventory.",
          dataNote: "Only orders and stock returned by connected account data are included.",
        },
      };
    }
    return {
      result: {
        days,
        orders: orders.length,
        revenue: Math.round(revenue * 100) / 100,
        recent: orders
          .slice(0, 8)
          .map((o) => ({ marketplace: o.marketplace, total: orderTotal(o), at: o.sold_at })),
      },
    };
  }
  if (name === "make_manual_promo_draft") {
    const item = (await deps.listProducts()).find((p) => p.sku === String(a.sku || ""));
    if (!item) return { result: { error: "No saved item with that SKU." } };
    const target = String(a.target || "collector group").slice(0, 80),
      url = item.slug
        ? `https://jardinsoutpost.pages.dev/product/${encodeURIComponent(item.slug)}`
        : "https://jardinsoutpost.pages.dev";
    const facts = [
      item.condition ? `Condition: ${item.condition}.` : "",
      item.description ? item.description : "",
    ]
      .filter(Boolean)
      .join(" ");
    const nl = String.fromCharCode(10);
    const draft = `${item.title || item.sku}${Number(item.price) > 0 ? ` — $${Number(item.price).toFixed(2)}` : ""}${facts ? `${nl}${facts}` : ""}${nl}More details: ${url}`;
    return {
      result: {
        target,
        draft,
        sourceSku: item.sku,
        note: "Draft only. Review community rules and post it yourself; no platform API was called.",
      },
    };
  }
  if (name === "promotion_capabilities")
    return {
      result: {
        storeFeed: "https://jardinsoutpost.pages.dev/feed.csv",
        googleMerchantCenterApi: false,
        metaFeedBuilder: true,
        metaCatalogAutomaticRefresh: Boolean(
          process.env.FB_ACCESS_TOKEN && process.env.FB_PAGE_ID && process.env.ADS_ORGANIC !== "OFF",
        ),
        facebookInstagramPhotoPosting: true,
        pinterestPhotoPosting: Boolean(process.env.PINTEREST_ACCESS_TOKEN && process.env.PINTEREST_BOARD_ID),
        tiktokInboxUpload: true,
        dailyScheduler: Boolean(process.env.MORNING_RUN_SECRET || process.env.CRON_SECRET),
        saleAttributionCapture: Boolean(process.env.ADS_WEBHOOK_SECRET),
        bookEngine: true,
        tiktokDraftCsv: "/my-store",
        note: "Pinterest photo posting requires Pinterest Business credentials and a board; Google feed registration is manual. Ads uses signed store events and tagged orders. Scheduled daily execution runs through Morning Run.",
      },
    };
  if (name === "propose_daily_photo" || name === "propose_daily_short") {
    const items = (await deps.listProducts()).filter(
      (p) => p.status === "active" && p.published === true && Number(p.quantity) > 0 && p.image_url,
    );
    const item = items.sort(
      (a, b) =>
        Number(Boolean(b.featured)) - Number(Boolean(a.featured)) ||
        new Date(a.updated_at || 0).getTime() - new Date(b.updated_at || 0).getTime(),
    )[0];
    if (!item) return { result: { error: "No active, published, in-stock product with a photo was found." } };
    const action =
      name === "propose_daily_photo"
        ? {
            type: "daily_social_post" as const,
            sku: item.sku,
            title: item.title || item.sku,
            summary: `Post “${item.title || item.sku}” with its real price, photo, store link, and attribution tags to Facebook and Instagram, plus Pinterest when its board credentials are configured.`,
          }
        : {
            type: "tiktok_inbox_short" as const,
            sku: item.sku,
            title: item.title || item.sku,
            summary: `Create a Short for “${item.title || item.sku}” and upload it to your TikTok Inbox as a draft with the store link. Requires your yes; it will not publish to the public feed.`,
          };
    return {
      result: {
        item: {
          sku: item.sku,
          title: item.title,
          price: Number(item.price),
          image_url: item.image_url,
          slug: item.slug,
        },
        note: "Suggested from real active/published inventory. This is an approval proposal, not a scheduled automation.",
      },
      action,
    };
  }
  if (name === "propose_store_request") {
    const requestText = String(a.text || "").trim();
    if (requestText.length < 3 || requestText.length > 2000)
      return { result: { error: "A site request must be 3–2,000 characters." } };
    return {
      result: {
        ok: true,
        note: "The request has not been saved or sent yet. Confirm it to add it to the Lovable request list.",
      },
      action: {
        type: "store_request",
        requestText,
        summary: `Save this website change request for Lovable (not sent): “${requestText.slice(0, 180)}”`,
      },
    };
  }
  if (name === "propose_store_edit") {
    const field = String(a.field || "");
    if (!["on_sale", "featured", "published", "price", "description"].includes(field))
      return {
        result: { error: "Store fields available: on_sale, featured, published, price, description." },
      };
    const query = String(a.query || "")
      .trim()
      .toLowerCase();
    if (query.length < 2) return { result: { error: "Give me the real product name or category to match." } };
    const words = query.split(/\\s+/).filter(Boolean),
      matches = (await deps.listProducts())
        .filter((p) =>
          words.every((w) => `${p.title || ""} ${p.sku} ${p.description || ""}`.toLowerCase().includes(w)),
        )
        .slice(0, 20);
    if (!matches.length)
      return { result: { found: 0, error: "No matching store products found. Nothing changed." } };
    let value: boolean | number | string;
    if (field === "price") {
      value = Number(a.value);
      if (!Number.isFinite(value) || value < 0)
        return { result: { error: "Price must be a real nonnegative number." } };
    } else if (field === "description") {
      value = String(a.value || "");
      if (value.length > 5000) return { result: { error: "Description is too long." } };
    } else value = a.value === true || String(a.value).toLowerCase() === "true" || a.value === 1;
    const actions = matches.map((p) => ({
      type: "store_edit" as const,
      sku: p.sku,
      title: p.title || p.sku,
      changes: { [field]: value },
      summary: `Save ${field.replace("_", " ")} = ${String(value)} for “${p.title || p.sku}” on the live store`,
    }));
    return {
      result: {
        found: matches.length,
        note: "Each matching product requires your confirmation before saving.",
      },
      actions,
    };
  }
  if (name === "stale_inventory") {
    const days = Math.min(Math.max(Number(a.days) || 30, 30), 365);
    const cutoff = (deps.now ? deps.now() : Date.now()) - days * 86400000;
    const soldOrders = await deps.listOrders(new Date(cutoff).toISOString());
    const soldSkus = new Set(
      soldOrders
        .flatMap((o: any) =>
          (o.order_items || []).map((i: any) => String(i.sku || i.product_sku || "").toLowerCase()),
        )
        .filter(Boolean),
    );
    const stale = (await deps.listProducts())
      .filter((p) => {
        const ageFrom = p.created_at || p.listed_at || p.updated_at;
        return (
          p.status === "active" &&
          !soldSkus.has(String(p.sku).toLowerCase()) &&
          ageFrom &&
          Number.isFinite(new Date(ageFrom).getTime()) &&
          new Date(ageFrom).getTime() <= cutoff
        );
      })
      .slice(0, 10);
    const actions: ProposedAction[] = [];
    for (const p of stale) {
      const price = num(p.price);
      if (Number.isFinite(price) && price > 1)
        actions.push({
          type: "set_price",
          sku: p.sku,
          title: p.title || p.sku,
          from: price,
          to: Math.max(0.99, Math.round(price * 0.9 * 100) / 100),
          summary: `Suggest 10% price drop for stale item “${p.title || p.sku}”: $${price.toFixed(2)} → $${Math.max(0.99, Math.round(price * 0.9 * 100) / 100).toFixed(2)}`,
        });
    }
    return {
      result: {
        days,
        found: stale.length,
        items: stale.map(brief),
        note: "Price-drop suggestions require confirmation. A true relist operation is not exposed by the existing channel code, so Buddy will not create a duplicate listing and will say relist is unavailable.",
      },
      ...(actions.length ? { actions } : {}),
    };
  }
  if (name === "price_check") {
    const p = (await deps.listProducts()).find((x) => x.sku === String(a.sku));
    if (!p) return { result: { error: "No item with that SKU. Search inventory first." } };
    if (!deps.priceCheck)
      return {
        result: {
          sku: p.sku,
          title: p.title,
          available: false,
          note: "Live eBay sold-comps lookup is not configured; no price estimate supplied.",
        },
      };
    const result = await deps.priceCheck(p.title || p.sku);
    return {
      result: {
        sku: p.sku,
        title: p.title,
        ...result,
        note: result?.soldCount
          ? "Real returned sold comps; verify item match before using."
          : "No verified eBay sold comps returned. No price invented.",
      },
    };
  }
  if (name === "bundle_suggestions") {
    const products = (await deps.listProducts())
      .filter((p) => p.status === "active" && Number(p.quantity) > 0)
      .sort((a, b) => new Date(a.updated_at || 0).getTime() - new Date(b.updated_at || 0).getTime())
      .slice(0, Math.min(20, Math.max(1, Number(a.limit) || 10)));
    const suggestions =
      products.length < 2
        ? []
        : Array.from({ length: Math.min(5, Math.floor(products.length / 2)) }, (_, i) => {
            const left = products[i * 2],
              right = products[i * 2 + 1];
            return {
              items: [
                { sku: left.sku, title: left.title, price: num(left.price) },
                { sku: right.sku, title: right.title, price: num(right.price) },
              ],
              combinedAskingPrice: Math.round((num(left.price) + num(right.price)) * 100) / 100,
              note: "Both are real active listings with the oldest update dates in this sample. Confirm they make sense together and check combined shipping; no compatibility inferred.",
            };
          });
    return {
      result: {
        suggestions,
        note: suggestions.length
          ? "Suggestions are based on real active stock, not compatibility claims. No bundle listing was created."
          : "Not enough active stock for a bundle suggestion.",
      },
    };
  }
  if (name === "shipping_status") {
    const orders = await deps.listOrders(
      new Date((deps.now ? deps.now() : Date.now()) - 90 * 86400000).toISOString(),
    );
    const order = orders.find((o) => String(o.marketplace_order_id || o.id) === String(a.orderId || ""));
    return {
      result: order
        ? {
            order: {
              id: order.marketplace_order_id || order.id,
              marketplace: order.marketplace,
              status: order.fulfillment_status || order.order_status || "unknown",
              tracking: order.tracking_number || null,
            },
            labelPurchaseAvailable: false,
            note: "Labels are bought only from the daily shipping plan approval (Buddy Live), which uses Shippo and the owner's tap. This chat tool bought nothing and changed no shipment status.",
          }
        : { error: "Order not found in the connected order records." },
    };
  }
  if (name === "set_parcel") {
    const sku = String(a.sku || "");
    const item = (await deps.listProducts()).find((p) => p.sku === sku);
    if (!item) return { result: { error: "No saved item with that SKU. Search inventory first." } };
    const changes: Record<string, number> = {};
    const grab = (key: string, low: number, high: number, column: string, unit: string) => {
      if (a[key] == null) return;
      const n = Number(a[key]);
      if (!Number.isFinite(n) || n < low || n > high)
        throw new Error(`${unit} must be between ${low} and ${high}.`);
      changes[column] = Math.round(n * 100) / 100;
    };
    try {
      grab("weightLb", 0.01, 150, "weight_lb", "Weight");
      grab("lengthIn", 0.25, 108, "length_in", "Length");
      grab("widthIn", 0.25, 108, "width_in", "Width");
      grab("heightIn", 0.25, 108, "height_in", "Height");
    } catch (error: any) {
      return { result: { error: error?.message || "Unusable parcel numbers." } };
    }
    if (!Object.keys(changes).length)
      return { result: { error: "Give a weight in pounds and the box size in inches; Shippo needs both." } };
    const shown = Object.entries(changes)
      .map(([column, value]) => `${column}=${value}`)
      .join(", ");
    return {
      result: { sku, changes, note: "Nothing saved yet — Josh must confirm the card." },
      action: {
        type: "set_parcel",
        sku,
        title: item.title || sku,
        changes,
        summary: `Save the real parcel (${shown}) for “${item.title || sku}” so Shippo can price its labels.`,
      },
    };
  }
  if (name === "set_label_cap") {
    const amount = Number(a.amountUsd);
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000)
      return { result: { error: "The cap must be between 0 and 10000 dollars (0 removes the cap)." } };
    const capped = Math.round(amount * 100) / 100;
    return {
      result: { amountUsd: capped, note: "Nothing saved yet — Josh must confirm the card." },
      action: {
        type: "set_label_cap",
        amountUsd: capped,
        summary:
          capped > 0
            ? `Cap today's label spending at $${capped.toFixed(2)}; approvals stop before passing it. Nothing is bought without the owner's yes.`
            : "Remove the daily label spending cap.",
      },
    };
  }
  if (name === "watcher_offers")
    return {
      result: {
        available: false,
        note: "No watcher-offer API action is wired in the connected marketplace code, so Buddy cannot send an offer. No offers were sent.",
      },
    };
  if (name === "short_suggestion") {
    const orders = await deps.listOrders(
      new Date((deps.now ? deps.now() : Date.now()) - 14 * 86400000).toISOString(),
    );
    const sold = orders.find((o) => String(o.marketplace_order_id || o.id) === String(a.orderId || ""));
    if (!sold) return { result: { error: "That recent sale was not found in real order data." } };
    const names = (sold.order_items || [])
      .map((i: any) => String(i.title || i.product_title || i.sku || "").toLowerCase())
      .filter(Boolean);
    const tokens = new Set(
      names.flatMap((n: string) => n.split(/[^a-z0-9]+/).filter((w: string) => w.length > 3)),
    );
    const stock = (await deps.listProducts()).filter((p) => p.status === "active" && Number(p.quantity) > 0);
    const similar = stock
      .map((p) => {
        const words = String(p.title || "")
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w: string) => w.length > 3);
        return { p, score: words.filter((w: string) => tokens.has(w)).length };
      })
      .filter((x) => x.score > 0)
      .sort((x, y) => y.score - x.score)[0]?.p;
    return {
      result: similar
        ? {
            soldItem: names[0],
            suggestion: { sku: similar.sku, title: similar.title, price: num(similar.price) },
            maker: "existing /social video makers",
            suggestedPath: `/social?sku=${encodeURIComponent(similar.sku)}&format=short`,
            note: "Offer to create a private Short draft from this real in-stock similar item. Nothing is generated or posted automatically.",
          }
        : {
            soldItem: names[0] || null,
            suggestion: null,
            note: "No clearly similar in-stock item was found from real title words; Buddy will not guess.",
          },
    };
  }
  if (name === "propose_price") {
    const price = num(a.price);
    if (!Number.isFinite(price) || price <= 0)
      return { result: { error: "The price must be a number above 0." } };
    const p = (await deps.listProducts()).find((x) => x.sku === String(a.sku));
    if (!p) return { result: { error: "No item with that sku. Search first." } };
    const to = Math.round(price * 100) / 100;
    return {
      result: { ok: true, note: "Confirm card shown to Josh." },
      action: {
        type: "set_price",
        sku: p.sku,
        title: p.title || p.sku,
        from: num(p.price),
        to,
        summary: `Change the price of "${p.title || p.sku}" from $${num(p.price).toFixed(2)} to $${to.toFixed(2)}`,
      },
    };
  }
  if (name === "crosspost_draft") {
    const p = (await deps.listProducts()).find((x) => x.sku === String(a.sku));
    if (!p) return { result: { error: "No saved item with that SKU. Search for the saved draft first." } };
    const platforms = ["whatnot", "etsy", "facebook"];
    return {
      result: {
        ok: true,
        note: "One confirmation card will post to all three only after explicit approval.",
      },
      action: {
        type: "post_listing",
        sku: p.sku,
        title: p.title || p.sku,
        platforms,
        summary: `Cross-post “${p.title || p.sku}” to Whatnot, Etsy, and Facebook Marketplace (one confirmation)`,
      },
    };
  }
  if (name === "propose_post") {
    const platforms = normalizePlatforms(a.platforms);
    if (!platforms.length) return { result: { error: `Pick platforms from: ${POST_PLATFORMS.join(", ")}` } };
    const p = (await deps.listProducts()).find((x) => x.sku === String(a.sku));
    if (!p) return { result: { error: "No item with that sku. Search first." } };
    return {
      result: { ok: true, note: "Confirm card shown to Josh." },
      action: {
        type: "post_listing",
        sku: p.sku,
        title: p.title || p.sku,
        platforms,
        summary: `List "${p.title || p.sku}" live on ${platforms.join(", ")}`,
      },
    };
  }
  if (name === "video_suggestions") {
    const nowMs = deps.now ? deps.now() : Date.now();
    const sinceIso = new Date(nowMs - 90 * 86400000).toISOString();
    const [drafts, links, orders, stats] = await Promise.all([
      deps.listVideoDrafts ? deps.listVideoDrafts() : Promise.resolve([]),
      deps.listVideoLinks ? deps.listVideoLinks() : Promise.resolve([]),
      deps.listOrders(sinceIso).catch(() => []),
      deps.listShelflineStats ? deps.listShelflineStats().catch(() => []) : Promise.resolve([]),
    ]);
    const scoreboard = buildVideoScoreboard({ drafts, orders, links, stats, now: new Date(nowMs) });
    const analysis = analyzeVideoScoreboard(scoreboard);

    // Top three videos by views and by sales, plus the one thing to do next.
    const withViews = scoreboard.videos.filter((v: any) => typeof v.views === "number" && v.views > 0);
    const topByViews = withViews.slice(0, 3).map((v: any) => ({
      title: v.title,
      channel: v.channel,
      views: v.views,
      likes: v.likes,
      comments: v.comments,
      salesCount: v.salesCount,
      revenue: v.revenue,
    }));
    const topBySales = scoreboard.videos
      .filter((v: any) => v.salesCount > 0)
      .sort((a: any, b: any) => b.revenue - a.revenue || b.salesCount - a.salesCount)
      .slice(0, 3)
      .map((v: any) => ({ title: v.title, channel: v.channel, salesCount: v.salesCount, revenue: v.revenue, views: typeof v.views === "number" ? v.views : null }));

    let nextAction: string;
    if (analysis.suggestions.length) {
      nextAction = analysis.suggestions[0].text;
    } else if (!scoreboard.videos.length) {
      nextAction = "No videos yet — create a video draft and post one.";
    } else if (!withViews.length) {
      nextAction = "No views counted yet — connect Shelfline (SHELFLINE_URL and SHELFLINE_KEY) so views, likes and comments show up next to sales.";
    } else {
      nextAction = `Keep posting — ${scoreboard.videos.length} videos so far; a group needs 5 sales before a pattern is said out loud.`;
    }

    const parts: string[] = [];
    if (topByViews.length) {
      parts.push(`Top 3 by views: ${topByViews.map((v: any, i: number) => `${i + 1}) ${v.title} — ${v.views.toLocaleString()} views`).join("; ")}.`);
    }
    if (topBySales.length) {
      parts.push(`Top 3 by sales: ${topBySales.map((v: any, i: number) => `${i + 1}) ${v.title} — ${v.salesCount} sale${v.salesCount === 1 ? "" : "s"} ($${Number(v.revenue).toFixed(2)})`).join("; ")}.`);
    }
    if (!topByViews.length && !topBySales.length) {
      parts.push("No video stats yet.");
    }
    parts.push(`One thing to do next: ${nextAction}`);

    return {
      result: {
        enoughData: analysis.enoughData,
        minGroupSales: analysis.minGroupSales,
        suggestions: analysis.suggestions.map((s: any) => s.text),
        topByViews,
        topBySales,
        nextAction,
        summary: parts.join(" "),
        highlights: scoreboard.highlights,
        totals: scoreboard.totals,
      },
      links: [{ label: "Open What sold from video", path: "/video-scoreboard" }],
    };
  }
  if (name === "weekly_mission") {
    let mission: any;
    let record: any = null;
    if (deps.getWeeklyMission) {
      const loaded = await deps.getWeeklyMission();
      mission = loaded?.mission || loaded;
      record = loaded?.record || null;
    } else {
      const nowMs = deps.now ? deps.now() : Date.now();
      const sinceIso = new Date(nowMs - 28 * 86400000).toISOString();
      const [products, orders, drafts, links, stats] = await Promise.all([
        deps.listProducts().catch(() => []),
        deps.listOrders(sinceIso).catch(() => []),
        deps.listVideoDrafts ? deps.listVideoDrafts().catch(() => []) : Promise.resolve([]),
        deps.listVideoLinks ? deps.listVideoLinks().catch(() => []) : Promise.resolve([]),
        deps.listShelflineStats ? deps.listShelflineStats().catch(() => []) : Promise.resolve([]),
      ]);
      mission = buildWeeklyMission({
        sales: orders,
        products,
        videoDrafts: drafts,
        videoLinks: links,
        shelflineStats: stats,
        shelflineConfigured: Array.isArray(stats) && stats.length > 0,
        now: new Date(nowMs),
      });
    }
    const status = record?.status || "pending";
    const taskLines = (mission?.tasks || []).map(
      (t: any, i: number) =>
        `${i + 1}) ${t.title} — ${t.justification} (sample size: ${t.sampleSize})`
    );
    const summary = [
      `This week's mission (${mission?.weekStart || "this week"}): ${mission?.title || "Weekly Mission"}`,
      `Status: ${status}.`,
      ...taskLines,
      "Open /mission to review and tap Approve. Nothing lists or posts without your Approve.",
    ].join("\n");
    return {
      result: {
        weekStart: mission?.weekStart || null,
        title: mission?.title || null,
        summary,
        status,
        fallbackUsed: Boolean(mission?.fallbackUsed),
        tasks: (mission?.tasks || []).map((t: any) => ({
          title: t.title,
          justification: t.justification,
          realNumber: t.realNumber,
          sampleSize: t.sampleSize,
          enoughData: t.enoughData,
        })),
      },
      links: [{ label: "Open Weekly Mission", path: "/mission" }],
    };
  }
  if (name === "open_page") {
    const page = resolvePage(String(a.page || ""));
    if (!page)
      return {
        result: { error: "There is no page with that name. Josh is shown buttons for the pages that exist." },
        links: commonLinks(),
      };
    return {
      result: { ok: true, note: `A button that opens ${page.label} is shown to Josh. He has not been moved.` },
      navigate: page.path,
      links: [link(page)],
    };
  }
  return { result: { error: `Unknown tool ${String(name).slice(0, 40)}` } };
}
