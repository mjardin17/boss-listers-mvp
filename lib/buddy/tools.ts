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

import { cleanPhotoUrls, MAX_PHOTOS_PER_ITEM, type IntakeItem } from "../intake/store";
import type { GroupDraft } from "../intake/groupDrafts";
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
const { stockStage, missingForApproval, editableFields, canBringBack, photoChanges, MAX_PHOTOS } = require("../stockList");
const { prepareDraft } = require("../variationDrafts");

const ALLOWED_PHOTO_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const PHOTO_DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const MAX_UPLOAD_PHOTO_BYTES = 8 * 1024 * 1024;
const NON_OWNER_PRICE_SOURCES = new Set(["comp", "comps", "match", "suggested", "suggestion", "ai", "auto"]);

function isBlockedItem(item: Record<string, any> | null | undefined): boolean {
  if (!item) return false;
  return Boolean(findBlockedListing(item));
}

function isBlockedIntake(item: IntakeItem, override: Record<string, any> = {}): boolean {
  return isBlockedItem({
    title: override.title ?? item.draft?.title,
    sku: item.sku || item.id,
    description: override.description ?? item.draft?.description,
    condition: override.condition ?? item.draft?.condition,
    metadata: {
      brand: override.brand ?? item.draft?.brand,
      category: override.category ?? item.draft?.category,
      card: item.draft?.card,
      specifics: override.specifics ?? item.draft?.specifics,
    },
  });
}

function validatePhotoPayload(input: {
  photoDataUrl?: unknown;
  imageBase64?: unknown;
  imageMediaType?: unknown;
  imageFilename?: unknown;
}): { ok: true; photoDataUrl?: string; imageBase64?: string; imageMediaType?: string; imageFilename?: string } | { ok: false; error: string } {
  const rawDataUrl = typeof input.photoDataUrl === "string" ? input.photoDataUrl.trim() : "";
  if (rawDataUrl) {
    const match = PHOTO_DATA_URL_RE.exec(rawDataUrl);
    if (!match) return { ok: false, error: "Photo must be a JPEG, PNG or WebP image." };
    const buf = Buffer.from(match[2], "base64");
    if (!buf.length || buf.length > MAX_UPLOAD_PHOTO_BYTES) {
      return { ok: false, error: "Photo is too large (8 MB at most)." };
    }
    return {
      ok: true,
      photoDataUrl: rawDataUrl,
      imageMediaType: match[1],
      imageFilename: String(input.imageFilename || "photo.jpg").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80),
    };
  }
  const rawBase64 = typeof input.imageBase64 === "string" ? input.imageBase64.trim() : "";
  if (rawBase64) {
    const mediaType = String(input.imageMediaType || "image/jpeg").toLowerCase();
    if (!ALLOWED_PHOTO_MIMES.has(mediaType)) {
      return { ok: false, error: "Photo must be a JPEG, PNG or WebP." };
    }
    const cleanB64 = rawBase64.includes(",") ? rawBase64.split(",")[1] : rawBase64;
    if (!cleanB64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanB64)) {
      return { ok: false, error: "imageBase64 is not valid base64." };
    }
    const buf = Buffer.from(cleanB64, "base64");
    if (!buf.length || buf.length > MAX_UPLOAD_PHOTO_BYTES) {
      return { ok: false, error: "Photo is empty or exceeds 8 MB." };
    }
    const normalizedMime = mediaType === "image/jpg" ? "image/jpeg" : mediaType;
    return {
      ok: true,
      imageBase64: cleanB64,
      imageMediaType: normalizedMime,
      imageFilename: String(input.imageFilename || "photo.jpg").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80),
    };
  }
  return { ok: true };
}

function cleanSpecificsMap(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 40)) {
    const key = String(k || "").trim().slice(0, 60);
    const val = String(v ?? "").trim().slice(0, 200);
    if (key && val) out[key] = val;
  }
  return Object.keys(out).length ? out : null;
}

function rejectedNonOwnerPrice(priceSource: unknown): string | null {
  const src = String(priceSource || "").trim().toLowerCase();
  if (src && NON_OWNER_PRICE_SOURCES.has(src)) {
    return "Prices are suggestions only — I never set a price from comps, matches, or guesses. Ask Joshua for his exact price first.";
  }
  return null;
}

export type BuddyDeps = {
  listProducts: () => Promise<Product[]>;
  listOrders: (sinceIso: string) => Promise<any[]>;
  listLoungeItems?: () => Promise<IntakeItem[]>;
  listGroupDrafts?: () => Promise<GroupDraft[]>;
  listVariationDrafts?: () => Promise<any[]>;
  loadVariationDraft?: (parentSku: string) => Promise<any | null>;
  findEbayMatches?: (query: string) => Promise<any[]>;
  fetchEbayItemSetup?: (itemId: string) => Promise<any | null>;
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
  | {
      type: "add_draft_photos";
      target: "stock" | "lounge_draft" | "intake_new" | "intake_bulk";
      sku?: string;
      intakeId?: string;
      title?: string;
      photoUrls?: string[];
      photoSets?: Array<{ photoUrls: string[] }>;
      photoDataUrl?: string;
      imageBase64?: string;
      imageMediaType?: string;
      imageFilename?: string;
      replace?: boolean;
      summary: string;
    }
  | {
      type: "draft_edit";
      target: "stock" | "lounge";
      sku?: string;
      intakeId?: string;
      title?: string;
      fields?: Record<string, unknown>;
      matchItemId?: string;
      match?: { title?: string; category?: string; categoryId?: string; url?: string };
      summary: string;
    }
  | {
      type: "combine_lounge_group";
      intakeIds: string[];
      titles: string[];
      title?: string;
      summary: string;
    }
  | {
      type: "save_variation_draft";
      parent: {
        sku?: string;
        title: string;
        description?: string;
        condition?: string;
        category_id?: string | null;
        category?: string | null;
      };
      variations: Array<{
        sku?: string;
        name: string;
        price?: number | string | null;
        quantity?: number;
        image_urls?: string[];
        condition?: string | null;
        description?: string | null;
        attributes?: Record<string, string> | null;
        active?: boolean;
      }>;
      buying?: { multiPick?: boolean; bundles?: number[]; lotSwitch?: boolean };
      sourceSkus?: string[];
      summary: string;
    }
  | {
      type: "group_draft_edit";
      target: "group_draft" | "variation_draft";
      operation: "editTitle" | "removeVariation" | "splitToSolo" | "editPrice" | "editLocation" | "deleteVariationDraft";
      groupId?: string;
      groupKey?: string;
      itemId?: string;
      parentSku?: string;
      title?: string;
      price?: number | null;
      location?: string | null;
      summary: string;
    }
  | {
      type: "approve_draft";
      target: "stock" | "group_draft";
      operation: "approve" | "unapprove" | "archive" | "restore";
      sku?: string;
      groupId?: string;
      title: string;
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
  "propose_add_draft_photos",
  "draft_ebay_matches",
  "propose_draft_edit",
  "variation_drafts_list",
  "propose_group_variation",
  "propose_variation_draft_edit",
  "propose_approve_draft",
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
  propose_add_draft_photos: ["/api/intake", "/api/intake/bulk", "/api/uploads/image", "/api/stock"],
  draft_ebay_matches: ["/api/intake/matches"],
  propose_draft_edit: ["/api/stock", "/api/intake/matches"],
  variation_drafts_list: ["/api/intake/group-drafts", "/api/listings/variation-drafts"],
  propose_group_variation: ["/api/intake/combine", "/api/listings/variation-drafts"],
  propose_variation_draft_edit: ["/api/intake/group-drafts", "/api/listings/variation-drafts"],
  propose_approve_draft: ["/api/stock", "/api/intake/group-drafts", "/api/intake/decide"],
  propose_price: ["/api/stock"],
  set_parcel: ["/api/stock"],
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
- propose_add_draft_photos {"sku":"optional stock sku","intakeId":"optional Lounge draft id","photos":["https://..."],"photoSets":[{"photos":["https://..."]}],"photoDataUrl":"optional data:image/...","replace":false} : propose adding/uploading photos to a stock draft, adding photos to a Lounge draft, or queuing one/bulk photo sets into Lounge intake. Always waits for a Confirm card; nothing uploads or saves before Confirm.
- draft_ebay_matches {"id":"optional Lounge draft id","sku":"optional stock sku","query":"optional search words"} : read-only lookup of live eBay listings matching a draft (title, category, condition, seller, and asking price as a suggestion only). Never changes a draft or sets a price.
- propose_draft_edit {"sku":"optional stock sku","intakeId":"optional Lounge draft id","title":"...","price":12.50,"condition":"...","brand":"...","category":"...","description":"...","location":"...","quantity":1,"cost":5,"specifics":{"Brand":"Hot Wheels"},"matchItemId":"optional eBay itemId to copy setup only"} : propose editing title, specifics, condition, or Joshua's explicitly given price on a draft, or copying setup (title/category/condition/specifics, never photos/description/price) from an eBay match. Prices are suggest-never-set unless Joshua gave the exact number. Always waits for a Confirm card.
- variation_drafts_list {"parentSku":"optional stock variation parent_sku","groupId":"optional Lounge group draft id"} : read-only view of Lounge variation group drafts and saved stock variation listing drafts. Never groups or changes anything.
- propose_group_variation {"intakeIds":["id1","id2"],"skus":["SKU1","SKU2"],"title":"optional group title","variations":[{"name":"...","quantity":1,"price":null}]} : group ONLY the specific items Joshua explicitly named (at least 2) into ONE private variation listing draft. Never auto-groups. Prices stay suggestions unless Joshua gave exact numbers. Always waits for a Confirm card and never posts live.
- propose_variation_draft_edit {"groupId":"optional Lounge group id","groupKey":"optional group key","parentSku":"optional variation parent_sku","operation":"editTitle|removeVariation|splitToSolo|editPrice|editLocation|deleteVariationDraft","itemId":"optional variation item id","title":"...","price":null,"location":"..."} : propose editing a Lounge group draft (title, remove/split option, suggested price, location) or deleting an unpublished variation draft. Always waits for a Confirm card; never posts live.
- propose_approve_draft {"sku":"optional stock sku","groupId":"optional Lounge group id","intakeId":"optional Lounge item id","operation":"approve|unapprove|archive|restore"} : propose approving (or unapproving/archiving/restoring) a stock draft, Lounge group draft, or Lounge solo draft. Marks private draft status only — never posts live, always waits for a Confirm card, and blocks forbidden items.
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
  if (name === "propose_add_draft_photos") {
    const sku = String(a.sku || "").trim();
    const intakeId = String(a.intakeId || a.id || "").trim();
    if (sku && intakeId) {
      return { result: { error: "Pick either a stock SKU or a Lounge draft id, not both." } };
    }
    const uploadCheck = validatePhotoPayload({
      photoDataUrl: a.photoDataUrl || a.photo,
      imageBase64: a.imageBase64,
      imageMediaType: a.imageMediaType,
      imageFilename: a.imageFilename,
    });
    if (!uploadCheck.ok) return { result: { error: uploadCheck.error } };
    const hasUpload = Boolean(uploadCheck.photoDataUrl || uploadCheck.imageBase64);
    const rawUrls = a.photos ?? (a.photoUrl ? [a.photoUrl] : a.photoUrls ?? []);
    const cleanUrls = cleanPhotoUrls(Array.isArray(rawUrls) ? rawUrls : [rawUrls]);

    // Case 1: Bulk photo sets into Lounge intake (/api/intake/bulk)
    if (Array.isArray(a.photoSets) && a.photoSets.length) {
      if (sku || intakeId) {
        return { result: { error: "photoSets queues new Lounge items; omit sku and intakeId." } };
      }
      const cleanedSets = a.photoSets
        .map((set: any) => ({ photoUrls: cleanPhotoUrls(set?.photos || set?.photoUrls || []) }))
        .filter((set: { photoUrls: string[] }) => set.photoUrls.length > 0);
      if (!cleanedSets.length) {
        return { result: { error: "Send photoSets with at least one valid https photo URL per item." } };
      }
      const totalPhotos = cleanedSets.reduce((sum: number, s: { photoUrls: string[] }) => sum + s.photoUrls.length, 0);
      return {
        result: {
          ok: true,
          target: "intake_bulk",
          items: cleanedSets.length,
          photos: totalPhotos,
          note: "Waiting for Josh to confirm. Nothing has been uploaded or added to the Lounge yet.",
        },
        action: {
          type: "add_draft_photos",
          target: "intake_bulk",
          photoSets: cleanedSets,
          summary: `Add ${cleanedSets.length} photo item${cleanedSets.length === 1 ? "" : "s"} (${totalPhotos} photo${totalPhotos === 1 ? "" : "s"}) to the Buddy Lounge queue. Nothing goes live.`,
        },
      };
    }

    if (!hasUpload && !cleanUrls.length) {
      return { result: { error: "Give at least one https photo URL or a JPEG/PNG/WebP image under 8 MB." } };
    }

    // Case 2: Add/replace photo on an existing stock draft (/api/stock photo action + /api/uploads/image)
    if (sku) {
      const item = (await deps.listProducts()).find((p) => p.sku === sku);
      if (!item) return { result: { error: "No saved stock item with that SKU. Search inventory first." } };
      if (isBlockedItem(item)) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      const stage = stockStage(item);
      if (stage === "listed" || stage === "sold") {
        return { result: { error: "The photo of a listed or sold item is managed on its selling site." } };
      }
      const replace = a.replace === true;
      const incomingCount = (hasUpload ? 1 : 0) + cleanUrls.length;
      const existingCount = Array.isArray((item as any).image_urls) && (item as any).image_urls.length
        ? (item as any).image_urls.filter(Boolean).length
        : item.image_url
          ? 1
          : 0;
      const finalCount = replace ? Math.max(existingCount, 1) + Math.max(0, incomingCount - 1) : existingCount + incomingCount;
      if (finalCount > MAX_PHOTOS) {
        return { result: { error: `An item can have up to ${MAX_PHOTOS} photos.` } };
      }
      if (!hasUpload && cleanUrls.length) {
        const previewCheck = photoChanges(item, cleanUrls[0], { replace });
        if (!previewCheck.ok) return { result: { error: previewCheck.error } };
      }
      const label = item.title || item.sku;
      return {
        result: {
          ok: true,
          target: "stock",
          sku: item.sku,
          incomingCount,
          replace,
          note: "Waiting for Josh to confirm. Nothing has been uploaded or saved yet.",
        },
        action: {
          type: "add_draft_photos",
          target: "stock",
          sku: item.sku,
          title: label,
          ...(cleanUrls.length ? { photoUrls: cleanUrls } : {}),
          ...(uploadCheck.photoDataUrl ? { photoDataUrl: uploadCheck.photoDataUrl } : {}),
          ...(uploadCheck.imageBase64 ? { imageBase64: uploadCheck.imageBase64 } : {}),
          ...(uploadCheck.imageMediaType ? { imageMediaType: uploadCheck.imageMediaType } : {}),
          ...(uploadCheck.imageFilename ? { imageFilename: uploadCheck.imageFilename } : {}),
          replace,
          summary: `${replace ? "Replace the main photo on" : `Add ${incomingCount} photo${incomingCount === 1 ? "" : "s"} to`} stock draft “${label}” (${item.sku}). Private draft only; nothing goes live.`,
        },
      };
    }

    // Case 3: Add photo(s) to an existing Lounge draft
    if (intakeId) {
      if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
      const item = (await deps.listLoungeItems()).find((entry) => entry.id === intakeId) || null;
      if (!item) return { result: { error: "No such Lounge draft. Search the Lounge first." } };
      if (item.ebayListing) return { result: { error: "This Lounge draft is already listed on eBay." } };
      if (item.status === "rejected") return { result: { error: "This Lounge draft was rejected." } };
      if (isBlockedIntake(item)) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      const incomingCount = (hasUpload ? 1 : 0) + cleanUrls.length;
      if (item.photos.length + incomingCount > MAX_PHOTOS_PER_ITEM) {
        return { result: { error: `A Lounge draft can hold up to ${MAX_PHOTOS_PER_ITEM} photos (currently ${item.photos.length}).` } };
      }
      const label = item.draft?.title || item.id;
      return {
        result: {
          ok: true,
          target: "lounge_draft",
          intakeId: item.id,
          incomingCount,
          note: "Waiting for Josh to confirm. Nothing has been uploaded or saved yet.",
        },
        action: {
          type: "add_draft_photos",
          target: "lounge_draft",
          intakeId: item.id,
          title: label,
          ...(cleanUrls.length ? { photoUrls: cleanUrls } : {}),
          ...(uploadCheck.photoDataUrl ? { photoDataUrl: uploadCheck.photoDataUrl } : {}),
          ...(uploadCheck.imageBase64 ? { imageBase64: uploadCheck.imageBase64 } : {}),
          ...(uploadCheck.imageMediaType ? { imageMediaType: uploadCheck.imageMediaType } : {}),
          ...(uploadCheck.imageFilename ? { imageFilename: uploadCheck.imageFilename } : {}),
          summary: `Add ${incomingCount} photo${incomingCount === 1 ? "" : "s"} to Lounge draft “${label}”. Private draft only; nothing goes live.`,
        },
      };
    }

    // Case 4: Queue one new photo item into Buddy Lounge intake (/api/intake + /api/uploads/image)
    const incomingCount = (hasUpload ? 1 : 0) + cleanUrls.length;
    if (incomingCount > MAX_PHOTOS_PER_ITEM) {
      return { result: { error: `One Lounge item can hold up to ${MAX_PHOTOS_PER_ITEM} photos.` } };
    }
    return {
      result: {
        ok: true,
        target: "intake_new",
        incomingCount,
        note: "Waiting for Josh to confirm. Nothing has been uploaded or added to the Lounge yet.",
      },
      action: {
        type: "add_draft_photos",
        target: "intake_new",
        ...(cleanUrls.length ? { photoUrls: cleanUrls } : {}),
        ...(uploadCheck.photoDataUrl ? { photoDataUrl: uploadCheck.photoDataUrl } : {}),
        ...(uploadCheck.imageBase64 ? { imageBase64: uploadCheck.imageBase64 } : {}),
        ...(uploadCheck.imageMediaType ? { imageMediaType: uploadCheck.imageMediaType } : {}),
        ...(uploadCheck.imageFilename ? { imageFilename: uploadCheck.imageFilename } : {}),
        summary: `Add 1 new item (${incomingCount} photo${incomingCount === 1 ? "" : "s"}) to the Buddy Lounge intake queue. Private draft only; nothing goes live.`,
      },
    };
  }
  if (name === "draft_ebay_matches") {
    const id = String(a.id || a.intakeId || "").trim();
    const sku = String(a.sku || "").trim();
    let query = String(a.query || "").trim();
    if (!query && id) {
      if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
      const item = (await deps.listLoungeItems()).find((entry) => entry.id === id) || null;
      if (!item) return { result: { error: "No such Lounge draft. Search the Lounge first." } };
      query = String(item.draft?.title || "").trim();
    } else if (!query && sku) {
      const item = (await deps.listProducts()).find((p) => p.sku === sku) || null;
      if (!item) return { result: { error: "No saved stock item with that SKU." } };
      query = String(item.title || "").trim();
    }
    if (query.length < 3) {
      return { result: { error: "Give a draft id, SKU, or at least 3 search characters." } };
    }
    if (!deps.findEbayMatches) {
      return { result: { query, matches: [], available: false, note: "eBay listing match lookup is not configured." } };
    }
    const rawMatches = await deps.findEbayMatches(query);
    const matches = (Array.isArray(rawMatches) ? rawMatches : []).slice(0, 10).map((m: any) => ({
      itemId: m.itemId,
      title: m.title,
      askingPriceSuggestion: m.price ?? null,
      seller: m.seller || "",
      condition: m.condition || "",
      category: m.category || "",
      categoryId: m.categoryId || "",
      url: m.url || "",
    }));
    return {
      result: {
        query,
        found: matches.length,
        matches,
        note: "Read-only eBay matches. Asking prices are suggestions only and are never auto-set on a draft. Use propose_draft_edit with matchItemId to copy setup fields (title, category, condition, specifics — never photos, description, or price).",
      },
    };
  }
  if (name === "propose_draft_edit") {
    const sku = String(a.sku || "").trim();
    const intakeId = String(a.intakeId || a.id || "").trim();
    if (!sku && !intakeId) {
      return { result: { error: "Give either a stock SKU or a Lounge draft id to edit." } };
    }
    if (sku && intakeId) {
      return { result: { error: "Pick either a stock SKU or a Lounge draft id, not both." } };
    }
    const priceSourceErr = rejectedNonOwnerPrice(a.priceSource);
    if (priceSourceErr) return { result: { error: priceSourceErr } };

    // Target 1: Stock draft edit (/api/stock action: "update")
    if (sku) {
      const item = (await deps.listProducts()).find((p) => p.sku === sku);
      if (!item) return { result: { error: "No saved stock item with that SKU. Search inventory first." } };
      const rawFields = a.fields && typeof a.fields === "object" && !Array.isArray(a.fields) ? a.fields : a;
      const picked: Record<string, unknown> = {};
      for (const key of ["title", "price", "quantity", "condition", "location", "description", "cost"]) {
        if (rawFields[key] !== undefined) picked[key] = rawFields[key];
      }
      const edit = editableFields(item, picked);
      if (!edit.ok) return { result: { error: edit.error } };
      if (isBlockedItem({ ...item, ...edit.changes })) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      const changedKeys = Object.keys(edit.changes).filter((k) => k !== "approved_at");
      const previewParts = changedKeys.map((k) =>
        k === "price" || k === "cost"
          ? `${k}: $${Number(edit.changes[k]).toFixed(2)}`
          : `${k}: ${String(edit.changes[k] ?? "cleared").slice(0, 60)}`,
      );
      const label = item.title || item.sku;
      return {
        result: {
          ok: true,
          target: "stock",
          sku: item.sku,
          changes: edit.changes,
          note: "Waiting for Josh to confirm. Nothing changed on the stock draft yet.",
        },
        action: {
          type: "draft_edit",
          target: "stock",
          sku: item.sku,
          title: label,
          fields: picked,
          summary: `Update stock draft “${label}” (${item.sku}): ${previewParts.join("; ")}. Private draft only; nothing goes live.`,
        },
      };
    }

    // Target 2: Lounge draft edit (direct title/specifics/explicit price OR /api/intake/matches setup copy)
    if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
    const item = (await deps.listLoungeItems()).find((entry) => entry.id === intakeId) || null;
    if (!item) return { result: { error: "No such Lounge draft. Search the Lounge first." } };
    if (item.ebayListing) return { result: { error: "This Lounge draft is already listed on eBay." } };
    if (item.status === "rejected") return { result: { error: "This Lounge draft was rejected." } };

    const matchItemId = String(a.matchItemId || "").trim();
    if (matchItemId) {
      if (!/^[\w|]+$/.test(matchItemId)) {
        return { result: { error: "Pick a valid eBay match itemId first." } };
      }
      const pickedMatch = a.match && typeof a.match === "object" ? a.match : {};
      const setup = deps.fetchEbayItemSetup ? await deps.fetchEbayItemSetup(matchItemId) : null;
      const nextTitle = String(setup?.title || pickedMatch.title || "").trim().slice(0, 80);
      if (!nextTitle) {
        return { result: { error: "Could not read that eBay listing setup. Pick a match first." } };
      }
      const specifics: Record<string, string> = setup?.specifics || {};
      const override = {
        title: nextTitle,
        category: setup?.category || String(pickedMatch.category || "") || item.draft?.category || null,
        ebayCategoryId: setup?.categoryId || String(pickedMatch.categoryId || "") || item.draft?.ebayCategoryId || null,
        condition: setup?.condition ? String(setup.condition).toLowerCase() : item.draft?.condition || null,
        brand: setup?.brand || item.draft?.brand || null,
        specifics,
      };
      if (isBlockedIntake(item, override)) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      const specCount = Object.keys(specifics).length;
      const label = item.draft?.title || item.id;
      return {
        result: {
          ok: true,
          target: "lounge",
          intakeId: item.id,
          matchItemId,
          preview: override,
          copiedSpecifics: specCount,
          priceSet: false,
          note: "Waiting for Josh to confirm. Copies title, category, condition, and item specifics only — never the other seller's photos, description, or price.",
        },
        action: {
          type: "draft_edit",
          target: "lounge",
          intakeId: item.id,
          title: label,
          matchItemId,
          match: {
            title: String(pickedMatch.title || setup?.title || "").slice(0, 120),
            category: String(pickedMatch.category || setup?.category || "").slice(0, 120),
            categoryId: String(pickedMatch.categoryId || setup?.categoryId || "").slice(0, 40),
            url: String(pickedMatch.url || "").slice(0, 300),
          },
          summary: `Apply eBay match setup to Lounge draft “${label}”: title “${nextTitle}”, ${specCount} item specific${specCount === 1 ? "" : "s"}. Does not copy photos, description, or price.`,
        },
      };
    }

    const rawFields = a.fields && typeof a.fields === "object" && !Array.isArray(a.fields) ? a.fields : a;
    const changes: Record<string, unknown> = {};
    if (rawFields.title !== undefined) {
      const nextTitle = String(rawFields.title || "").trim().slice(0, 80);
      if (!nextTitle) return { result: { error: "The title cannot be empty." } };
      changes.title = nextTitle;
    }
    if (rawFields.condition !== undefined) {
      changes.condition = String(rawFields.condition ?? "").trim().slice(0, 40) || null;
    }
    if (rawFields.brand !== undefined) {
      changes.brand = String(rawFields.brand ?? "").trim().slice(0, 80) || null;
    }
    if (rawFields.category !== undefined) {
      changes.category = String(rawFields.category ?? "").trim().slice(0, 120) || null;
    }
    if (rawFields.ebayCategoryId !== undefined) {
      const catId = String(rawFields.ebayCategoryId ?? "").trim();
      if (catId && !/^\d{1,20}$/.test(catId)) return { result: { error: "eBay category ID must be digits." } };
      changes.ebayCategoryId = catId || null;
    }
    if (rawFields.description !== undefined) {
      changes.description = String(rawFields.description ?? "").trim().slice(0, 4000);
    }
    if (rawFields.specifics !== undefined) {
      const cleaned = cleanSpecificsMap(rawFields.specifics);
      if (!cleaned) return { result: { error: "Give item specifics as key/value text pairs (e.g. {\"Brand\":\"Hot Wheels\"})." } };
      changes.specifics = cleaned;
    }
    if (rawFields.price !== undefined) {
      if (rawFields.price === null || String(rawFields.price).trim() === "") {
        return { result: { error: "Give Joshua's exact dollar price to set, or omit price." } };
      }
      const p = Number(rawFields.price);
      if (!Number.isFinite(p) || p < 0 || p > 10000000) {
        return { result: { error: "Give a real price from $0 to $10,000,000." } };
      }
      changes.price = Math.round(p * 100) / 100;
    }
    if (!Object.keys(changes).length) {
      return { result: { error: "Tell me what to change (title, condition, brand, category, specifics, description, or Joshua's exact price)." } };
    }
    if (isBlockedIntake(item) || isBlockedIntake(item, changes)) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    const summaryParts = Object.entries(changes).map(([k, v]) =>
      k === "price"
        ? `price: $${Number(v).toFixed(2)}`
        : k === "specifics"
          ? `specifics (${Object.keys(v as Record<string, string>).length} fields)`
          : `${k}: ${String(v ?? "cleared").slice(0, 60)}`,
    );
    const label = item.draft?.title || item.id;
    return {
      result: {
        ok: true,
        target: "lounge",
        intakeId: item.id,
        changes,
        note: "Waiting for Josh to confirm. Nothing changed on the Lounge draft yet.",
      },
      action: {
        type: "draft_edit",
        target: "lounge",
        intakeId: item.id,
        title: label,
        fields: changes,
        summary: `Edit Lounge draft “${label}”: ${summaryParts.join("; ")}. Private draft only; nothing goes live.`,
      },
    };
  }
  if (name === "variation_drafts_list") {
    const parentSku = String(a.parentSku || "").trim();
    const groupId = String(a.groupId || "").trim();
    if (parentSku) {
      if (!deps.loadVariationDraft) {
        return { result: { error: "Variation draft storage is not available right now." } };
      }
      const draft = await deps.loadVariationDraft(parentSku);
      if (!draft) return { result: { error: "No such variation draft." } };
      return { result: { variationDraft: draft, note: "Read-only lookup. Nothing changed." } };
    }
    if (groupId) {
      if (!deps.listGroupDrafts) return { result: { error: "Lounge group drafts are not available right now." } };
      const group = (await deps.listGroupDrafts()).find((g) => g.id === groupId || g.groupKey === groupId) || null;
      if (!group) return { result: { error: "No such Lounge group draft." } };
      return { result: { groupDraft: group, note: "Read-only lookup. Nothing changed." } };
    }
    const [groupDrafts, variationDrafts] = await Promise.all([
      deps.listGroupDrafts ? deps.listGroupDrafts() : Promise.resolve([]),
      deps.listVariationDrafts ? deps.listVariationDrafts() : Promise.resolve([]),
    ]);
    return {
      result: {
        groupDrafts: groupDrafts.map((g) => ({
          id: g.id,
          groupKey: g.groupKey,
          title: g.title,
          lane: g.lane,
          status: g.status,
          itemCount: g.itemCount,
          variations: g.variations.map((v) => ({
            itemId: v.itemId,
            name: v.name,
            quantity: v.quantity,
            priceSuggested: v.priceSuggested,
            location: v.location,
            splitToSolo: v.splitToSolo,
          })),
        })),
        variationDrafts,
        note: "Read-only view of variation drafts. Buddy never auto-groups items.",
      },
    };
  }
  if (name === "propose_group_variation") {
    if (a.auto === true || a.autoGroup === true || a.all === true) {
      return {
        result: {
          error: "Buddy never auto-groups items into a variation listing. Joshua must explicitly name at least 2 items to group.",
        },
      };
    }
    const priceSourceErr = rejectedNonOwnerPrice(a.priceSource);
    if (priceSourceErr) return { result: { error: priceSourceErr } };

    // Path A: Combine named Lounge drafts by hand (/api/intake/combine)
    if (Array.isArray(a.intakeIds) && a.intakeIds.length) {
      if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
      const uniqueIds: string[] = [
        ...new Set<string>(a.intakeIds.map((v: unknown) => String(v || "").trim()).filter(Boolean)),
      ];
      if (uniqueIds.length < 2) {
        return { result: { error: "Pick at least 2 distinct Lounge drafts Joshua explicitly named to put in one variation listing." } };
      }
      const allItems = await deps.listLoungeItems();
      const chosen = uniqueIds.map((id) => allItems.find((entry) => entry.id === id) || null);
      if (chosen.some((entry) => !entry)) {
        return { result: { error: "One of those named Lounge drafts no longer exists. Search the Lounge first." } };
      }
      const items = chosen as IntakeItem[];
      if (items.some((i) => i.ebayListing)) {
        return { result: { error: "One of those named drafts is already listed on eBay and cannot be grouped." } };
      }
      if (items.some((i) => i.status === "rejected")) {
        return { result: { error: "One of those named drafts was rejected and cannot be grouped." } };
      }
      const customTitle = typeof a.title === "string" && a.title.trim() ? a.title.trim().slice(0, 80) : undefined;
      if ((customTitle && isBlockedItem({ title: customTitle })) || items.some((i) => isBlockedIntake(i))) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      if (deps.listGroupDrafts) {
        const taken = new Set<string>();
        for (const g of await deps.listGroupDrafts()) {
          for (const v of g.variations) taken.add(v.itemId);
        }
        if (uniqueIds.some((id) => taken.has(id))) {
          return { result: { error: "One of those named items is already in a variation listing." } };
        }
      }
      const titles = items.map((i) => i.draft?.title || i.id);
      return {
        result: {
          ok: true,
          mode: "lounge_combine",
          count: items.length,
          items: items.map((i) => ({ id: i.id, title: i.draft?.title || i.id })),
          note: "Waiting for Josh to confirm. Only the exact items Joshua named will be grouped into a private variation draft. Nothing goes live.",
        },
        action: {
          type: "combine_lounge_group",
          intakeIds: uniqueIds,
          titles,
          ...(customTitle ? { title: customTitle } : {}),
          summary: `Group ${items.length} named Lounge drafts (${titles.join(", ")}) into one private variation listing draft${customTitle ? ` titled “${customTitle}”` : ""}. Nothing goes live.`,
        },
      };
    }

    // Path B: Save a stock variation listing draft from named SKUs or named options (/api/listings/variation-drafts POST)
    const namedSkus: string[] = Array.isArray(a.skus)
      ? [...new Set<string>(a.skus.map((v: unknown) => String(v || "").trim()).filter(Boolean))]
      : [];
    const rawVariations = Array.isArray(a.variations) ? a.variations : [];
    if (namedSkus.length > 0 && namedSkus.length < 2) {
      return { result: { error: "Name at least 2 distinct items to group into a variation listing." } };
    }
    if (!namedSkus.length && rawVariations.length < 2) {
      return {
        result: {
          error: "Buddy never auto-groups. Give at least 2 explicitly named Lounge intakeIds, stock skus, or variation options.",
        },
      };
    }

    let variationsInput: any[] = [];
    let defaultCondition = "";
    let defaultCategory = "";
    if (namedSkus.length) {
      const products = await deps.listProducts();
      const picked = namedSkus.map((sku) => products.find((p) => p.sku === sku) || null);
      if (picked.some((p) => !p)) {
        return { result: { error: "One of those named SKUs was not found in stock. Search inventory first." } };
      }
      const items = picked as Product[];
      if (items.some((p) => p.status && p.status !== "draft")) {
        return { result: { error: "Only unpublished draft stock items can be grouped into a variation draft." } };
      }
      if (items.some((p) => isBlockedItem(p))) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      const pricesBySku = a.pricesBySku && typeof a.pricesBySku === "object" ? a.pricesBySku : {};
      defaultCondition = String(items.find((p) => p.condition)?.condition || "");
      defaultCategory = String((items.find((p) => (p as any).category) as any)?.category || "");
      variationsInput = items.map((p) => {
        const imgs = Array.isArray((p as any).image_urls) && (p as any).image_urls.length
          ? (p as any).image_urls
          : p.image_url
            ? [p.image_url]
            : [];
        const explicitPrice = Object.prototype.hasOwnProperty.call(pricesBySku, p.sku) ? pricesBySku[p.sku] : null;
        return {
          sku: p.sku,
          name: (p.title || p.sku).slice(0, 65),
          price: explicitPrice,
          quantity: Number.isInteger(Number(p.quantity)) && Number(p.quantity) >= 0 ? Number(p.quantity) : 1,
          image_urls: imgs,
          condition: p.condition || null,
          description: p.description || null,
        };
      });
    } else {
      variationsInput = rawVariations.map((v: any) => ({
        sku: v?.sku,
        name: v?.name,
        price: v?.price !== undefined && v?.price !== "" ? v.price : null,
        quantity: v?.quantity ?? 1,
        image_urls: v?.image_urls || (v?.image_url ? [v.image_url] : []),
        condition: v?.condition ?? null,
        description: v?.description ?? null,
        attributes: v?.attributes ?? null,
        active: v?.active !== false,
      }));
    }

    const parentIn = a.parent && typeof a.parent === "object" ? a.parent : {};
    const parentTitle = String(parentIn.title || a.title || "").trim().slice(0, 80);
    if (!parentTitle) {
      return { result: { error: "Give a listing title for the variation draft." } };
    }
    const payload = {
      parent: {
        ...(parentIn.sku || a.parentSku ? { sku: String(parentIn.sku || a.parentSku).trim() } : {}),
        title: parentTitle,
        description: String(parentIn.description ?? a.description ?? "").trim(),
        condition: String(parentIn.condition ?? a.condition ?? defaultCondition).trim(),
        category_id: parentIn.category_id ?? a.categoryId ?? null,
        category: parentIn.category ?? a.category ?? (defaultCategory || null),
      },
      variations: variationsInput,
      buying: a.buying && typeof a.buying === "object" ? a.buying : { multiPick: false, bundles: [], lotSwitch: true },
    };
    const prepared = prepareDraft(payload);
    if (!prepared.ok) {
      return { result: { error: prepared.errors.join("; ") } };
    }
    if (
      isBlockedItem({
        title: prepared.parent.title,
        sku: prepared.parent.sku,
        description: prepared.parent.description,
        condition: prepared.parent.condition,
        metadata: { category: prepared.parent.category },
      }) ||
      prepared.variations.some((v: any) =>
        isBlockedItem({
          title: v.name,
          sku: v.sku,
          description: v.description,
          condition: v.condition,
          metadata: v.attributes,
        }),
      )
    ) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    const names = prepared.variations.map((v: any) => v.name);
    return {
      result: {
        ok: true,
        mode: "variation_draft",
        parentSku: prepared.parent.sku,
        title: prepared.parent.title,
        options: names,
        note: "Waiting for Josh to confirm. Saves as a private variation draft only; unpriced options stay blank until Joshua sets prices. Nothing goes live.",
      },
      action: {
        type: "save_variation_draft",
        parent: {
          sku: prepared.parent.sku,
          title: prepared.parent.title,
          description: prepared.parent.description,
          condition: prepared.parent.condition,
          category_id: prepared.parent.category_id,
          category: prepared.parent.category,
        },
        variations: prepared.variations.map((v: any) => ({
          sku: v.sku,
          name: v.name,
          price: v.price,
          quantity: v.quantity,
          image_urls: v.image_urls,
          condition: v.condition,
          description: v.description,
          attributes: v.attributes,
          active: v.active,
        })),
        buying: prepared.buying,
        ...(namedSkus.length ? { sourceSkus: namedSkus } : {}),
        summary: `Save private variation draft “${prepared.parent.title}” with ${names.length} named options (${names.join(", ")}). Nothing goes live.`,
      },
    };
  }
  if (name === "propose_variation_draft_edit") {
    const operation = String(a.operation || "").trim();
    const priceSourceErr = rejectedNonOwnerPrice(a.priceSource);
    if (priceSourceErr) return { result: { error: priceSourceErr } };

    if (operation === "deleteVariationDraft") {
      const parentSku = String(a.parentSku || "").trim();
      if (!parentSku) return { result: { error: "Give the variation draft parentSku to delete." } };
      let title = parentSku;
      if (deps.loadVariationDraft) {
        const draft = await deps.loadVariationDraft(parentSku);
        if (!draft) return { result: { error: "No such variation draft." } };
        if (draft.status !== "draft") {
          return { result: { error: `${parentSku} is published — end its listing before deleting the draft.` } };
        }
        title = draft.parent?.title || parentSku;
      }
      return {
        result: {
          ok: true,
          target: "variation_draft",
          parentSku,
          note: "Waiting for Josh to confirm. Nothing deleted yet.",
        },
        action: {
          type: "group_draft_edit",
          target: "variation_draft",
          operation: "deleteVariationDraft",
          parentSku,
          title,
          summary: `Delete unpublished variation draft “${title}” (${parentSku}). Published listings are never touched.`,
        },
      };
    }

    const allowedGroupOps = ["editTitle", "removeVariation", "splitToSolo", "editPrice", "editLocation"];
    if (!allowedGroupOps.includes(operation)) {
      return { result: { error: `Choose an operation: ${[...allowedGroupOps, "deleteVariationDraft"].join(", ")}.` } };
    }
    if (!deps.listGroupDrafts) return { result: { error: "Lounge group drafts are not available right now." } };
    const groupId = String(a.groupId || a.id || "").trim();
    const groupKey = String(a.groupKey || "").trim();
    const groups = await deps.listGroupDrafts();
    const draft =
      groups.find((g) => (groupId && g.id === groupId) || (groupKey && g.groupKey === groupKey)) || null;
    if (!draft) return { result: { error: "Group draft not found. List variation drafts first." } };

    if (operation === "editTitle") {
      const nextTitle = String(a.title || "").trim().slice(0, 80);
      if (!nextTitle) return { result: { error: "Give a new title (up to 80 characters)." } };
      if (isBlockedItem({ title: nextTitle })) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      return {
        result: { ok: true, groupId: draft.id, title: nextTitle, note: "Waiting for Josh to confirm. Nothing changed yet." },
        action: {
          type: "group_draft_edit",
          target: "group_draft",
          operation: "editTitle",
          groupId: draft.id,
          groupKey: draft.groupKey,
          title: nextTitle,
          summary: `Rename Lounge variation group draft “${draft.title}” to “${nextTitle}”. Private draft only; nothing goes live.`,
        },
      };
    }

    const itemId = String(a.itemId || "").trim();
    const variation = draft.variations.find((v) => v.itemId === itemId) || null;
    if (!variation) {
      return { result: { error: "That variation item was not found in this group draft." } };
    }
    if (operation === "removeVariation" || operation === "splitToSolo") {
      const verb = operation === "removeVariation" ? "Remove" : "Mark to split to solo";
      return {
        result: { ok: true, groupKey: draft.groupKey, itemId, note: "Waiting for Josh to confirm. Nothing changed yet." },
        action: {
          type: "group_draft_edit",
          target: "group_draft",
          operation: operation as "removeVariation" | "splitToSolo",
          groupId: draft.id,
          groupKey: draft.groupKey,
          itemId,
          title: draft.title,
          summary: `${verb} “${variation.name}” from variation group draft “${draft.title}”. Private draft only; nothing goes live.`,
        },
      };
    }
    if (operation === "editPrice") {
      let nextPrice: number | null = null;
      if (a.price !== null && a.price !== "" && a.price !== undefined) {
        const n = Number(a.price);
        if (!Number.isFinite(n) || n < 0 || n > 10000000) {
          return { result: { error: "Give a real price from $0 to $10,000,000, or null to clear." } };
        }
        nextPrice = Math.round(n * 100) / 100;
      }
      return {
        result: {
          ok: true,
          groupKey: draft.groupKey,
          itemId,
          price: nextPrice,
          note: "Waiting for Josh to confirm. Sets only the private variation draft price.",
        },
        action: {
          type: "group_draft_edit",
          target: "group_draft",
          operation: "editPrice",
          groupId: draft.id,
          groupKey: draft.groupKey,
          itemId,
          price: nextPrice,
          title: draft.title,
          summary: nextPrice != null
            ? `Set price for “${variation.name}” in group draft “${draft.title}” to $${nextPrice.toFixed(2)}. Private draft only; nothing goes live.`
            : `Clear price for “${variation.name}” in group draft “${draft.title}”.`,
        },
      };
    }
    const loc = a.location == null || String(a.location).trim() === "" ? null : String(a.location).trim().slice(0, 80);
    return {
      result: { ok: true, groupKey: draft.groupKey, itemId, location: loc, note: "Waiting for Josh to confirm. Nothing changed yet." },
      action: {
        type: "group_draft_edit",
        target: "group_draft",
        operation: "editLocation",
        groupId: draft.id,
        groupKey: draft.groupKey,
        itemId,
        location: loc,
        title: draft.title,
        summary: loc
          ? `Set location for “${variation.name}” in group draft “${draft.title}” to “${loc}”.`
          : `Clear location for “${variation.name}” in group draft “${draft.title}”.`,
      },
    };
  }
  if (name === "propose_approve_draft") {
    const sku = String(a.sku || "").trim();
    const groupId = String(a.groupId || "").trim();
    const intakeId = String(a.intakeId || a.id || "").trim();
    const targets = [sku ? "stock" : "", groupId ? "group_draft" : "", intakeId ? "lounge" : ""].filter(Boolean);
    if (targets.length !== 1) {
      return { result: { error: "Give exactly one target: sku (stock draft), groupId (Lounge variation group), or intakeId (Lounge draft)." } };
    }

    if (intakeId) {
      if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
      const item = (await deps.listLoungeItems()).find((entry) => entry.id === intakeId) || null;
      const proposed = proposeLoungeAction(item, "approve");
      return proposed.action
        ? {
            result: { ok: true, note: "Waiting for Josh to confirm; no Lounge draft changed." },
            action: proposed.action,
          }
        : { result: { error: proposed.error } };
    }

    if (groupId) {
      if (!deps.listGroupDrafts) return { result: { error: "Lounge group drafts are not available right now." } };
      const draft = (await deps.listGroupDrafts()).find((g) => g.id === groupId || g.groupKey === groupId) || null;
      if (!draft) return { result: { error: "Group draft not found. List variation drafts first." } };
      if (
        isBlockedItem({ title: draft.title, sku: draft.id }) ||
        draft.variations.some((v) => isBlockedItem({ title: v.name, sku: v.itemId, metadata: v.attributes }))
      ) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      if (draft.status === "ready" || draft.status === "approved") {
        return { result: { error: `Group draft “${draft.title}” is already ${draft.status}.` } };
      }
      const activeVariations = draft.variations.filter((v) => !v.splitToSolo);
      if (activeVariations.length < 2) {
        return { result: { error: "A variation group draft needs at least 2 active variations before approval." } };
      }
      return {
        result: {
          ok: true,
          target: "group_draft",
          groupId: draft.id,
          variations: activeVariations.length,
          note: "Waiting for Josh to confirm. Approving marks the variation group draft ready; nothing goes live.",
        },
        action: {
          type: "approve_draft",
          target: "group_draft",
          operation: "approve",
          groupId: draft.id,
          title: draft.title,
          summary: `Approve variation group draft “${draft.title}” (${activeVariations.length} options). Marks it ready only; nothing goes live.`,
        },
      };
    }

    // Stock draft approve / unapprove / archive / restore (/api/stock)
    const operation = String(a.operation || "approve").trim();
    if (!["approve", "unapprove", "archive", "restore"].includes(operation)) {
      return { result: { error: "Choose operation: approve, unapprove, archive, or restore." } };
    }
    const item = (await deps.listProducts()).find((p) => p.sku === sku);
    if (!item) return { result: { error: "No saved stock item with that SKU. Search inventory first." } };
    const stage = stockStage(item);
    const label = item.title || item.sku;
    if (operation === "approve") {
      if (isBlockedItem(item)) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      if (stage !== "needs_review") {
        const missing = missingForApproval(item);
        return {
          result: {
            error: missing.length
              ? `Still needs ${missing.join(", ")}`
              : "Only an item waiting for review can be approved.",
          },
        };
      }
    } else if (operation === "unapprove") {
      if (stage !== "ready") return { result: { error: "Only a ready item can be sent back for review." } };
    } else if (operation === "archive") {
      if (stage === "listed") return { result: { error: "This item is live on a selling site. End the listing there first." } };
    } else if (operation === "restore") {
      if (!canBringBack(item)) return { result: { error: "Only an in-house item that was put away can be brought back." } };
    }
    const summaryByOp: Record<string, string> = {
      approve: `Approve stock draft “${label}” (${item.sku}) as Ready. Private draft only; nothing goes live.`,
      unapprove: `Send ready stock draft “${label}” (${item.sku}) back to Needs review.`,
      archive: `Archive stock draft “${label}” (${item.sku}).`,
      restore: `Restore archived stock draft “${label}” (${item.sku}) back to draft.`,
    };
    return {
      result: {
        ok: true,
        target: "stock",
        sku: item.sku,
        operation,
        stage,
        note: "Waiting for Josh to confirm. Nothing changed on the stock draft yet.",
      },
      action: {
        type: "approve_draft",
        target: "stock",
        operation: operation as "approve" | "unapprove" | "archive" | "restore",
        sku: item.sku,
        title: label,
        summary: summaryByOp[operation],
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
