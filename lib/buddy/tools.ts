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
  ebay_listing_id?: string | null;
  parent_sku?: string | null;
  listing_config?: { kind?: string; handGrouped?: boolean; groupKey?: string; [key: string]: any } | null;
  approved_at?: string | null;
  updated_at?: string;
  created_at?: string;
  listed_at?: string;
};

import { cleanPhotoUrls, MAX_PHOTOS_PER_ITEM, type IntakeItem } from "../intake/store";
import type { GroupDraft } from "../intake/groupDrafts";
import { dryRunEbayDraft, dryRunEbayVariationDraft, previewOf, variationPreviewOf, type EbayPolicies, type EbayReads } from "../intake/ebayDraft";
import { variationChanges, variationStatus, type VariationTarget } from "../intake/ebayVariationPost";
import { loungeSummary, searchLoungeItems, proposeLoungeAction } from "./lounge";
import { buildBrokenListingRepairs } from "./brokenListings";
import { paidOrder, waitsToShip } from "../ads/brain";
import { estimateShippingRisk } from "../liveMarket/shippingRiskModel";
import { generateText as routerGenerateText } from "../assistant/providerRouter";
const { readLoungeActivity } = require("./loungeActivity");
const { PLATFORM_FOR } = require("../postEverythingPlan");
const POST_EVERYTHING_IDS: string[] = Object.keys(PLATFORM_FOR);
const { MANUAL_PLATFORMS } = require("../channels/manualPackage");
const MANUAL_PLATFORM_IDS: string[] = Object.keys(MANUAL_PLATFORMS);
const MANUAL_STATUSES = ["draft", "ready_to_post", "posted", "sold", "ended"] as const;
const { writeSpokenScript } = require("../voiceScriptWriter");
const { synthesizeVoiceover } = require("../freeVoice");
const { buildTimedCaptions } = require("../captions");
const { PAGE_LIST, resolvePage, link, commonLinks } = require("./navigation");
const { buildVideoScoreboard } = require("../videoScoreboard");
const { analyzeVideoScoreboard, formatSuggestionsForBuddy } = require("../videoLearnLoop");
const { buildWeeklyMission } = require("../weeklyMission");
const { findBlockedListing } = require("../listingGuards");
const { validMargin } = require("./repricing");
const { missingCostProducts, suggestCostFor } = require("../costs");
const { parseCost } = require("../stockList");
const { validateThreshold, DEFAULT_STOCK_ALERT_THRESHOLD } = require("../stockAlerts");
const {
  SYNC_SITES,
  OUTBOUND_SYNC_SITES,
  summarizeOrders,
  validateOrderUpdate,
  summarizeStockCounts,
  formatSyncStatusPayload,
  formatRepricingSuggestions,
  summarizeShippingPlans,
  buildEbaySearchLink,
  buildEbaySoldLink,
  buildPriceChartingLink,
  buildCardGradeSoldLinks,
} = require("./moneySync");
const { stockStage, missingForApproval, editableFields, canBringBack, photoChanges, MAX_PHOTOS, isVariationParent } = require("../stockList");
const { prepareDraft, variationBrand, isHandGrouped } = require("../variationDrafts");
const { buildCardItem, buildLotItem } = require("../ebayCardDraft");
const {
  CATEGORIES: STOCK_CATEGORIES,
  CATEGORY_IDS: STOCK_CATEGORY_IDS,
  BACKGROUNDS: STOCK_BACKGROUNDS,
  BANNER_MODES: STOCK_BANNER_MODES,
  DEFAULT_BANNER_TEXTS: STOCK_DEFAULT_BANNER_TEXTS,
  FONT_SIZES: STOCK_FONT_SIZES,
  SPEEDS: STOCK_SPEEDS,
  VOICES: STOCK_VOICES,
  VOICE_IDS: STOCK_VOICE_IDS,
  DEFAULT_VOICE_ID: STOCK_DEFAULT_VOICE_ID,
  CAPTION_SIZES: STOCK_CAPTION_SIZES,
  CAPTION_SIZE_IDS: STOCK_CAPTION_SIZE_IDS,
  CAPTION_POSITIONS: STOCK_CAPTION_POSITIONS,
  CAPTION_POSITION_IDS: STOCK_CAPTION_POSITION_IDS,
  CAPTION_COLORS: STOCK_CAPTION_COLORS,
  CAPTION_COLOR_IDS: STOCK_CAPTION_COLOR_IDS,
  DEFAULT_CAPTION_STYLE: STOCK_DEFAULT_CAPTION_STYLE,
  READY_STYLES: STOCK_READY_STYLES,
  normalizeCategoryValue: normalizeStockCategory,
  detectCategory: detectStockCategory,
  defaultBackgroundForCategory,
  findBackground: findStockBackground,
  normalizeBannerSettings,
  normalizeStyle: normalizeStockStyle,
  voiceForStyle: stockVoiceForStyle,
  captionStyleForStyle: stockCaptionStyleForStyle,
} = require("../stockCommercials");
const {
  buildStockCommercialProps,
  ROUNDUP_MIN: STOCK_ROUNDUP_MIN,
  ROUNDUP_MAX: STOCK_ROUNDUP_MAX,
} = require("../stockCommercialPlacement");
const {
  isDraftApprovedForVariants,
  buildSiteVariants,
  approveSiteVariant,
  hydrateVariantConnections,
  SIGNIN_HUB_URL,
} = require("../videoSiteVariants");
const { getMondayWeekStart, stockCommercialDraftEntries } = require("../weeklyVideoCalendar");
const STYLEFRAME = require("../styleframeRender");

const LISTING_PHOTO_MIMES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];
const PRODUCT_IMAGE_MIMES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const MAX_VARIATION_PHOTOS = 50;

const { morningLine: autoReconnectMorningLine } = require("./autoReconnect");
const {
  HUMAN_STEP_NOTE,
  DISCONNECTABLE_MARKETPLACES,
  DISCONNECTABLE_SOCIALS,
  detectSecretInput,
  stripSecrets,
  resolveAccountPlatform,
  reconnectLinkFor,
  buildConnectionsRows,
  buildKeyKeeperSummary,
} = require("./accounts");

const ALLOWED_PHOTO_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const PHOTO_DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const MAX_UPLOAD_PHOTO_BYTES = 8 * 1024 * 1024;
const NON_OWNER_PRICE_SOURCES = new Set(["comp", "comps", "match", "suggested", "suggestion", "repricing", "ai", "auto"]);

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

const PHOTO_DATA_URL_FULL_RE = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const SAVE_SKU_RE = /^[A-Za-z0-9._-]{1,60}$/;
const OFFER_ID_RE = /^\d{6,20}$/;

function parseOmniSaveProductArgs(a: any): { product?: any; error?: string } {
  const raw = a && typeof a === "object" ? a : {};
  const p = raw.product && typeof raw.product === "object" ? raw.product : raw;
  const title = String(p.title || "").trim();
  if (!title) return { error: 'Tell me the product title, for example {"title":"Nike Hoodie Black L","price":32}.' };
  if (title.length > 300) return { error: "The title must be 300 characters or fewer." };
  const out: any = { title };
  if (p.price != null && p.price !== "") {
    const price = Number(p.price);
    if (!Number.isFinite(price) || price < 0) return { error: "Price must be a number of 0 or more." };
    out.price = Math.round(price * 100) / 100;
  }
  for (const [key, max] of [["description", 20000], ["brand", 200], ["condition", 60], ["materials", 1000], ["care_instructions", 1000]] as Array<[string, number]>) {
    if (p[key] != null) out[key] = String(p[key]).slice(0, max);
  }
  if (p.sku != null) {
    const sku = String(p.sku).trim();
    if (!SAVE_SKU_RE.test(sku)) return { error: "SKU may use letters, numbers, dots, dashes and underscores only (up to 60)." };
    out.sku = sku;
  }
  if (p.image_url != null) {
    const imageUrl = String(p.image_url);
    const isHttp = /^https?:\/\//i.test(imageUrl);
    const isData = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(imageUrl);
    if (!isHttp && !isData) return { error: "image_url must be an https link or an inlined data:image/png|jpeg|webp URL." };
    if (isData && imageUrl.length > 17 * 1024 * 1024) return { error: "Inline image is too large (12 MB at most)." };
    out.image_url = imageUrl;
  }
  if (p.quantity_available != null || p.quantity != null) {
    const q = parseInt(String(p.quantity_available ?? p.quantity), 10);
    if (!Number.isFinite(q) || q < 0) return { error: "quantity must be a whole number of 0 or more." };
    out.quantity_available = q;
  }
  const meta = p.metadata ?? p.card_metadata;
  if (meta != null) {
    if (Array.isArray(meta) || typeof meta !== "object") return { error: "metadata must be an object (for example card numbers and set)." };
    if (JSON.stringify(meta).length > 4000) return { error: "metadata is too large (4,000 characters of JSON at most)." };
    out.metadata = meta;
  }
  return { product: out };
}

function parsePostEverythingArgs(a: any): { productInfo?: any; marketplaces?: string[]; photoDataUrl?: string; error?: string } {
  const raw = a && typeof a === "object" ? a : {};
  const p = raw.productInfo && typeof raw.productInfo === "object" ? raw.productInfo : raw;
  const title = String(p.title || "").trim();
  if (!title) return { error: 'Give me a productInfo with a title, for example {"productInfo":{"title":"Nike Hoodie Black L","price":32},"marketplaces":["ebay","etsy"]}.' };
  if (title.length > 200) return { error: "Title must be 200 characters or fewer." };
  const info: any = { title };
  if (p.description != null) info.description = String(p.description).slice(0, 5000);
  if (p.price != null && p.price !== "") {
    const n = Number(p.price);
    if (!Number.isFinite(n) || n < 0) return { error: "Price must be a number of 0 or more." };
    info.price = Math.round(n * 100) / 100;
  }
  if (p.condition != null) info.condition = String(p.condition).slice(0, 60);
  if (p.id != null) {
    const id = String(p.id).trim();
    if (id && !/^[A-Za-z0-9._-]{3,60}$/.test(id)) return { error: "productInfo.id must be 3-60 letters, digits, dots, dashes or underscores (used as the SKU)." };
    if (id) info.id = id;
  }
  const list = Array.isArray(raw.marketplaces) ? raw.marketplaces : [];
  if (!list.length) return { error: 'Choose at least one marketplace, for example ["ebay","facebook","etsy"].' };
  if (list.length > 30) return { error: "At most 30 marketplaces at a time." };
  const bad: string[] = [];
  const seen = new Set<string>();
  for (const m of list) {
    const id = String(m || "").trim().toLowerCase();
    if (!POST_EVERYTHING_IDS.includes(id)) bad.push(String(m));
    else seen.add(id);
  }
  if (bad.length) return { error: `Not supported: ${bad.slice(0, 5).join(", ")}. Supported ids: ${POST_EVERYTHING_IDS.join(", ")}.` };
  let photoDataUrl: string | undefined;
  const rawPhoto = raw.photoDataUrl ?? raw.photo;
  if (rawPhoto != null) {
    const v = String(rawPhoto);
    if (!PHOTO_DATA_URL_FULL_RE.test(v)) return { error: "photo must be a data URL of a JPEG, PNG, WebP or GIF image." };
    if (v.length > 17 * 1024 * 1024) return { error: "Inline photo is too large (12 MB at most)." };
    photoDataUrl = v;
  }
  return { productInfo: info, marketplaces: [...seen], photoDataUrl };
}

const INVENTORY_SKU_RE = /^[A-Za-z0-9._-]{1,60}$/;
const CARD_ID_RE = /^card-[a-zA-Z0-9-]{8,80}$/;
const CHANNEL_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const IMAGE_B64_RE = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function parseInventorySaveArgs(a: any): { product?: any; error?: string } {
  const raw = a && typeof a === "object" ? a : {};
  const sku = String(raw.sku || "").trim();
  if (!sku) return { error: 'Give me the sku, for example {"sku":"BL-123","title":"Nike Hoodie","price":32}.' };
  if (!INVENTORY_SKU_RE.test(sku)) return { error: "SKU may use letters, numbers, dots, dashes and underscores only (up to 60)." };
  const title = String(raw.title || "").trim();
  if (!title) return { error: "A title is required." };
  if (title.length > 300) return { error: "Title must be 300 characters or fewer." };
  const price = Number(raw.price);
  if (!Number.isFinite(price) || price < 0) return { error: "price must be a number of 0 or more — the inventory keeps listings with real prices." };
  const out: any = { sku, title, price: Math.round(price * 100) / 100 };
  if (raw.description != null) out.description = String(raw.description).slice(0, 5000);
  if (raw.condition != null) out.condition = String(raw.condition).slice(0, 60);
  if (raw.category != null) out.category = String(raw.category).slice(0, 120);
  if (raw.quantity != null) {
    const q = Number.parseInt(String(raw.quantity), 10);
    if (!Number.isInteger(q) || q < 0) return { error: "quantity must be a whole number of 0 or more." };
    out.quantity = q;
  }
  for (const key of ["imageUrl", "image_url"] as const) {
    if (raw[key] != null) {
      const v = String(raw[key]);
      if (!/^https?:\/\//i.test(v)) return { error: `${key} must be an https link — inline photos go in imageBase64 instead.` };
      out[key] = v.slice(0, 2000);
      break;
    }
  }
  if (raw.imageBase64 != null) {
    const b64 = String(raw.imageBase64);
    const mime = String(raw.imageMediaType || "image/jpeg").toLowerCase();
    if (!/^image\/(jpeg|jpg|png|webp|gif)$/.test(mime)) return { error: "imageMediaType must be image/jpeg, image/png, image/webp or image/gif." };
    if (b64.length > 14 * 1024 * 1024) return { error: "imageBase64 is too large (10 MB at most)." };
    out.imageBase64 = b64;
    out.imageMediaType = mime;
    if (raw.imageFilename != null) out.imageFilename = String(raw.imageFilename).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  }
  const card = raw.cardDetails ?? raw.card_details;
  if (card != null) {
    if (Array.isArray(card) || typeof card !== "object") return { error: "cardDetails must be an object (for example { set: ..., number: ... })." };
    if (JSON.stringify(card).length > 4000) return { error: "cardDetails is too large (4,000 characters of JSON at most)." };
    out.cardDetails = card;
  }
  return { product: out };
}

const LISTING_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;

function parseListingSaveArgs(a: any): { item?: any; error?: string } {
  const raw = a && typeof a === "object" ? a : {};
  const input = raw.input && typeof raw.input === "object" ? raw.input : (raw && typeof raw === "object" && Object.keys(raw).length ? raw : null);
  if (!input) return { error: 'Give me the listing input, for example {"input":{"title":"Nike Hoodie","price":"32","description":"..."}}.' };
  if (JSON.stringify(input).length > 200000) return { error: "The input is too large (200 KB at most)." };
  let outputs = Array.isArray(raw.outputs) ? raw.outputs : null;
  if (outputs && outputs.length > 50) return { error: "At most 50 generated outputs per listing." };
  if (outputs && JSON.stringify(outputs).length > 300000) return { error: "The outputs are too large (300 KB at most)." };
  const imageUrls = Array.isArray(raw.imageUrls) ? raw.imageUrls.filter((u: any) => typeof u === "string" && /^https?:\/\//i.test(u)).slice(0, 20) : [];
  const item: any = { input, outputs, imageUrls };
  if (raw.id != null) {
    const id = String(raw.id).trim();
    if (!LISTING_ID_RE.test(id)) return { error: "id must be 1-120 letters, digits, dots, dashes or underscores." };
    item.id = id;
  } else {
    item.id = null;
  }
  if (raw.sessionId != null) item.sessionId = String(raw.sessionId).slice(0, 120);
  return { item };
}

const JOB_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const YT_ID_RE = /^[A-Za-z0-9_@.-]{0,120}$/;

function parseChannelChannelArg(a: any): { channel?: any; error?: string } {
  const raw = a && typeof a === "object" ? (a.channel && typeof a.channel === "object" ? a.channel : a) : {};
  const id = String(raw.id || "").trim();
  if (!CHANNEL_ID_RE.test(id)) return { error: "channel.id is required (letters, digits, dots, dashes, underscores; up to 80)." };
  const name = String(raw.name || "").trim();
  if (!name) return { error: "channel.name is required." };
  if (name.length > 200) return { error: "channel.name must be 200 characters or fewer." };
  const channel: any = { id, name };
  for (const [key, max] of [["styleNotes", 2000], ["footer", 500], ["group", 80], ["description", 1000], ["account", 120], ["status", 40]] as Array<[string, number]>) {
    if (raw[key] != null) channel[key] = String(raw[key]).slice(0, max);
  }
  if (Array.isArray(raw.tags)) {
    channel.tags = raw.tags.slice(0, 20).map((t: any) => String(t || "").slice(0, 80));
  }
  if (JSON.stringify(channel).length > 16000) return { error: "channel is too large." };
  return { channel };
}

export type BuddyDeps = {
  tenantId?: string;
  listProducts: () => Promise<Product[]>;
  searchStockPhotosForSku?: (sku: string) => Promise<any>;
  keyStationAction?: (action: string, payload: Record<string, unknown>) => Promise<any>;
  listNewEbayListings?: (tenantId?: string) => Promise<any[]>;
  /** The signed-in user's id (user-scoped social credentials). */
  userId?: string;
  /** List this user's connected YouTube channels (safe metadata, never tokens). */
  listYouTubeChannels?: () => Promise<any[]>;
  /** Hand the Google sign-in link to add one more YouTube channel. */
  startYouTubeChannelConnection?: () => Promise<{ authUrl: string | null; error?: string }>;
  /** Choose or change which connected YouTube channel a video draft goes to (stored with the draft). */
  setVideoDraftChannel?: (draftId: string, channelId: string) => Promise<{ ok: boolean; draft?: any; error?: string }>;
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
  /** Stock commercials catalogue, buy banner settings, and My Styles (same store as /api/stock-commercials). */
  probeStockBackgrounds?: () => any[];
  readStockBanner?: () => any;
  saveStockBanner?: (banner: any) => any;
  listStockStyles?: () => any[];
  saveStockStyle?: (style: any) => any;
  deleteStockStyle?: (styleId: string) => boolean;
  /** Video drafts, channels, local commercials, weekly video calendar, and eBay listing videos. */
  listVideoChannels?: () => Promise<any[]>;
  getVideoCategoryMapping?: () => Promise<Record<string, string>>;
  createVideoDraft?: (input: any) => Promise<any>;
  writeSpokenScript?: (input: any) => Promise<any>;
  synthesizeVoiceover?: (input: any) => Promise<any>;
  buildTimedCaptions?: (input: any) => any;
  getVideoDraft?: (id: string) => Promise<any | null>;
  approveVideoDraft?: (id: string) => Promise<any | null>;
  declineVideoDraft?: (id: string, reason?: string) => Promise<any | null>;
  scheduleVideoDraft?: (id: string, scheduledFor: string | null) => Promise<any | null>;
  updateVideoDraft?: (id: string, updates: Record<string, any>) => Promise<any | null>;
  resolveVideoSiteConnections?: (draft: any) => Promise<Record<string, any>>;
  previewVideoSiteVariant?: (variant: any, draft: any) => Promise<any>;
  makeLocalCommercial?: (sku: string) => Promise<any>;
  getSavedVideoCalendar?: (weekStart: string) => Promise<any | null>;
  buildWeeklyVideoCalendar?: (input: {
    products: any[];
    orders: any[];
    channels: any[];
    categoryMapping: Record<string, string>;
    learnLoop: any;
    weekStart: string;
  }) => Promise<any>;
  listEbayListingVideos?: (listing: any) => Promise<{ listingKey: string; videos: any[]; job: any }>;
  previewEbayListingVideo?: (input: { listing: any; videoPath: string }) => Promise<any>;
  pollEbayListingVideo?: (input: { listing: any; idempotencyKey?: string }) => Promise<any>;
  previewVideoDraftForEbay?: (input: { draftId: string; listingOverride?: any }) => Promise<any>;
  pollVideoDraftEbayStatus?: (input: { draftId: string; idempotencyKey?: string; listingOverride?: any }) => Promise<any>;
  /** Accounts, Connections checklist, Auto-reconnect, Pinterest boards, and Key-Keeper alerts (never returns secrets/tokens). */
  getConnectionHealth?: () => Promise<any>;
  loadConnectionProof?: () => Promise<any>;
  listSocialAccountStatuses?: () => Promise<any[]>;
  getPinterestStatusSummary?: () => Promise<any>;
  testChannelConnection?: (channel: string) => Promise<any>;
  autoReconnectRefresh?: (options?: { platforms?: string[]; socialPlatforms?: string[] }) => Promise<any>;
  listSigninSites?: () => Promise<any[]>;
  getSigninSite?: (siteId: string) => Promise<any | null>;
  checkSigninSite?: (site: any) => Promise<{ status: string; detail: string }>;
  saveSigninSiteStatus?: (siteId: string, status: string) => Promise<any>;
  signinCheckPaceMs?: number;
  listPinterestBoards?: () => Promise<{
    connected: boolean;
    boards: Array<{ id: string; name: string; description?: string; privacy?: string }>;
    selectedBoardId: string | null;
    selectedBoardName?: string | null;
    error?: string;
    reasonCode?: string;
    fixUrl?: string;
  }>;
  selectPinterestBoard?: (boardId: string) => Promise<{
    ok: boolean;
    selectedBoardId?: string;
    boardName?: string | null;
    error?: string;
    reasonCode?: string;
    fixUrl?: string;
  }>;
  readKeyKeeperAlerts?: () => Promise<any[]>;
  runConnectionChecker?: () => Promise<any>;
  readSocialAccountChecks?: () => Promise<any>;
  runSocialAccountChecks?: (() => Promise<any>) | null;
  readPostingPhoneAlerts?: () => Promise<any>;
  runPostingPhoneAlerts?: () => Promise<any>;
  loadConnectionKeyStatuses?: () => Promise<any>;
  retestConnectionKey?: ((siteId: string) => Promise<any>) | null;
  /** Money, orders, costs, stock sync, stock alerts, repricing (suggest-only), shipping plans, and weekly mission decisions. */
  getOrderById?: (orderId: string) => Promise<any | null>;
  loadTrueProfit?: (opts?: { days?: number }) => Promise<{
    financeStatus: string;
    financeDetail: string | null;
    weeks: any[];
    sales: any[];
    unsure: any[];
  }>;
  decideSaleMatch?: (id: string, action: "confirm" | "reject") => Promise<any>;
  readBuyList?: () => Promise<any[]>;
  setItemCost?: (sku: string, cost: number) => Promise<any | null>;
  getStockSyncStatus?: () => Promise<{
    lastSync: any;
    syncHistory: any[];
    marketplaceInventoryCounts: Record<string, number> | null;
    schedule: any;
    localReport: any;
  }>;
  runEbayStockSync?: (opts?: { dryRun?: boolean; trigger?: string }) => Promise<any>;
  runShopifyStockSync?: (opts?: { trigger?: string }) => Promise<any>;
  runWhatnotStockSync?: (opts?: { trigger?: string }) => Promise<any>;
  previewOutboundStockSync?: (site: "facebook" | "instagram" | "shopify", product: any) => Promise<any>;
  listStockAlerts?: () => Promise<{ alerts: any[]; unreadCount: number }>;
  updateStockAlert?: (input: { action: string; id?: string }) => Promise<any>;
  getStockAlertSettings?: () => Promise<{ settings: { threshold: number; email_enabled: boolean }; emailAvailable: boolean }>;
  updateStockAlertSettings?: (input: { threshold: number; email_enabled: boolean }) => Promise<{ settings: { threshold: number; email_enabled: boolean }; emailAvailable: boolean }>;
  getRepricingSnapshot?: () => Promise<any>;
  configureRepricingMargin?: (marginPct: number) => Promise<void>;
  declineRepricingSuggestion?: (id: string) => Promise<any>;
  getShippingPlanSnapshot?: () => Promise<{ snapshot: any; dailyLabelCap: number | null; spentToday: number }>;
  declineShippingPlan?: (planId: string) => Promise<any>;
  /** Current proposed weekly mission + stored approval status. */
  getWeeklyMission?: () => Promise<{ mission: any; record?: any }>;
  approveWeeklyMission?: () => Promise<any>;
  declineWeeklyMission?: () => Promise<any>;
  now?: () => number;
  priceCheck?: (title: string) => Promise<any>;
  /** Free local background cutout of a product photo URL (Photo Studio Step 1). */
  removePhotoBackground?: (input: { photoUrl: string; backgroundId?: string; edit?: { brightness?: number; contrast?: number; rotate?: number; cropAspect?: string } }) => Promise<any>;
  /** Reads one item photo into a listing draft preview (shared with /api/buddy/photo). */
  analyzeListingPhoto?: (input: { imageBase64: string; mediaType: string; cost: number | null }) => Promise<any>;
  /** Photo -> variation draft analysis/grouping/edit (shared with /api/buddy/variation). Never posts. */
  analyzeVariationPhotos?: (input: { action: string; photos?: Array<{ imageBase64: string; mediaType?: string; index?: number }>; startIndex?: number; analyses?: any[]; draft?: any; instruction?: string; correction?: string }) => Promise<any>;
  /** Paid product-image analysis shared with /api/inventory/analyze-product-image. */
  analyzeProductPhoto?: (input: { imageBase64: string; imageMediaType: string }) => Promise<any>;
  /** Paid photo -> ProductInfo extraction shared with /api/extract-from-photo. */
  extractProductFromPhoto?: (input: { imageBase64: string; imageMediaType: string }) => Promise<any>;
  /** Universal product analyzer (free-first) shared with /api/omni-lister/analyze. */
  omniAnalyze?: (input: { type: string; query?: string; imageBase64?: string; imageMediaType?: string }) => Promise<any>;
  /** AIDA ad copy + commercial mission shared with /api/omni-lister/copywrite. Never posts. */
  omniCopywrite?: (input: { name: string; description?: string; price?: number | string; sku?: string; image_url?: string | null; cutout_url?: string | null; reviews?: any; variantIndex?: number; aspect?: string }) => Promise<any>;
  /** Full reseller scan via the shared pipeline (dryRun — stores nothing) shared with /api/analyze and /api/scan. */
  resellerScan?: (input: { photos: Array<{ imageBase64: string; mediaType?: string; fileName?: string }>; barcode?: string; titleHint?: string }) => Promise<any>;
  /** Omni-Lister URL ingest (read-only; never downloads images) shared with /api/omni-lister/ingest-url. */
  omniIngestUrl?: (input: { url: string }) => Promise<any>;
  /** Post-everything dry-run preview shared with /api/post-everything. Live posting happens only via a confirm card. */
  postEverythingPreview?: (input: { productInfo: any; marketplaces: string[] }) => Promise<any>;
  /** Manual-channel copy-paste listing packages shared with /api/channels/manual-package. Nothing is posted. */
  manualListingPackage?: (input: { product: any; platforms?: string[] }) => Promise<any>;
  /** Saved generated listings (App Router /api/listings, lib/store.js). Read-only list/get. */
  listingsList?: (input: { id?: string; sessionId?: string }) => Promise<any>;
  /** Signed download URL for a Card Vault reel (read-only) shared with /api/card-vault/[id]/reel GET. */
  cardReelUrl?: (input: { cardId: string }) => Promise<any>;
  /** Channel-videos list + category mapping (read-only) shared with /api/channel-videos GET. */
  channelVideosList?: () => Promise<any>;
  /** Commercial job status (tenant-scoped read) shared with /api/commercials GET. */
  commercialJobStatus?: (input: { jobId: string }) => Promise<any>;
  /** Lot drafts (private group listings). Reads used to build lot Confirm cards; writes happen only via confirmed handlers. */
  listLots?: () => Promise<any[]>;
  getLot?: (input: { lotId: string }) => Promise<any>;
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
  | { type: "omni_save_product"; product: any; summary: string }
  | { type: "post_everything_live"; product: any; marketplaces: string[]; photoDataUrl?: string; summary: string }
  | { type: "storefront_offer_action"; action: "publish" | "end"; offerId: string; summary: string }
  | { type: "manual_status_mark"; sku: string; marketplace: string; status: string; listingUrl?: string; listingId?: string; notes?: string; summary: string }
  | { type: "intake_run"; summary: string }
  | { type: "inventory_save"; product: any; summary: string }
  | { type: "listing_save"; item: { id?: string | null; sessionId?: string; input: any; outputs: any; imageUrls?: string[] }; summary: string }
  | { type: "listing_delete"; id: string; title?: string; summary: string }
  | { type: "card_reel_render"; cardId: string; summary: string }
  | { type: "channel_video_save"; channel: any; summary: string }
  | { type: "channel_category_mapping"; categoryMapping: Record<string, string>; summary: string }
  | { type: "channel_connection_update"; channelId: string; youtubeChannelId?: string | null; status?: string | null; summary: string }
  | { type: "channel_video_delete"; channelId: string; name?: string; summary: string }
  | { type: "commercial_job_create"; listingId: string; images: string[]; productName?: string; description?: string; price?: number | null; sessionId?: string; summary: string }
  | { type: "lot_create"; title: string; price: number; memberSkus: string[]; groupPhotoUrl: string; summary: string }
  | { type: "lot_edit"; lotId: string; operation: "add_member" | "remove_member" | "set_price" | "set_group_photo" | "set_title" | "undo"; memberSku?: string; price?: number; groupPhotoUrl?: string; title?: string; summary: string }
  | {
      type: "store_edit";
      sku: string;
      title: string;
      changes: Record<string, boolean | number | string>;
      summary: string;
    }
  | { type: "set_parcel"; sku: string; title: string; changes: Record<string, number>; summary: string }
  | { type: "set_label_cap"; amountUsd: number; summary: string }
  | {
      type: "render_styleframe";
      cutoutUrl: string;
      preset: string;
      renderAction: string;
      sku: string;
      summary: string;
    }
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
      type: "variation_ebay_action";
      operation: "post" | "pullBack" | "editOption" | "linkStock";
      groupId?: string; parentSku?: string; itemId?: string; sku?: string;
      check: string; title: string; price?: string; quantity?: number; summary: string;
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
        handGrouped?: boolean;
        brand?: string | null;
        variationAspect?: string | null;
        specifics?: Record<string, string>;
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
  | {
      type: "send_video_to_shelfline";
      draftId: string;
      channelId: string;
      channelName: string;
      title: string;
      summary: string;
    }
  | {
      type: "ebay_listing_video_send";
      draftId?: string | null;
      listing: {
        listingId?: string | null;
        sku?: string | null;
        offerId?: string | null;
        title?: string | null;
        slug?: string | null;
        listedOnEbay?: boolean;
      };
      listingKey: string;
      videoPath: string;
      videoName: string;
      videoSha256: string;
      summary: string;
    }
  | {
      type: "pinterest_create_board";
      name: string;
      description?: string;
      summary: string;
    }
  | {
      type: "disconnect_account";
      platform: string;
      kind: "marketplace" | "pinterest" | "social";
      label: string;
      summary: string;
    }
  | {
      type: "order_update";
      orderId: string;
      marketplaceOrderId?: string | null;
      marketplace?: string;
      changes: Record<string, string | null>;
      summary: string;
    }
  | {
      type: "outbound_stock_sync";
      site: "facebook" | "instagram" | "shopify";
      sku: string;
      title: string;
      summary: string;
    }
  | {
      type: "shipping_decision";
      id: string;
      decision: "approve" | "decline";
      marketplaceOrderId?: string | null;
      carrier?: string | null;
      labelCost?: number | null;
      summary: string;
    }
  | {
      type: "stock_photo_use";
      sku: string;
      index: number;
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
  "variation_ebay_status",
  "propose_variation_ebay_post",
  "propose_variation_ebay_pullback",
  "propose_variation_ebay_edit",
  "propose_variation_ebay_stock_link",
  "propose_add_draft_photos",
  "draft_ebay_matches",
  "propose_draft_edit",
  "variation_drafts_list",
  "propose_group_variation",
  "propose_variation_draft_edit",
  "propose_approve_draft",
  "card_draft_preview",
  "stock_commercial_options",
  "stock_commercial_banner",
  "stock_commercial_styles",
  "write_video_script",
  "generate_voiceover",
  "generate_captions",
  "make_video_draft",
  "video_drafts_list",
  "video_draft_manage",
  "video_draft_channel",
  "propose_send_video_to_shelfline",
  "video_calendar",
  "ebay_listing_video",
  "propose_ebay_listing_video",
  "propose_video_draft_to_ebay",
  "connected_accounts_status",
  "signin_checklist",
  "reconnect_account",
  "pinterest_connect",
  "pinterest_boards",
  "key_keeper_alerts",
  "social_account_checks",
  "posting_phone_alerts",
  "connection_keys",
  "propose_disconnect_account",
  "orders_list",
  "propose_order_update",
  "sales_profit_summary",
  "set_item_cost",
  "stock_counts_and_sync_status",
  "run_stock_sync",
  "propose_outbound_stock_sync",
  "stock_alerts",
  "repricing_suggestions",
  "shipping_plan",
  "propose_shipping_label",
  "ebay_sold_link",
  "inventory_summary",
  "inventory_search",
  "stock_photo_finder",
  "key_station",
  "new_ebay_listings",
  "youtube_channels",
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
  "photo_background_remove",
  "propose_styleframe_render",
  "photo_listing_draft",
  "variation_photos_preview",
  "analyze_product_photo",
  "extract_product_from_photo",
  "omni_analyze",
  "omni_copywrite",
  "reseller_scan",
  "omni_ingest_url",
  "omni_save_product",
  "post_everything_preview",
  "propose_post_everything",
  "propose_storefront_action",
  "manual_listing_package",
  "propose_manual_status",
  "propose_intake_run",
  "propose_inventory_save",
  "listings_list",
  "propose_listing_save",
  "propose_listing_delete",
  "card_reel_url",
  "propose_card_reel",
  "channel_videos_list",
  "propose_channel_video_save",
  "propose_channel_category_mapping",
  "propose_channel_connection_update",
  "propose_channel_video_delete",
  "commercial_job_status",
  "propose_commercial_job",
  "lot_create",
  "lot_edit",
  "lot_preview",
  "lot_video_draft",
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
  // Solo id plus hand-grouped groupId/parentSku use this same read-only route.
  lounge_ebay_preview: ["/api/intake/ebay-preview"],
  ebay_shipping_policy: ["/api/intake/ebay-shipping"],
  propose_lounge_ebay_post: ["/api/intake/ebay-post"],
  variation_ebay_status: ["/api/intake/ebay-variation"],
  propose_variation_ebay_post: ["/api/intake/ebay-post", "/api/intake/ebay-variation"],
  propose_variation_ebay_pullback: ["/api/intake/ebay-variation"],
  propose_variation_ebay_edit: ["/api/intake/ebay-variation"],
  propose_variation_ebay_stock_link: ["/api/intake/ebay-variation"],
  propose_add_draft_photos: ["/api/intake", "/api/intake/bulk", "/api/uploads/image", "/api/stock"],
  stock_photo_finder: ["/api/stock/find-photo"],
  key_station: ["/api/buddy/key-station"],
  new_ebay_listings: ["/api/inventory/new-ebay-listings"],
  youtube_channels: ["/api/social/youtube/select-channel"],
  draft_ebay_matches: ["/api/intake/matches"],
  propose_draft_edit: ["/api/stock", "/api/intake/matches"],
  variation_drafts_list: ["/api/intake/group-drafts", "/api/listings/variation-drafts"],
  propose_group_variation: ["/api/intake/combine", "/api/listings/variation-drafts"],
  propose_variation_draft_edit: ["/api/intake/group-drafts", "/api/listings/variation-drafts"],
  propose_approve_draft: ["/api/stock", "/api/intake/group-drafts", "/api/intake/decide"],
  card_draft_preview: ["/api/channels/ebay/card-draft-preview"],
  stock_commercial_options: ["/api/stock-commercials"],
  stock_commercial_banner: ["/api/stock-commercials"],
  stock_commercial_styles: ["/api/stock-commercials"],
  write_video_script: ["/api/video-drafts"],
  generate_voiceover: ["/api/video-drafts"],
  generate_captions: ["/api/video-drafts"],
  make_video_draft: ["/api/video-drafts", "/api/social/make-commercial"],
  video_drafts_list: ["/api/video-drafts", "/api/video-drafts/[id]"],
  video_draft_manage: ["/api/video-drafts/[id]", "/api/video-drafts/[id]/variants"],
  video_draft_channel: ["/api/video-drafts/[id]", "/api/video-drafts/youtube-channels"],
  propose_send_video_to_shelfline: ["/api/shelfline/drafts"],
  video_calendar: ["/api/video-calendar"],
  ebay_listing_video: ["/api/channels/ebay/listing-video"],
  propose_ebay_listing_video: ["/api/channels/ebay/listing-video"],
  propose_video_draft_to_ebay: ["/api/channels/ebay/listing-video", "/api/video-drafts/[id]"],
  connected_accounts_status: [
    "/api/buddy/connection-health",
    "/api/channels/test",
    "/api/channels/facebook/test",
    "/api/channels/pinterest/status",
  ],
  signin_checklist: [
    "/api/signin/sites",
    "/api/signin/check",
    "/api/signin/check-all",
  ],
  pinterest_connect: ["/api/channels/pinterest/connect", "/api/channels/pinterest/callback"],
  pinterest_boards: ["/api/channels/pinterest/boards"],
  key_keeper_alerts: ["/api/checker"],
  social_account_checks: ["/api/buddy/social-check"],
  posting_phone_alerts: ["/api/buddy/social-check"],
  connection_keys: ["/api/buddy/connection-keys"],
  propose_disconnect_account: [
    "/api/channels/amazon/disconnect",
    "/api/channels/ebay/disconnect",
    "/api/channels/etsy/disconnect",
    "/api/channels/pinterest/disconnect",
    "/api/channels/shopify/disconnect",
    "/api/channels/tiktok-shop/disconnect",
    "/api/channels/whatnot/disconnect",
    "/api/social/disconnect",
  ],
  orders_list: ["/api/orders", "/api/orders/[id]"],
  propose_order_update: ["/api/orders/[id]"],
  sales_profit_summary: ["/api/costs/profit", "/api/costs"],
  set_item_cost: ["/api/costs"],
  stock_counts_and_sync_status: ["/api/inventory/ebay-sync-status"],
  run_stock_sync: ["/api/inventory/sync-ebay", "/api/inventory/sync-shopify"],
  propose_outbound_stock_sync: [
    "/api/inventory/sync-facebook",
    "/api/inventory/sync-instagram",
    "/api/inventory/sync-shopify-outbound",
  ],
  stock_alerts: ["/api/stock-alerts", "/api/stock-alert-settings"],
  repricing_suggestions: ["/api/buddy/repricing"],
  shipping_plan: ["/api/market/shipping"],
  weekly_mission: ["/api/mission"],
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
  photo_background_remove: ["/api/omni-lister/remove-bg"],
  propose_styleframe_render: ["/api/omni-lister/styleframe"],
  photo_listing_draft: ["/api/buddy/photo"],
  variation_photos_preview: ["/api/buddy/variation"],
  analyze_product_photo: ["/api/inventory/analyze-product-image"],
  extract_product_from_photo: ["/api/extract-from-photo"],
  omni_analyze: ["/api/omni-lister/analyze"],
  omni_copywrite: ["/api/omni-lister/copywrite"],
  reseller_scan: ["/api/analyze", "/api/scan"],
  omni_ingest_url: ["/api/omni-lister/ingest-url"],
  omni_save_product: ["/api/omni-lister/save"],
  post_everything_preview: ["/api/post-everything"],
  propose_post_everything: ["/api/post-everything"],
  propose_storefront_action: ["/api/storefronts/action"],
  manual_listing_package: ["/api/channels/manual-package"],
  propose_manual_status: ["/api/channels/manual-status"],
  propose_intake_run: ["/api/intake/run"],
  propose_inventory_save: ["/api/inventory"],
  listings_list: ["/api/listings"],
  propose_listing_save: ["/api/listings"],
  propose_listing_delete: ["/api/listings"],
  card_reel_url: ["/api/card-vault/[id]/reel"],
  propose_card_reel: ["/api/card-vault/[id]/reel"],
  channel_videos_list: ["/api/channel-videos"],
  propose_channel_video_save: ["/api/channel-videos"],
  propose_channel_category_mapping: ["/api/channel-videos"],
  propose_channel_connection_update: ["/api/channel-videos"],
  propose_channel_video_delete: ["/api/channel-videos"],
  commercial_job_status: ["/api/commercials"],
  propose_commercial_job: ["/api/commercials"],
  lot_preview: ["/api/lots/preview"],
  // Lot commercial drafts are built with lib/videoDraft.js — the same pipeline POST /api/video-drafts uses (draft-only).
  lot_video_draft: ["/api/video-drafts"],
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
- lounge_ebay_preview {"id":"optional exact Lounge solo item id","groupId":"optional approved hand-grouped Lounge group id or key","parentSku":"optional approved hand-grouped stock variation parent SKU"} : read-only See what eBay will show for one approved solo or hand-grouped variation draft; shows each option name/photo/price/quantity, eBay's one varying aspect (Type or Style), 2–250 options and photo-per-option rules, and plain problems. Never posts; refuses unapproved, automatic or already-listed variations.
- ebay_shipping_policy {"policyId":"optional eBay shipping policy id"} : with no policyId, reads the saved shipping policy choice and available eBay shipping policies; with a policyId, saves that shipping policy locally for all Lounge drafts (eBay is not changed).
- propose_lounge_ebay_post {"id":"exact Lounge item id"} : dry-run check and prepare ONE Confirm card to put an approved Lounge draft live on eBay only. Never auto-posts, never touches any other site, and never allows blocked items.
- variation_ebay_status {"groupId":"optional Lounge group id or key","parentSku":"optional stock variation parent SKU"} : read-only live eBay variation status and options, including each option's price/quantity and the saved listing ID. No eBay writes.
- propose_variation_ebay_post {"groupId":"optional approved hand-grouped Lounge group id or key","parentSku":"optional approved hand-grouped stock variation parent SKU"} : dry-run and prepare ONE Confirm card to post ONE eBay Inventory API multi-variation listing with each option's own photo/price/quantity. eBay only; refuses unapproved, automatic, already-listed and forbidden items. Never auto-posts or touches another site.
- propose_variation_ebay_pullback {"groupId":"optional Lounge group id or key","parentSku":"optional stock variation parent SKU"} : prepare ONE Confirm card to end the whole live eBay inventory item group; nothing ends before Confirm and no other site is touched.
- propose_variation_ebay_edit {"groupId":"optional Lounge group id or key","parentSku":"optional stock variation parent SKU","itemId":"optional Lounge option id","sku":"optional option SKU","price":12.50,"quantity":2} : prepare ONE Confirm card to change one live eBay option's exact owner-given price and/or whole quantity (0 is allowed). Never edits before Confirm or touches another site.
- propose_variation_ebay_stock_link {"groupId":"optional Lounge group id or key","parentSku":"optional stock variation parent SKU"} : prepare ONE Confirm card to retry the local stock linkage for an already-live eBay group when it needs attention; never posts again or touches another site.
- propose_add_draft_photos {"sku":"optional stock sku","intakeId":"optional Lounge draft id","photos":["https://..."],"photoSets":[{"photos":["https://..."]}],"photoDataUrl":"optional data:image/...","replace":false} : propose adding/uploading photos to a stock draft, adding photos to a Lounge draft, or queuing one/bulk photo sets into Lounge intake. Always waits for a Confirm card; nothing uploads or saves before Confirm.
- draft_ebay_matches {"id":"optional Lounge draft id","sku":"optional stock sku","query":"optional search words"} : read-only lookup of live eBay listings matching a draft (title, category, condition, seller, and asking price as a suggestion only). Never changes a draft or sets a price.
- propose_draft_edit {"sku":"optional stock sku","intakeId":"optional Lounge draft id","title":"...","price":12.50,"condition":"...","brand":"...","category":"...","description":"...","location":"...","quantity":1,"cost":5,"specifics":{"Brand":"Hot Wheels"},"matchItemId":"optional eBay itemId to copy setup only"} : propose editing title, specifics, condition, or Joshua's explicitly given price on a draft, or copying setup (title/category/condition/specifics, never photos/description/price) from an eBay match. Prices are suggest-never-set unless Joshua gave the exact number. Always waits for a Confirm card.
- variation_drafts_list {"parentSku":"optional stock variation parent_sku","groupId":"optional Lounge group draft id"} : read-only view of Lounge variation group drafts and saved stock variation listing drafts. Never groups or changes anything.
- propose_group_variation {"intakeIds":["id1","id2"],"skus":["SKU1","SKU2"],"title":"optional group title","variations":[{"name":"...","quantity":1,"price":null}]} : group ONLY the specific items Joshua explicitly named (at least 2) into ONE private variation listing draft. Never auto-groups. Prices stay suggestions unless Joshua gave exact numbers. Always waits for a Confirm card and never posts live.
- propose_variation_draft_edit {"groupId":"optional Lounge group id","groupKey":"optional group key","parentSku":"optional variation parent_sku","operation":"editTitle|removeVariation|splitToSolo|editPrice|editLocation|deleteVariationDraft","itemId":"optional variation item id","title":"...","price":null,"location":"..."} : propose editing a Lounge group draft (title, remove/split option, suggested price, location) or deleting an unpublished variation draft. Always waits for a Confirm card; never posts live.
- propose_approve_draft {"sku":"optional stock sku","groupId":"optional Lounge group id","intakeId":"optional Lounge item id","operation":"approve|unapprove|archive|restore"} : propose approving (or unapproving/archiving/restoring) a stock draft, Lounge group draft, or Lounge solo draft. Marks private draft status only — never posts live, always waits for a Confirm card, and blocks forbidden items.
- card_draft_preview {"kind":"single|lot","card":{...},"cards":[{...}]} : read-only preview of what eBay will show for a single trading card or raw card lot draft (title, category, condition descriptors, offer payload, fee estimate, and missing/blocked errors). Makes no eBay calls and never posts.
- stock_commercial_options {"category":"optional cards|comics|diecast|figures|other","sku":"optional stock sku","skus":["optional skus"]} : read-only view of the two Make video options ("Just this item" vs "Stock commercial"), categories, backgrounds and render status, current buy banner ("We buy cards") settings, My Styles, and optional placement preview check.
- stock_commercial_banner {"action":"read|save","mode":"off|start-end|whole","category":"optional cards|comics|diecast|figures|other","text":"optional banner text like WE BUY CARDS","texts":{"cards":"WE BUY CARDS"},"contactLine":"optional contact line"} : read or save the "We buy cards" buy banner toggle and wording for stock commercials. Local draft setting only; never posts or spends.
- stock_commercial_styles {"action":"list|save|delete","category":"optional category","styleId":"optional style id","name":"style name","backgroundId":"cards-holo-sweep-1","introText":"...","outroText":"...","fontSize":"small|medium|big","speed":"calm|normal|fast","voice":"michael|bella|adam","captionStyle":{"size":"medium|big|extra","position":"lower|middle|top","color":"white|yellow|cyan"},"bannerMode":"off|start-end|whole","bannerText":"..."} : list, save, or delete reusable My Styles presets (including voice and caption style) for Stock commercials. Local setup only; never posts or spends.
- write_video_script {"sku":"optional single stock sku","skus":["optional 1 to 6 skus"],"item":{...},"items":[{...}],"channel":"optional Cards|Diecast|Main","targetSeconds":25,"hookVariantIndex":0} : write a 15-45 second spoken voiceover script (hook first, real item facts only, plain closing line, plus 3 hook variants) using the free model router with a plain template fallback. Never invents prices, rarity, or sales, never posts, and blocks forbidden items.
- generate_voiceover {"draftId":"optional video draft id","text":"optional spoken script text","voice":"optional michael|bella|adam","styleId":"optional My Styles id","speed":"optional calm|normal|fast"} : generate a free local CPU voiceover WAV file (Kokoro Apache 2.0, with Windows SAPI fallback) verified for duration and non-silent audio. Local file only; never posts or spends, and blocks forbidden items.
- generate_captions {"draftId":"optional video draft id","text":"optional spoken script text","audioDurationSeconds":"optional real audio duration","captionStyle":{"size":"medium|big|extra","position":"lower|middle|top","color":"white|yellow|cyan"},"styleId":"optional My Styles id"} : build phone-readable timed captions (and SRT) aligned to the spoken script and real voiceover length, and attach them to a video draft. Local only; never posts or spends, and blocks forbidden items.
- make_video_draft {"option":"just|stock|local_commercial","sku":"optional single stock sku","skus":["optional 1 or 3-6 skus"],"groupId":"optional Lounge group id","format":"short|walkthrough","channel":"optional Cards|Diecast|Main","category":"optional cards|comics|diecast|figures|other","backgroundId":"optional background id","styleId":"optional style id","styleName":"optional style name","introText":"optional","outroText":"optional","fontSize":"small|medium|big","speed":"calm|normal|fast","voice":"optional michael|bella|adam","voiceoverEnabled":true,"captionsEnabled":true,"captionStyle":{"size":"medium|big|extra","position":"lower|middle|top","color":"white|yellow|cyan"},"bannerMode":"off|start-end|whole","bannerText":"optional","scheduledFor":"optional YYYY-MM-DD"} : create a draft video using the exact Make video options ("just" = Just this item/these items, "stock" = Stock commercial single or 3-6 item roundup, or "local_commercial" = local MP4 commercial file) with Voiceover and Captions toggles (default on). Draft/local only — does not need a Confirm card, never publishes, and blocks forbidden items.
- video_drafts_list {"draftId":"optional exact draft id","status":"optional drafting|ready_for_review|approved|declined|published|failed","kind":"optional stock-commercial","limit":20} : read-only list or inspect of video drafts in the queue (including stock commercials, tracked links, schedules, and per-site variants).
- video_draft_manage {"draftId":"exact video draft id","action":"approve|decline|schedule|set_voice_captions|generate_variants|approve_variant|preview_variant","voiceoverEnabled":"optional boolean","captionsEnabled":"optional boolean","voice":"optional michael|bella|adam","captionStyle":"optional {size,position,color}","reason":"optional decline reason","scheduledFor":"optional YYYY-MM-DD or null to clear","site":"optional youtube|tiktok|instagram"} : approve (marks ready_for_review), decline, schedule/unschedule on the calendar, toggle Voiceover and Captions on a draft, or create/approve/preview YouTube Short, TikTok, and Instagram Reel draft variants. Draft-only in BossListers — never posts live.
- video_draft_channel {"action":"list","draftId":"optional exact draft id"} or {"action":"set","draftId":"exact video draft id","channelId":"connected YouTube channel id"} : list the connected YouTube channels (Cards, Diecast, or any channel Josh added) with safe metadata only, or choose/change which connected YouTube channel a video draft goes to. The pick is stored with the draft; the default comes from the item category and is always changeable; never uploads, posts, or touches tokens — publishing still waits for Josh's approval.
- propose_send_video_to_shelfline {"draftId":"exact approved/ready video draft id","channelId":"optional Shelfline channel id override"} : prepare ONE Confirm card to hand a ready video draft to Shelfline for review. Waits for Confirm before calling Shelfline.
- video_calendar {"action":"read|build","weekStart":"optional YYYY-MM-DD Monday"} : read this week's saved video calendar + stock commercial drafts + learn-loop best days, or run "Build my week" (action:"build") to generate draft-only video slots from real stock. Never publishes.
- ebay_listing_video {"action":"list|preview|poll","sku":"optional stock sku","listingId":"optional eBay listing id","offerId":"optional eBay offer id","draftId":"optional approved video draft id","videoPath":"optional commercial/upload video path for preview","idempotencyKey":"optional job key for poll"} : read-only list of commercials/videos for an eBay listing, dry-run preview check (zero eBay calls), or poll status of an uploaded video job (including approved video drafts).
- propose_ebay_listing_video {"sku":"optional stock sku","listingId":"optional eBay listing id","offerId":"optional eBay offer id","videoPath":"video path to attach"} : dry-run check and prepare ONE Confirm card to upload and attach a video to a LIVE eBay listing. Always waits for Confirm and blocks forbidden items.
- propose_video_draft_to_ebay {"draftId":"exact approved video draft id","sku":"optional stock sku","listingId":"optional eBay listing id","offerId":"optional eBay offer id"} : dry-run check eBay video rules (approved status, single eBay item, length, size, format, no outside links or contact info) and prepare ONE Confirm card to put an approved video draft (including stock commercials) on its eBay listing's videoIds. Never automatic; tracked links stay on social posts only; blocks forbidden items.
- connected_accounts_status {"channel":"optional single site like ebay, facebook, whatnot, pinterest, youtube"} : read-only live status of every connected marketplace and social account from /connected-accounts, with last real post/listing proof and 3-day expiry warnings (Amazon, Etsy, TikTok Shop shown as not_used). Never returns passwords or tokens.
- signin_checklist {"action":"list|check|check_all","siteId":"optional site id for check","group":"optional marketplace|social|ai|infrastructure|other"} : read the Connections (/connected-accounts) and Sign-in Hub (/signin) checklists, or check one/all sites' sign-in status. Never reads, types, or stores passwords, codes, or CAPTCHAs; browser sign-ins only hand Joshua the sign-in link.
- reconnect_account {"platform":"optional site name like ebay, pinterest, youtube, tiktok, x, or all","mode":"auto|refresh|link"} : run server-side auto-reconnect token refresh (lib/buddy/autoReconnect.js) where supported, check health/proof, and hand Joshua the one-tap browser sign-in link whenever human consent, password, code, or CAPTCHA is required. Never prints or stores tokens or passwords.
- pinterest_connect {"action":"connect|status"} : hand Josh the Pinterest browser sign-in link (he signs in himself), or show the saved connection and a fix link when the app is in Trial/unapproved. Never asks for, prints, or stores codes or tokens in chat.
- pinterest_boards {"action":"list|select|create","boardId":"optional board id","boardName":"optional board name to match","name":"optional new board name (1-50 chars)","description":"optional new board description"} : list Pinterest boards and current default board, pick/save a default Pinterest board locally, or prepare ONE Confirm card to create a new public Pinterest board. Never returns tokens.
- key_keeper_alerts {"action":"read|run_checker"} : read Connection Keeper / Key Keeper alerts (broken, expired, missing permissions, stale checks, 3-day expiry warnings, and missing server key NAMES only — never values), or run the live read-only Checker pass. Never flags unused sites (Amazon, Etsy, TikTok Shop).
- social_account_checks {"action":"read|check"} : read the last saved read-only check for every posting account (Facebook Page, Instagram, Threads, LinkedIn, Pinterest, TikTok, X, YouTube, Bluesky when connected), or run that cheap read-only check now (ONE safe who-am-I GET per account — never posts). Shows a plain-words reason (expired / needs sign-in again / app in Testing mode / missing board), when each account last worked, and the one-tap fix link. Amazon, Etsy and TikTok Shop are not used and are never checked. Never returns passwords or tokens.
- posting_phone_alerts {"action":"read|check"} : owner-only phone alert history (sent and fixed, never recipient or secrets), or run the real Step 2 posting-login checks now and send at most one alert per site per 24 hours through the existing phone path. Unreachable, unconnected and unused sites never alert; nothing is posted.
- connection_keys {"action":"status|test|add","site":"optional bonanza or facebook"} : paste-once key sites (Bonanza, Facebook Marketplace Page) — status shows whether a key is saved in the secure vault (last 4 characters only, where it is stored, last read-only test); test re-runs that cheap read-only check on the saved key (owner only); add hands Josh the Connections Add key steps. Keys are NEVER pasted, printed, or stored in chat, and Josh never edits .env files.
- propose_disconnect_account {"platform":"ebay|shopify|whatnot|pinterest|tiktok|twitter|youtube|threads|linkedin|instagram|facebook|etsy|amazon|tiktok-shop"} : prepare ONE Confirm card to disconnect a connected marketplace, Pinterest, or social account. Nothing disconnects before Josh presses Confirm.
- orders_list {"days":30,"status":"optional unshipped|paid|shipped|delivered|cancelled","marketplace":"optional ebay|shopify|whatnot","search":"optional text","orderId":"optional exact order id","limit":20} : read-only list or inspect of real sales and orders with per-site counts, paid revenue, and unshipped totals. Never changes orders or buys labels.
- propose_order_update {"orderId":"exact order id or marketplace order id","orderStatus":"optional pending|paid|processing|shipped|delivered|cancelled|refunded","trackingNumber":"optional tracking number","carrier":"optional carrier like USPS","notes":"optional note"} : prepare ONE Confirm card to save order status, tracking number, carrier, or notes locally. Nothing changes before Josh presses Confirm.
- sales_profit_summary {"action":"summary|missing_costs|confirm_match|reject_match","id":"optional unsure match id for confirm_match/reject_match"} : read cached true profit by week and per sale (item cost, eBay fees, shipping labels), list items missing costs with buy-list suggestions, or confirm/reject an unsure eBay sale match. Never calls eBay or posts anything.
- set_item_cost {"sku":"optional single sku","skus":["optional list of skus"],"cost":5.50} : save what Joshua paid for one or more items (products.cost) so true profit and margin floors work. Local cost only; never lists, posts, or sets a selling price.
- stock_counts_and_sync_status {"historyLimit":10} : read-only stock counts by stage and per marketplace, last stock sync run, recent sync history, local sync proof report, and automatic sync schedule.
- run_stock_sync {"site":"ebay|shopify|whatnot|all","dryRun":false} : run an inbound stock sync now (or dryRun:true to preview without writing) using the exact InventorySyncService runners. Reads marketplace stock into BossListers; never publishes live listings.
- propose_outbound_stock_sync {"site":"facebook|instagram|shopify","sku":"exact stock sku","dryRun":false} : preview (dryRun:true) or prepare ONE Confirm card to push one stock item live to Facebook Marketplace, Instagram Shop, or Shopify using the existing outbound sync connectors. Blocks forbidden items and never posts before Confirm.
- stock_alerts {"action":"list|mark_read|mark_unread|mark_all_read|archive|restore|clear_read|settings|update_settings","id":"optional alert uuid","threshold":2,"emailEnabled":false} : read or acknowledge low-stock alerts and read/update the low-stock alert threshold settings. Local settings only; never posts or spends.
- repricing_suggestions {"action":"list|decline|configure_margin","sku":"optional sku filter","id":"optional pending suggestion id to decline","marginPct":20} : SUGGESTIONS ONLY. Reads today's repricing suggestions and margin floor, lets Joshua decline a suggestion, or updates the minimum margin floor percentage. NEVER sets or applies a price — if Joshua wants to change a price, he must give the exact number and confirm via propose_price.
- shipping_plan {"action":"summary|risk|decline","planId":"optional pending plan id to decline","weightLb":1.2,"category":"optional category","fragile":false} : read today's Shippo/eBay shipping label plans, unshipped orders missing weight/box size, and daily label cap; estimate shipping risk profile; or decline a pending plan to keep it manual. Buys nothing.
- propose_shipping_label {"planId":"optional pending shipping plan id","orderId":"optional eBay marketplace order id"} : prepare ONE Confirm card to buy a pending Shippo shipping label and upload tracking to eBay. Refuses non-buyable estimates and cap overages; nothing is bought until Josh presses Confirm.
- ebay_sold_link {"query":"optional search words","sku":"optional stock sku","intakeId":"optional Lounge draft id","card":{"player":"...","set":"...","cardNumber":"..."}} : build the read-only "See sold on eBay" link (eBay Sold & Completed filter, plus card grade links when a card is given) so Joshua can check real sold listings himself. Never sets a price.
- inventory_summary {} : counts of items by stage and total units.
- inventory_search {"query":"words from the title","limit":10} : find items; returns sku, title, price, quantity, status.
- stock_photo_finder {"sku":"exact stock sku","action":"search|use","index":0} : find free stock photos for a NEW / New-with-tags stock item (Openverse + Wikimedia Commons commercial-use-allowed, plus existing catalog lookups), showing each candidate's source and licence in plain words. Used items get a plain warning instead — eBay needs real photos of used items. action:"use" with a candidate index prepares ONE Confirm card to make that photo photo 1 (Josh's own photos stay after it, never removed; source + licence saved with it). Nothing is ever applied automatically.
- key_station {"action":"status|start|continue","site":"youtube","mode":"signin|signup|reconnect"} : the Key Station in Buddy's browser (live page at /key-station). status reads the plain step list and any Waiting-for-YOU reason. start opens the sign-in/sign-up/reconnect walk-through in the browser — Josh asking (here or in the Station) IS the permission, so no Confirm card. Buddy fills only shop/business/category/public-contact fields from saved settings; a password comes only from the vault; one-time codes, CAPTCHAs, payment, terms and consent always wait for Josh himself in the browser window. Never put a password, code, or token in this tool — it refuses them.
- new_ebay_listings {"action":"status","sku":"optional exact sku"} : read-only list of eBay listings the scheduled stock sync picked up for the first time (photo, title, price, when first seen), each with its carry-over report: which other connected sites already got it, which are connected but were not carried (nothing copies a new eBay listing there automatically — Outbound sync or a Confirm card puts it there), which are not connected, and Amazon/Etsy/TikTok Shop as Not used. Never posts anything.
- youtube_channels {"action":"status"} : read-only list of Josh's connected YouTube channels (Cards, Diecast, brand accounts ...) with each channel's name, thumbnail and subscriber count — safe metadata only, never tokens. {"action":"start"} hands Josh the Google sign-in link for adding another channel; the channel pick itself happens in Connected accounts and never touches a token in chat. Never posts anything.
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
- propose_daily_photo {} : suggest one real active, published, in-stock item with a photo for a daily Facebook/Instagram post; requires a Confirm card. Pinterest photo pins can post after Josh signs in and picks a board in Connected accounts.
- propose_daily_short {} : suggest a real active, published, in-stock item and prepare a TikTok Inbox Short action; requires a Confirm card and a connected TikTok creator account.
- photo_background_remove {"sku":"...","backgroundId":"optional white|light-grey|soft-gradient|wood|marble|felt|black-display|original","brightness":100,"contrast":100,"rotate":0,"cropAspect":"optional free|1:1|4:3|3:2|16:9"} : free LOCAL cutout of that item's first real photo (rembg isnet-general-use/u2net on this computer; paid engines only if Joshua set his own key), optionally placed on a code-generated generic background with a soft contact shadow, and optionally edited with brightness/contrast percents (50-150), rotate (-45 to 45 degrees) and a center crop aspect. Returns the transparent cutout (and the background/edited versions when picked); the original photo is never altered. No cost.
- propose_styleframe_render {"action":"list"} or {"action":"render","cutoutUrl":"optional /cutouts/... web path, default /cutouts/wc-shorts-cutout.png","preset":"optional amazon_white|minimalist_dark|cyber_neon|luxury_warm|commercial_showcase|commercial_features (default amazon_white)","renderAction":"optional render_keyframes (default) | render_gif","sku":"optional folder name for the rendered files"} : list the six StyleFrame Studio presets, or render StyleFrame keyframes / a 360 turntable gif from a cutout image. Re-rendering a preset replaces that preset's previous keyframes in public/styleframes/<sku>/, so rendering needs Josh's Confirm card; the cutout itself and the original product photo are never altered.
- photo_listing_draft {"imageBase64":"...","imageMediaType":"image/jpeg|png|webp|heic|heif","cost":optional number} : read one item photo with the same code as the Buddy photo drop (/api/buddy/photo). Free providers by default; paid models only when Josh enabled paid buddies. Returns a draft preview (title, condition, fields) plus a per-channel listing preview with a price from verified sold comps held above the saved margin floor — never invented. Nothing is saved or posted; saving/listing happens through the usual Confirm cards.
- variation_photos_preview {"action":"analyze_chunk|suggest|group|edit","photos":[{"imageBase64":"...","mediaType":"...","index":0}],"startIndex":0,"analyses":[...],"draft":{...},"instruction":"...","correction":"..."} : analyze and group a stack of item photos into a variation-listing draft preview — the same code as the chat photo stack (/api/buddy/variation). Free providers only (paid models held). Up to 50 photos per batch, 8 per chunk. Nothing is saved or posted; variation posting is not offered here.
- analyze_product_photo {"imageBase64":"...","imageMediaType":"jpeg|png|gif|webp"} : Claude vision reads a product photo into product fields (title, condition, brand, sizes, materials, care, UPC, quantity) plus web lookup when unsure and sold/listed prices — the same code the Add-product page runs (/api/inventory/analyze-product-image). Spends paid Anthropic credits; only when Josh asks, sharing the ai-analyze budget with the page. Nothing is saved or posted.
- extract_product_from_photo {"imageBase64":"...","imageMediaType":"jpeg|png|gif|webp"} : fast paid Claude read of one photo into a validated ProductInfo (title, description, category, condition, price, key features, tags) — the same code the photo capture flow runs (//api/extract-from-photo). Spends paid Anthropic credits; only when Josh asks. Nothing is saved or posted.
- omni_analyze {"type":"image|text","query":"optional text/ASIN","imageBase64":"optional","imageMediaType":"optional image/jpeg"} : universal free-first product analyzer (local Ollama, then OpenRouter, then Anthropic only if the server key is set) — the same code the Omni-Lister page runs (/api/omni-lister/analyze). Shares the page’s ai-analyze budget. Nothing is saved, stored or posted.
- omni_copywrite {"name":"Product","description":"...","price":0,"sku":"...","variantIndex":0,"aspect":"9:16"} : AIDA direct-response ad copy and the 5-scene commercial mission with creative variants — the same code the Omni-Lister page runs (/api/omni-lister/copywrite). Free template fallback; writes nothing, posts nothing. Shares the page’s ai-copywrite budget.
- reseller_scan {"photos":[{"imageBase64":"...","mediaType":"image/jpeg","fileName":"front.jpg"}],"barcode":"optional UPC/EAN","titleHint":"optional"} : the full reseller scan pipeline (vision reads the photo, falls back to heuristics; same code as POST /api/analyze and /api/scan). Runs in preview mode — no photo is stored, no public URL is created, no listing or inventory row is written. Up to 5 photos, 12MB each, JPEG/PNG/WEBP only. Nothing is saved, stored or posted.
- omni_ingest_url {"url":"https://product-page-url"} : fetch a public product page (https-only, SSRF-guarded) and return its real title, price, brand, image link and reviews — the same ingest the Omni-Lister page uses (/api/omni-lister/ingest-url). Never guesses missing fields; never downloads images. Shares the page’s ingest-url budget. Nothing is saved, stored or posted.
- omni_save_product {"title":"...","price":0,"description":"...","brand":"...","sku":"...","image_url":"...","condition":"new","quantity_available":1,"metadata":{}} : save an Omni-Lister product to your inventory as an UNPUBLISHED draft — needs your Confirm card. If a row already exists for the SKU it is replaced and the previous values are shown in the confirmation so they can be put back. Blocked items are refused.
- post_everything_preview {"productInfo":{"title":"...","price":0,"id":"..."},"marketplaces":["ebay","etsy"]} : dry run of the upload-page flow (/api/post-everything). Every marketplace reports "skipped" — nothing is posted, hosted, written or charged. Same marketplace ids as the page.
- propose_post_everything {"productInfo":{"title":"...","price":0,"id":"..."},"marketplaces":["ebay","etsy"],"photoDataUrl":"optional data URL"} : prepare a LIVE post to real marketplaces for your Confirm card. Nothing happens until you tap Confirm; blocked items are refused; posting can’t be undone from here (the post checker verifies what went up).
- propose_storefront_action {"action":"publish|end","offerId":"numeric eBay offer id"} : prepare an eBay offer change (publish live, or end/withdraw) for your Confirm card. Owner only — uses the shared platform eBay account. Nothing happens until you tap Confirm.
- manual_listing_package {"sku":"BL-123","platforms":["facebook","mercari"]} or {"product":{...},"platforms":["depop"]} : build copy-paste listing packages (title, description, price, keywords, post URL, photo checklist) for the manual marketplaces — the same code the page uses (/api/channels/manual-package). Nothing is posted or saved anywhere; the CSV download stays on the page. Omit platforms to get them all.
- propose_manual_status {"sku":"BL-123","marketplace":"facebook","status":"posted|draft|ready_to_post|sold|ended","listingUrl":"https://...","listingId":"...","notes":"..."} : record a manual listing’s lifecycle on marketplace_listings — needs your Confirm card. Only the tracking row changes; nothing is posted anywhere. The previous status comes back with the confirmation.
- propose_intake_run {} : advance queued Lounge items through the intake pipeline (free models; paid only when the Lounge allows paid models) — needs your Confirm card. Drafts move forward only; nothing goes live; shares the page’s intake-run budget.
- propose_inventory_save {"sku":"BL-123","title":"Nike Hoodie","price":32,"quantity":1,"imageUrl":"https://... OR imageBase64"} : save a listing to your inventory as an UNPUBLISHED draft — needs your Confirm card. Blocked items are refused; if the SKU already exists, its previous values are returned with the confirmation.
- listings_list {"id":"optional listing id","sessionId":"optional chat session id"} : list your saved generated listings (or read one by id) — the same data /api/listings serves. Read-only; nothing is changed.
- propose_listing_save {"id":"omit to create, or pass to update","sessionId":"optional","input":{"title":"Nike Hoodie","price":"32"},"outputs":["optional pre-built outputs"],"imageUrls":["https://..."]} : save (or overwrite) a generated listing — needs your Confirm card. If you pass an existing id, the current listing comes back with the confirmation. Blocked items are refused.
- propose_listing_delete {"id":"listing id from listings_list"} : delete one saved listing — needs your Confirm card. The listing’s full contents come back with the confirmation so it can be restored.
- card_reel_url {"cardId":"card-xxxxxxxxxx"} : get a signed download URL (1 hour) for the Card Showcase reel already rendered for a card — the same read /api/card-vault/[id]/reel GET serves. Read-only.
- propose_card_reel {"cardId":"card-xxxxxxxxxx"} : render a NEW 12-second Card Showcase reel (Remotion) into your private vault — needs your Confirm card. 3 renders per hour. The previous reel stays in the vault untouched.
- channel_videos_list {} : list the creator channels and the category → channel mapping — the same read /api/channel-videos GET serves. Read-only.
- propose_channel_video_save {"channel":{"id":"my-channel","name":"My Channel","styleNotes":"...","tags":["..."],"group":"..."}} : save/update a creator channel — needs your Confirm card. Owner only: these are platform-wide settings. The previous channel config comes back with the confirmation.
- propose_channel_category_mapping {"categoryMapping":{"pokemon":"group-a","tools":"group-b"}} : save the category → channel mapping — needs your Confirm card. Owner only. The previous mapping comes back with the confirmation.
- propose_channel_connection_update {"channelId":"my-channel","youtubeChannelId":"UC...","status":"connected|pending|disconnected"} : link/unlink a channel’s YouTube connection — needs your Confirm card. Owner only. Previous values come back with the confirmation.
- propose_channel_video_delete {"channelId":"my-channel"} : DELETE a creator channel — needs your Confirm card. Owner only. Its full config comes back with the confirmation so it can be restored.
- commercial_job_status {"jobId":"commercial_..."} : read one commercial generation job (tenant-scoped) — the same read /api/commercials GET serves. Read-only.
- propose_commercial_job {"listingId":"listing-id","images":["https://..."],"productName":"...","description":"...","price":0} : queue a NEW commercial generation job for one of your listings — needs your Confirm card. Spends the video pipeline (when configured) and writes a commercial_jobs row; the listing must belong to you.
- lot_create {"title":"Lot of 5 2024 Mainline diecast cars","price":40,"memberSkus":["SKU1","SKU2"],"groupPhotoUrl":"https://..."} : create a PRIVATE lot draft — one price for everything together, quantity = the number of complete lots. Needs your Confirm card. Members must be real inventory items; the group photo (the shot with everything together) is required; photo order is group photo first, then every member's photos. Never posts; eBay listing preview only after a separate OK. Only use when Josh explicitly asks for a lot — never auto-group.
- lot_edit {"lotId":"lot-...","operation":"add_member|remove_member|set_price|set_group_photo|set_title|undo","memberSku":"optional","price":0,"groupPhotoUrl":"optional","title":"optional"} : change a private lot draft — add/remove a member, change the price, the title or the group photo, or undo the last change. Always your Confirm card; a lot always keeps at least 2 members and the previous state is returned for one-card undo. Never posts.
- lot_preview {"lotId":"lot-...","description":"optional","condition":"optional","categoryId":"optional eBay category id"} : DRY RUN of a private lot draft through the real eBay group-listing validator and preview (no eBay calls, nothing posted, XML never returned). Shows plain words: price, quantity, members, photo order, what is missing. Read-only; live posting stays behind PUBLISH_LIVE and your Approve.
- lot_video_draft {"lotId":"lot-...","youtubeChannelId":"optional connected channel id","scheduledFor":"optional YYYY-MM-DD"} : make a LOT COMMERCIAL video draft from one of your lot drafts — the group photo plays 2s, each item in the lot plays 2s, then a 2s closing card (AI Orchestra lot commercial maker). Draft-only in Video Drafts with the channel dropdown; never publishes. Refuses with plain words when the lot has no group photo or fewer than 2 member photos.
- video_suggestions {} : read the "What sold from video" scoreboard (views, likes and comments from Shelfline joined by tracked link) and plain rules-only suggestions (view rules need 5 posts, sales rules need 5 real sales in a group). Returns the top three videos by views and by sales plus one thing to do next — read those out in plain words.
- weekly_mission {"action":"optional read|approve|decline"} : read this week's proposed mission (built from real 7-day and 28-day sales, stock, video results, and Shelfline numbers) with each task's real number, sample size, and approval status, or approve/decline it when Joshua explicitly says so in chat (approving only creates local drafts and never posts live).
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

async function buddyVariation(a: VariationTarget, deps: BuddyDeps): Promise<{ group: GroupDraft | null; stock: any; items: IntakeItem[]; tenantId: string; target: VariationTarget; error?: string }> {
  const groupId = String(a.groupId || "").trim(), parentSku = String(a.parentSku || "").trim();
  const blank = { group: null, stock: null, items: [], tenantId: deps.tenantId || "", target: {} };
  if (Boolean(groupId) === Boolean(parentSku)) return { ...blank, error: "Pick one variation draft: groupId or parentSku." };
  if (groupId) {
    if (!deps.listGroupDrafts) return { ...blank, error: "Lounge group drafts are not available right now." };
    const group = (await deps.listGroupDrafts()).find((g) => g.id === groupId || g.groupKey === groupId) || null;
    if (!group) return { ...blank, error: "No such variation draft." };
    const items = deps.listLoungeItems ? (await deps.listLoungeItems()).filter((i) => group.variations.some((v) => v.itemId === i.id)) : [];
    return { group, stock: null, items, tenantId: deps.tenantId || group.tenantId || "", target: { groupId: group.id } };
  }
  if (!deps.loadVariationDraft) return { ...blank, error: "Variation draft storage is not available right now." };
  const stock = await deps.loadVariationDraft(parentSku);
  if (!stock) return { ...blank, error: "No such variation draft." };
  return { group: null, stock, items: [], tenantId: deps.tenantId || stock.parent?.tenantId || "", target: { parentSku } };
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
    const groupId = String(a.groupId || "").trim();
    const parentSku = String(a.parentSku || "").trim();
    const id = String(a.id || "").trim();
    if ([groupId, parentSku, id].filter(Boolean).length > 1) return { result: { error: "Give one draft to preview: id, groupId, or parentSku." } };
    if (groupId || parentSku) {
      let group: GroupDraft | null = null;
      let stock: any = null;
      let items: IntakeItem[] | undefined;
      if (groupId) {
        if (!deps.listGroupDrafts) return { result: { error: "Lounge group drafts are not available right now." } };
        group = (await deps.listGroupDrafts()).find((g) => g.id === groupId || g.groupKey === groupId) || null;
        if (!group) return { result: { error: "No such variation draft." } };
        if (deps.listLoungeItems) items = (await deps.listLoungeItems()).filter((i) => group!.variations.some((v) => v.itemId === i.id));
      } else {
        if (!deps.loadVariationDraft) return { result: { error: "Variation draft storage is not available right now." } };
        stock = await deps.loadVariationDraft(parentSku);
        if (!stock) return { result: { error: "No such variation draft." } };
      }
      const dry = await dryRunEbayVariationDraft({ group, stock, items, tenantId: deps.tenantId || group?.tenantId || stock?.parent?.tenantId || "" }, deps.ebayReads);
      if (dry.gate) return { result: { error: dry.gate.error } };
      const preview = variationPreviewOf(dry);
      return { result: { ...(groupId ? { groupId: group!.id } : { parentSku }), preview, note: preview.ready ? "Read-only preview of what eBay will show. Nothing has been posted." : "Read-only preview of what eBay will show. Fix the listed problems before posting; nothing has been posted." } };
    }
    if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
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
    if (deps.listGroupDrafts && (await deps.listGroupDrafts()).some((g) => g.ebayListing?.id && !g.ebayListing.endedAt && g.variations.some((v) => v.itemId === id && !v.splitToSolo))) return { result: { error: "This draft is already an option on a live eBay variation listing. Nothing else was posted." } };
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
  if (["variation_ebay_status", "propose_variation_ebay_post", "propose_variation_ebay_pullback", "propose_variation_ebay_edit", "propose_variation_ebay_stock_link"].includes(name)) {
    const found = await buddyVariation(a, deps);
    if (found.error) return { result: { error: found.error } };
    const { group, stock, items, tenantId, target } = found;
    if (name === "propose_variation_ebay_post") {
      const dry = await dryRunEbayVariationDraft({ group, stock, items, tenantId }, deps.ebayReads);
      if (dry.gate) return { result: { error: dry.gate.error } };
      const preview = variationPreviewOf(dry);
      if (!preview.ready || !preview.check) return { result: { ok: false, ready: false, error: preview.problems[0]?.text || "Not posted. Fix the problems listed first.", preview } };
      return { result: { ok: true, preview, note: "Confirm card shown. Nothing posts until Joshua taps Confirm; eBay only." }, action: { type: "variation_ebay_action", operation: "post", ...target, check: preview.check, title: preview.show.title, summary: `Post "${preview.show.title}" as ONE eBay variation listing with ${preview.options.length} options (each keeps its own photo, price and quantity). eBay only; nothing posts until Confirm.` } };
    }
    const status = await variationStatus(tenantId, target, {
      group: (tenant, id) => group && (!group.tenantId || group.tenantId === tenant) && (group.id === id || group.groupKey === id) ? group : null,
      loadStock: async (_tenant, sku) => stock && sku === target.parentSku ? stock : null,
      item: (_tenant, id) => items.find((i) => i.id === id) || null,
    });
    if (!status.body.ok) return { result: { error: status.body.error } };
    if (name === "variation_ebay_status") return { result: { ...status.body, note: "Read-only status. No eBay writes." } };
    if (!status.body.live || !status.body.manageable) return { result: { error: status.body.listing?.endedAt ? "This eBay listing has already ended." : "This variation is not live on a managed eBay Inventory API group." } };
    const title = status.body.title || "Variation listing";
    if (name === "propose_variation_ebay_stock_link") {
      if (status.body.listing?.inStock !== false || !status.body.listing?.check) return { result: { error: "There is no stock linkage to retry for this listing." } };
      return { result: { ok: true, listing: status.body.listing, note: "Confirm card shown. No eBay call is made by this retry." }, action: { type: "variation_ebay_action", operation: "linkStock", ...target, check: status.body.listing.check, title, summary: `Retry linking each option in "${title}" to its own stock count. It is already live on eBay; nothing is posted again.` } };
    }
    if (name === "propose_variation_ebay_pullback") {
      const check = status.body.listing?.check;
      if (!check) return { result: { error: "Open the live listing again before pulling it back." } };
      return { result: { ok: true, listing: status.body.listing, note: "Confirm card shown. The eBay listing is still live." }, action: { type: "variation_ebay_action", operation: "pullBack", ...target, check, title, summary: `End "${title}" on eBay only (the whole variation listing). Nothing ends until Confirm.` } };
    }
    const priceSourceErr = rejectedNonOwnerPrice(a.priceSource);
    if (priceSourceErr) return { result: { error: priceSourceErr } };
    const sku = String(a.sku || "").trim(), itemId = String(a.itemId || "").trim();
    if (Boolean(sku) === Boolean(itemId)) return { result: { error: "Pick one option by itemId or SKU." } };
    const option = status.body.options?.find((o: any) => sku ? o.sku === sku : o.itemId === itemId);
    if (!option?.check) return { result: { error: "No such active option on this eBay listing." } };
    const parsed = variationChanges({ price: a.price, quantity: a.quantity });
    if (parsed.error) return { result: { error: parsed.error } };
    const parts = [parsed.changes.price !== undefined ? `price $${parsed.changes.price}` : "", parsed.changes.quantity !== undefined ? `quantity ${parsed.changes.quantity}` : ""].filter(Boolean);
    return { result: { ok: true, option, note: "Confirm card shown. The option has not changed on eBay." }, action: { type: "variation_ebay_action", operation: "editOption", ...target, ...(sku ? { sku } : { itemId }), ...parsed.changes, check: option.check, title: option.name, summary: `Change "${option.name}" in "${title}" on eBay only: ${parts.join(", ")}. Nothing changes until Confirm.` } };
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
      if ((item.parent_sku || item.listing_config?.variationGroup) && item.ebay_listing_id && (rawFields.price !== undefined || rawFields.quantity !== undefined)) return { result: { error: "This option is live on eBay. Use propose_variation_ebay_edit with its parentSku or groupId and exact price or quantity, then Confirm." } };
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
      if (uniqueIds.length > 250) return { result: { error: "eBay allows 2 to 250 options in one listing. Pick 250 or fewer by hand." } };
      const customTitle = typeof a.title === "string" && a.title.trim() ? a.title.trim().slice(0, 80) : undefined;
      if ((customTitle && isBlockedItem({ title: customTitle })) || items.some((i) => isBlockedIntake(i))) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      const brand = variationBrand(items);
      if (!brand.ok) return { result: { error: brand.reason === "different" ? "A variation listing can only contain products of the same brand. Pick items from one brand." : "Add the brand to these drafts first. A variation listing can only contain products of the same brand." } };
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
          ...(p as any).brand ? { brand: (p as any).brand } : {},
          ...(p as any).card_details?.brand ? { brand: (p as any).card_details.brand } : {},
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
        brand: v?.brand,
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
        handGrouped: true,
        brand: parentIn.brand ?? a.brand ?? null,
        variationAspect: parentIn.variationAspect ?? a.variationAspect ?? null,
        specifics: parentIn.specifics ?? a.specifics ?? {},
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
          handGrouped: true,
          ...(prepared.parent.brand ? { brand: prepared.parent.brand } : {}),
          ...(prepared.parent.variationAspect ? { variationAspect: prepared.parent.variationAspect } : {}),
          ...(prepared.parent.specifics ? { specifics: prepared.parent.specifics } : {}),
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
      if (draft.ebayListing) return { result: { error: "This group is already listed on eBay. Its title cannot be changed here." } };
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
      if (draft.ebayListing) return { result: { error: "This group is already listed on eBay. Use propose_variation_ebay_pullback and Confirm instead." } };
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
      if (draft.ebayListing) return { result: { error: "This option is live on eBay. Use propose_variation_ebay_edit and Confirm to change it there." } };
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
      if (!isHandGrouped(draft)) return { result: { error: "Only items Joshua hand-groups can be approved as a variation listing." } };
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
      if (isVariationParent(item)) {
        if (!isHandGrouped(item)) return { result: { error: "Only items Joshua hand-groups can be approved as a variation listing." } };
        if (item.ebay_listing_id) return { result: { error: "This variation draft is already listed on eBay." } };
        if (deps.loadVariationDraft) {
          const draft = await deps.loadVariationDraft(sku);
          if (!draft) return { result: { error: "Variation draft not found." } };
          if ((draft.variations || []).some((v: any) => isBlockedItem({ title: v.name, sku: v.sku, description: v.description, metadata: v.attributes }))) return { result: { error: "This item can't be listed or posted from Boss Listers." } };
          if ((draft.variations || []).some((v: any) => v.ebay_listing_id)) return { result: { error: "This variation draft is already listed on eBay." } };
          if ((draft.variations || []).filter((v: any) => v.active !== false && !v.splitToSolo).length < 2) return { result: { error: "A variation group draft needs at least 2 active variations before approval." } };
        }
      }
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
  if (name === "card_draft_preview") {
    const kind = a.kind === "lot" || (Array.isArray(a.cards) && a.cards.length > 0 && !a.card) ? "lot" : "single";
    const draft = kind === "lot" ? buildLotItem(a.cards) : buildCardItem(a.card && typeof a.card === "object" ? a.card : a);
    const errors = draft.ok ? [] : [...(draft.missing || []), ...(draft.errors || [])];
    return {
      result: {
        ok: Boolean(draft.ok),
        kind,
        preview: draft,
        errors,
        note: draft.ok
          ? `Read-only eBay ${kind} card preview: "${draft.title}" at $${draft.ownerPrice} (category ${draft.categoryId}). No eBay call was made and nothing was posted.`
          : `Read-only eBay ${kind} card preview is not ready yet: ${errors.join(" ")}`,
      },
    };
  }
  if (name === "stock_commercial_options") {
    const requestedCategory = a.category ? normalizeStockCategory(a.category) : null;
    if (a.category && !requestedCategory) {
      return { result: { error: `Unknown category. Pick one of: ${STOCK_CATEGORY_IDS.join(", ")}.` } };
    }
    const backgrounds = deps.probeStockBackgrounds
      ? deps.probeStockBackgrounds()
      : STOCK_BACKGROUNDS.map((b: any) => ({ ...b, rendered: false, preview: null }));
    const banner = deps.readStockBanner ? deps.readStockBanner() : normalizeBannerSettings();
    const styles = deps.listStockStyles ? deps.listStockStyles() : [...STOCK_READY_STYLES];
    const filteredBackgrounds = requestedCategory
      ? backgrounds.filter((b: any) => b.category === requestedCategory)
      : backgrounds;
    const filteredStyles = requestedCategory
      ? styles.filter((s: any) => s.category === requestedCategory)
      : styles;

    let placementPreview: any = null;
    const rawSkus: string[] = Array.isArray(a.skus)
      ? a.skus.map((s: unknown) => String(s || "").trim()).filter(Boolean)
      : a.sku
        ? [String(a.sku).trim()]
        : [];
    if (rawSkus.length) {
      const products = await deps.listProducts();
      const matched = rawSkus
        .map((sku) => products.find((p) => p.sku === sku))
        .filter((p): p is Product => Boolean(p));
      if (matched.length !== rawSkus.length) {
        const missingSkus = rawSkus.filter((sku) => !matched.some((p) => p.sku === sku));
        placementPreview = { ok: false, error: `Could not find stock SKU(s): ${missingSkus.join(", ")}.` };
      } else {
        try {
          const items = matched.map((row: any) => ({
            id: row.sku,
            sku: row.sku,
            title: row.title,
            condition: row.condition || null,
            price: row.price,
            stockCategory: requestedCategory || undefined,
            category: row.category || row.lane || null,
            imageUrl: row.image_url || (Array.isArray(row.image_urls) ? row.image_urls[0] : "") || "",
          }));
          const props = buildStockCommercialProps({
            items,
            backgroundId: a.backgroundId || null,
            banner: banner.mode === "off" ? null : banner,
          });
          placementPreview = {
            ok: true,
            mode: props.mode,
            category: props.category,
            backgroundId: props.backgroundId,
            backgroundLabel: props.backgroundLabel,
            segmentSeconds: props.segmentSeconds,
            totalSeconds: props.totalSeconds,
            introText: props.introText,
            outroText: props.outroText,
            banner: props.banner ? { mode: props.banner.mode, text: props.banner.text } : null,
          };
        } catch (err: any) {
          placementPreview = { ok: false, error: err?.message || "Could not preview placement." };
        }
      }
    }

    return {
      result: {
        makeVideoOptions: [
          { id: "just", label: "Just this item / Just these items", description: "Current video draft maker (short or walkthrough), no stock background." },
          {
            id: "stock",
            label: "Stock commercial",
            description: `Real item photo(s) dropped into a reusable generic category background (1 item for single, or ${STOCK_ROUNDUP_MIN}–${STOCK_ROUNDUP_MAX} items of one category for a roundup).`,
          },
        ],
        categories: STOCK_CATEGORY_IDS.map((id: string) => ({
          id,
          label: STOCK_CATEGORIES[id].label,
          introText: STOCK_CATEGORIES[id].introText,
          outroText: STOCK_CATEGORIES[id].outroText,
          defaultBannerText: STOCK_DEFAULT_BANNER_TEXTS[id],
        })),
        backgrounds: filteredBackgrounds.map((b: any) => ({
          id: b.id,
          category: b.category,
          label: b.label,
          seconds: b.seconds,
          rendered: Boolean(b.rendered),
        })),
        renderedCount: backgrounds.filter((b: any) => b.rendered).length,
        totalCount: backgrounds.length,
        banner,
        bannerModes: STOCK_BANNER_MODES,
        fontSizes: Object.keys(STOCK_FONT_SIZES),
        speeds: Object.keys(STOCK_SPEEDS),
        voices: STOCK_VOICE_IDS.map((id: string) => ({
          id,
          label: STOCK_VOICES[id].label,
          kokoroVoice: STOCK_VOICES[id].kokoroVoice,
        })),
        defaultVoice: STOCK_DEFAULT_VOICE_ID,
        captionSizes: STOCK_CAPTION_SIZE_IDS.map((id: string) => ({
          id,
          label: STOCK_CAPTION_SIZES[id].label,
          fontSize: STOCK_CAPTION_SIZES[id].fontSize,
        })),
        captionPositions: STOCK_CAPTION_POSITION_IDS.map((id: string) => ({
          id,
          label: STOCK_CAPTION_POSITIONS[id].label,
          yCenter: STOCK_CAPTION_POSITIONS[id].yCenter,
        })),
        captionColors: STOCK_CAPTION_COLOR_IDS.map((id: string) => ({
          id,
          label: STOCK_CAPTION_COLORS[id].label,
          fill: STOCK_CAPTION_COLORS[id].fill,
        })),
        defaultCaptionStyle: STOCK_DEFAULT_CAPTION_STYLE,
        styles: filteredStyles.map((s: any) => ({
          id: s.id,
          name: s.name,
          category: s.category,
          ready: Boolean(s.ready),
          backgroundId: s.backgroundId,
          fontSize: s.fontSize,
          speed: s.speed,
          voice: stockVoiceForStyle(s),
          captionStyle: stockCaptionStyleForStyle(s),
          bannerMode: s.bannerMode,
          bannerText: s.bannerText,
        })),
        ...(placementPreview ? { placementPreview } : {}),
      },
      links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
    };
  }
  if (name === "stock_commercial_banner") {
    const current = deps.readStockBanner ? deps.readStockBanner() : normalizeBannerSettings();
    const wantsSave =
      a.action === "save" ||
      a.mode !== undefined ||
      a.enabled !== undefined ||
      a.text !== undefined ||
      a.texts !== undefined ||
      a.contactLine !== undefined;
    if (!wantsSave) {
      return {
        result: {
          ok: true,
          banner: current,
          modes: STOCK_BANNER_MODES,
          note: "Read-only buy banner settings. Pass mode (off, start-end, or whole), text/texts, or contactLine to update.",
        },
      };
    }
    if (!deps.saveStockBanner) {
      return { result: { error: "Stock commercial banner settings are not available right now." } };
    }
    let nextMode = current.mode;
    if (a.mode !== undefined) {
      nextMode = String(a.mode).trim().toLowerCase();
    } else if (a.enabled === false) {
      nextMode = "off";
    } else if (a.enabled === true) {
      nextMode = current.mode === "off" ? "start-end" : current.mode;
    }
    const nextTexts = { ...(current.texts || {}) };
    if (a.texts && typeof a.texts === "object") {
      for (const [k, v] of Object.entries(a.texts)) {
        const cat = normalizeStockCategory(k);
        if (cat) nextTexts[cat] = String(v ?? "");
      }
    }
    if (a.text !== undefined) {
      const targetCat = a.category ? normalizeStockCategory(a.category) : "cards";
      if (!targetCat) {
        return { result: { error: `Unknown banner category. Pick one of: ${STOCK_CATEGORY_IDS.join(", ")}.` } };
      }
      nextTexts[targetCat] = String(a.text ?? "");
    }
    const nextContactLine = a.contactLine !== undefined ? String(a.contactLine ?? "") : current.contactLine;
    try {
      const validated = normalizeBannerSettings({
        mode: nextMode,
        texts: nextTexts,
        contactLine: nextContactLine,
      });
      const saved = deps.saveStockBanner(validated);
      return {
        result: {
          ok: true,
          banner: saved,
          note:
            saved.mode === "off"
              ? "Buy banner turned off for future stock commercials. Nothing was posted."
              : `Buy banner saved (${saved.mode}): "${saved.texts.cards}" for cards. Nothing was posted.`,
        },
      };
    } catch (err: any) {
      return { result: { error: err?.message || "Could not save the banner settings." } };
    }
  }
  if (name === "stock_commercial_styles") {
    const action = String(a.action || (a.name && a.backgroundId ? "save" : "list")).trim().toLowerCase();
    if (!["list", "save", "delete"].includes(action)) {
      return { result: { error: "Choose action: list, save, or delete." } };
    }
    if (action === "list") {
      const cat = a.category ? normalizeStockCategory(a.category) : null;
      if (a.category && !cat) {
        return { result: { error: `Unknown category. Pick one of: ${STOCK_CATEGORY_IDS.join(", ")}.` } };
      }
      const all = deps.listStockStyles ? deps.listStockStyles() : [...STOCK_READY_STYLES];
      const styles = cat ? all.filter((s: any) => s.category === cat) : all;
      return {
        result: {
          ok: true,
          count: styles.length,
          styles,
          note: "My Styles presets fill in the Make video stock commercial setup. They never post or schedule anything.",
        },
      };
    }
    if (action === "save") {
      if (!deps.saveStockStyle) {
        return { result: { error: "My Styles storage is not available right now." } };
      }
      const cat = a.category ? normalizeStockCategory(a.category) : null;
      const bgId = a.backgroundId || (cat ? defaultBackgroundForCategory(cat).id : "");
      try {
        const clean = normalizeStockStyle({
          name: a.name,
          backgroundId: bgId,
          introText: a.introText,
          outroText: a.outroText,
          fontSize: a.fontSize,
          speed: a.speed,
          ...(a.voice !== undefined ? { voice: a.voice } : {}),
          ...(a.captionStyle !== undefined ? { captionStyle: a.captionStyle } : {}),
          ...(a.captionSize !== undefined ? { captionSize: a.captionSize } : {}),
          ...(a.captionPosition !== undefined ? { captionPosition: a.captionPosition } : {}),
          ...(a.captionColor !== undefined ? { captionColor: a.captionColor } : {}),
          bannerMode: a.bannerMode,
          bannerText: a.bannerText,
        });
        const style = deps.saveStockStyle(clean);
        const styles = deps.listStockStyles ? deps.listStockStyles() : [style];
        return {
          result: {
            ok: true,
            style,
            totalStyles: styles.length,
            note: `Saved "${style.name}" to My Styles (${style.category}). Nothing was posted or scheduled.`,
          },
        };
      } catch (err: any) {
        return { result: { error: err?.message || "Could not save the style." } };
      }
    }
    // delete
    if (!deps.deleteStockStyle) {
      return { result: { error: "My Styles storage is not available right now." } };
    }
    const all = deps.listStockStyles ? deps.listStockStyles() : [];
    const wantedId = String(a.styleId || a.id || "").trim();
    const wantedName = String(a.name || "").trim().toLowerCase();
    const match = all.find(
      (s: any) =>
        (wantedId && s.id === wantedId) ||
        (wantedName && String(s.name || "").toLowerCase() === wantedName),
    );
    if (!match) {
      return { result: { error: "No saved style matched that id or name." } };
    }
    if (match.ready) {
      return { result: { error: `"${match.name}" is a built-in ready-made style and cannot be deleted.` } };
    }
    const deleted = deps.deleteStockStyle(match.id);
    if (!deleted) {
      return { result: { error: `Could not delete style "${match.name}".` } };
    }
    return {
      result: {
        ok: true,
        deletedId: match.id,
        deletedName: match.name,
        note: `Deleted saved style "${match.name}".`,
      },
    };
  }
  if (name === "write_video_script") {
    const requestedSkus = [
      ...(Array.isArray(a.skus) ? a.skus : []),
      ...(a.sku ? [a.sku] : []),
    ]
      .map((s: any) => String(s || "").trim())
      .filter(Boolean);
    const scriptItems: any[] = [];
    if (requestedSkus.length) {
      const products = await deps.listProducts();
      for (const sku of requestedSkus) {
        const hit = products.find((p) => String(p.sku || "").toLowerCase() === sku.toLowerCase());
        if (!hit) return { result: { error: `No stock item found with SKU "${sku}".` } };
        if (isBlockedItem(hit)) {
          return { result: { error: "This item can't be listed or posted from Boss Listers." } };
        }
        scriptItems.push(hit);
      }
    } else if (Array.isArray(a.items) && a.items.length) {
      for (const it of a.items) {
        if (isBlockedItem(it)) {
          return { result: { error: "This item can't be listed or posted from Boss Listers." } };
        }
        scriptItems.push(it);
      }
    } else if (a.item && typeof a.item === "object") {
      if (isBlockedItem(a.item)) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      scriptItems.push(a.item);
    } else {
      return { result: { error: "Give at least one stock sku, skus list, or real item to write a spoken script." } };
    }

    const channelInput =
      typeof a.channel === "string" && a.channel.trim()
        ? { name: a.channel.trim(), niche: a.channel.trim().toLowerCase() }
        : a.channel && typeof a.channel === "object"
          ? a.channel
          : null;

    try {
      const writer = deps.writeSpokenScript
        ? deps.writeSpokenScript
        : (input: any) => writeSpokenScript({ ...input, generateText: routerGenerateText });
      const script = await writer({
        items: scriptItems,
        channel: channelInput,
        mode: a.mode || null,
        targetSeconds: a.targetSeconds,
        hookVariantIndex: a.hookVariantIndex,
      });
      return {
        result: {
          ok: true,
          script,
          note: `Wrote a ${script.estimatedSeconds}s ${script.mode} spoken script (${script.generatedBy}) using real item facts only. Nothing was posted.`,
        },
      };
    } catch (err: any) {
      return { result: { error: err?.message || "Could not write the spoken script." } };
    }
  }
  if (name === "generate_voiceover") {
    const draftId = String(a.draftId || a.id || "").trim() || null;
    let spokenText = String(a.text || a.spokenText || "").trim();
    if (!spokenText && draftId) {
      const draft = deps.getVideoDraft
        ? await deps.getVideoDraft(draftId)
        : deps.listVideoDrafts
          ? (await deps.listVideoDrafts()).find((d: any) => d.id === draftId) || null
          : null;
      if (!draft) return { result: { error: `Video draft "${draftId}" was not found.` } };
      if (Array.isArray(draft.items) && draft.items.some((it: any) => isBlockedItem(it))) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      spokenText = String(draft.spokenScript?.spokenText || "").trim();
      if (!spokenText) {
        return { result: { error: `Video draft "${draftId}" does not have a spoken script yet.` } };
      }
    }
    if (!spokenText) {
      return { result: { error: "Provide spoken text or a video draftId with a spoken script." } };
    }
    if (isBlockedItem({ title: spokenText, description: spokenText })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }

    const styles = deps.listStockStyles ? deps.listStockStyles() : [...STOCK_READY_STYLES];
    const pickedStyle = a.styleId
      ? styles.find((s: any) => s.id === String(a.styleId)) || null
      : a.styleName
        ? styles.find((s: any) => String(s.name).toLowerCase() === String(a.styleName).trim().toLowerCase()) || null
        : null;

    try {
      const synth = deps.synthesizeVoiceover || synthesizeVoiceover;
      const voiceRes = await synth({
        text: spokenText,
        draftId,
        voice: a.voice || null,
        style: pickedStyle,
        speed: a.speed || null,
      });
      if (draftId && deps.updateVideoDraft) {
        await deps.updateVideoDraft(draftId, {
          voiceover: {
            engine: voiceRes.engine,
            voice: voiceRes.voice,
            voiceLabel: voiceRes.voiceLabel,
            outPath: voiceRes.outPath,
            format: voiceRes.format,
            durationSeconds: voiceRes.durationSeconds,
            bytes: voiceRes.bytes,
            nonSilent: voiceRes.nonSilent,
          },
        });
      }
      return {
        result: {
          ok: true,
          voiceover: voiceRes,
          note: `Generated ${voiceRes.durationSeconds}s local ${voiceRes.format.toUpperCase()} voiceover (${voiceRes.voiceLabel}, ${voiceRes.engine}, free CPU). Nothing was posted.`,
        },
      };
    } catch (err: any) {
      return { result: { error: err?.message || "Could not generate the local voiceover." } };
    }
  }
  if (name === "generate_captions") {
    const draftId = String(a.draftId || a.id || "").trim() || null;
    let draft: any = null;
    let spokenText = String(a.text || a.spokenText || "").trim();
    if (draftId) {
      draft = deps.getVideoDraft
        ? await deps.getVideoDraft(draftId)
        : deps.listVideoDrafts
          ? (await deps.listVideoDrafts()).find((d: any) => d.id === draftId) || null
          : null;
      if (!draft) return { result: { error: `Video draft "${draftId}" was not found.` } };
      if (Array.isArray(draft.items) && draft.items.some((it: any) => isBlockedItem(it))) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      if (!spokenText) spokenText = String(draft.spokenScript?.spokenText || "").trim();
    }
    if (!spokenText) {
      return { result: { error: "Provide spoken text or a video draftId with a spoken script." } };
    }
    if (isBlockedItem({ title: spokenText, description: spokenText })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    const styles = deps.listStockStyles ? deps.listStockStyles() : [...STOCK_READY_STYLES];
    const pickedStyle = a.styleId
      ? styles.find((s: any) => s.id === String(a.styleId)) || null
      : a.styleName
        ? styles.find((s: any) => String(s.name).toLowerCase() === String(a.styleName).trim().toLowerCase()) || null
        : null;
    const requestedStyle =
      a.captionStyle && typeof a.captionStyle === "object"
        ? a.captionStyle
        : a.captionSize || a.captionPosition || a.captionColor
          ? { size: a.captionSize, position: a.captionPosition, color: a.captionColor }
          : pickedStyle
            ? stockCaptionStyleForStyle(pickedStyle)
            : draft?.captionStyle || null;

    try {
      const builder = deps.buildTimedCaptions || buildTimedCaptions;
      const cap = builder({
        text: spokenText,
        audioDurationSeconds: a.audioDurationSeconds ?? draft?.voiceover?.durationSeconds ?? null,
        totalSeconds: a.totalSeconds ?? draft?.stockCommercial?.totalSeconds ?? draft?.spokenScript?.estimatedSeconds ?? null,
        captionStyle: requestedStyle,
      });
      if (draftId && deps.updateVideoDraft) {
        await deps.updateVideoDraft(draftId, {
          captionsEnabled: true,
          captionStyle: { size: cap.style.size, position: cap.style.position, color: cap.style.color },
          captions: {
            cueCount: cap.cueCount,
            durationSeconds: cap.durationSeconds,
            style: cap.style,
            timingSource: cap.timingSource,
            cues: cap.cues,
          },
        });
      }
      return {
        result: {
          ok: true,
          captions: {
            cueCount: cap.cueCount,
            durationSeconds: cap.durationSeconds,
            timingSource: cap.timingSource,
            style: cap.style,
            cues: cap.cues,
          },
          note: `Built ${cap.cueCount} phone-readable timed caption lines (${cap.style.size}/${cap.style.color}, ${cap.timingSource}). Draft-only; nothing was posted.`,
        },
        links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
      };
    } catch (err: any) {
      return { result: { error: err?.message || "Could not build timed captions." } };
    }
  }
  if (name === "make_video_draft") {
    const rawOption = String(a.option || (a.stockCommercial === true || a.backgroundId || a.styleId || a.styleName ? "stock" : "just"))
      .trim()
      .toLowerCase();
    const option =
      rawOption === "stock_commercial" || rawOption === "stock-commercial"
        ? "stock"
        : rawOption === "just_this_item" || rawOption === "item"
          ? "just"
          : rawOption;
    if (!["just", "stock", "local_commercial"].includes(option)) {
      return { result: { error: 'Choose option: "just" (Just this item/these items), "stock" (Stock commercial), or "local_commercial".' } };
    }

    if (option === "local_commercial") {
      const sku = String(a.sku || (Array.isArray(a.skus) ? a.skus[0] : "") || "").trim();
      if (!sku) return { result: { error: "Give a stock SKU to render a local commercial." } };
      const products = await deps.listProducts();
      const product = products.find((p) => p.sku === sku);
      if (!product) return { result: { error: "No saved stock item with that SKU. Search inventory first." } };
      if (isBlockedItem(product)) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      if (!deps.makeLocalCommercial) {
        return { result: { error: "The local commercial maker is not available right now." } };
      }
      const made = await deps.makeLocalCommercial(sku);
      if (!made?.ok) return { result: { error: made?.error || "The local commercial could not be made." } };
      return {
        result: {
          ok: true,
          option: "local_commercial",
          sku,
          commercial: { name: made.name, bytes: made.bytes, thumbnail: made.thumbnail || null },
          posted: false,
          note: `Made local commercial ${made.name} for "${product.title || sku}". Saved locally only; nothing was posted.`,
        },
        links: [{ label: "Open Social and videos", path: "/social" }],
      };
    }

    if (!deps.createVideoDraft) {
      return { result: { error: "Video draft creation is not available right now." } };
    }

    // Resolve real items from skus / sku, Lounge groupId, or explicit items array.
    const draftItems: any[] = [];
    const skuList: string[] = Array.isArray(a.skus)
      ? [...new Set<string>(a.skus.map((s: unknown) => String(s || "").trim()).filter(Boolean))]
      : a.sku
        ? [String(a.sku).trim()]
        : [];
    if (skuList.length) {
      const products = await deps.listProducts();
      const missing: string[] = [];
      for (const sku of skuList) {
        const row: any = products.find((p) => p.sku === sku);
        if (!row) {
          missing.push(sku);
          continue;
        }
        if (isBlockedItem(row)) {
          return { result: { error: "This item can't be listed or posted from Boss Listers." } };
        }
        draftItems.push({
          id: row.sku,
          sku: row.sku,
          title: row.title || row.sku,
          set: row.set || row.card_details?.set || null,
          cardNumber: row.cardNumber || row.card_details?.cardNumber || null,
          variant: row.variant || row.card_details?.variant || null,
          condition: row.condition || null,
          priceMedian: Number(row.price) > 0 ? Number(row.price) : null,
          priceSource: "listing price",
          lane: row.lane || row.category || null,
          category: row.category || row.lane || null,
          imageUrl: row.image_url || (Array.isArray(row.image_urls) ? row.image_urls[0] : "") || "",
          storeUrl: row.slug ? `https://jardinsoutpost.pages.dev/product/${encodeURIComponent(row.slug)}` : "",
          slug: row.slug || null,
          ebayListingId: row.ebay_listing_id || null,
          ebayOfferId: row.ebay_offer_id || null,
          listedOnEbay: Boolean(row.ebay_listing_id || row.ebay_offer_id || row.source === "ebay"),
          description: row.description || "",
        });
      }
      if (missing.length) {
        return { result: { error: `Could not find stock item(s): ${missing.join(", ")}. Search inventory first.` } };
      }
    } else if (a.groupId) {
      if (!deps.listGroupDrafts) return { result: { error: "Lounge group drafts are not available right now." } };
      const group = (await deps.listGroupDrafts()).find((g) => g.id === String(a.groupId) || g.groupKey === String(a.groupId));
      if (!group) return { result: { error: "Group draft not found. List variation drafts first." } };
      if (isBlockedItem({ title: group.title, sku: group.id })) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      for (const v of group.variations || []) {
        if (isBlockedItem({ title: v.name, sku: v.itemId, metadata: v.attributes })) {
          return { result: { error: "This item can't be listed or posted from Boss Listers." } };
        }
        draftItems.push({
          id: v.itemId,
          title: v.name || "(unnamed)",
          set: null,
          cardNumber: null,
          variant: null,
          condition: null,
          priceMedian: v.priceSuggested || null,
          priceSource: "suggested",
          lane: group.lane || null,
          category: group.lane || null,
          imageUrl: v.photoUrl || "",
          storeUrl: "",
          description: "",
        });
      }
    } else if (Array.isArray(a.items) && a.items.length) {
      for (const it of a.items) {
        if (isBlockedItem(it)) {
          return { result: { error: "This item can't be listed or posted from Boss Listers." } };
        }
        draftItems.push(it);
      }
    }

    if (!draftItems.length) {
      return { result: { error: "Pick at least one real item (sku, skus, or groupId) to make a video draft." } };
    }

    let scheduledFor: string | null = null;
    if (a.scheduledFor !== undefined && a.scheduledFor !== null && String(a.scheduledFor).trim() !== "") {
      const cleanDate = String(a.scheduledFor).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) || !Number.isFinite(Date.parse(`${cleanDate}T12:00:00Z`))) {
        return { result: { error: "scheduledFor must be a real date in YYYY-MM-DD format." } };
      }
      scheduledFor = cleanDate;
    }

    const format = option === "stock" ? "short" : a.format === "walkthrough" ? "walkthrough" : "short";
    const channels = deps.listVideoChannels ? await deps.listVideoChannels() : [];
    const categoryMapping: Record<string, string> = deps.getVideoCategoryMapping
      ? await deps.getVideoCategoryMapping().catch(() => ({} as Record<string, string>))
      : {};
    const requestedChannel = typeof a.channel === "string" ? a.channel.trim() : a.channel?.name ? String(a.channel.name).trim() : "";
    let chosenChannel: any = null;
    if (requestedChannel) {
      chosenChannel =
        channels.find(
          (c: any) =>
            String(c.name || "").toLowerCase() === requestedChannel.toLowerCase() ||
            String(c.group || "").toLowerCase() === requestedChannel.toLowerCase() ||
            String(c.id || "") === requestedChannel,
        ) || { name: requestedChannel, niche: requestedChannel.toLowerCase(), group: requestedChannel, status: "not_connected" };
    } else {
      const first = draftItems[0] || {};
      const firstCat = detectStockCategory(first);
      const rawKey = String(first.category || first.lane || "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_");
      const mappedGroup =
        categoryMapping[rawKey] ||
        (firstCat === "cards"
          ? categoryMapping.trading_cards || "Cards"
          : firstCat === "diecast"
            ? categoryMapping.diecast || "Diecast"
            : null);
      if (mappedGroup) {
        const wantGroup = String(mappedGroup).toLowerCase();
        chosenChannel =
          channels.find((c: any) => String(c.group || "").toLowerCase() === wantGroup) ||
          channels.find((c: any) => String(c.niche || "").toLowerCase() === firstCat) ||
          channels.find((c: any) => String(c.name || "").toLowerCase() === wantGroup) ||
          { name: mappedGroup, niche: firstCat, group: mappedGroup, status: "not_connected" };
      } else {
        chosenChannel = channels[0] || { name: "Main", niche: "general", group: "Main", status: "not_connected" };
      }
    }

    let stockCommercialPayload: any = null;
    if (option === "stock") {
      const styles = deps.listStockStyles ? deps.listStockStyles() : [...STOCK_READY_STYLES];
      let matchedStyle: any = null;
      if (a.styleId || a.styleName) {
        const wantId = String(a.styleId || "").trim();
        const wantName = String(a.styleName || "").trim().toLowerCase();
        matchedStyle =
          styles.find(
            (s: any) =>
              (wantId && s.id === wantId) ||
              (wantName && String(s.name || "").toLowerCase() === wantName),
          ) || null;
        if (!matchedStyle) {
          return { result: { error: `Style "${a.styleName || a.styleId}" was not found in My Styles.` } };
        }
      }

      const explicitCategory = a.category ? normalizeStockCategory(a.category) : null;
      if (a.category && !explicitCategory) {
        return { result: { error: `Unknown stock commercial category. Pick one of: ${STOCK_CATEGORY_IDS.join(", ")}.` } };
      }
      const styleBg = matchedStyle ? findStockBackground(matchedStyle.backgroundId) : null;
      const requestedBg = a.backgroundId ? findStockBackground(a.backgroundId) : null;
      if (a.backgroundId && !requestedBg) {
        return { result: { error: `Unknown stock commercial background "${a.backgroundId}".` } };
      }

      const resolvedCategory = explicitCategory || requestedBg?.category || styleBg?.category || detectStockCategory(draftItems[0]);
      const resolvedBackgroundId = requestedBg?.id || (styleBg?.category === resolvedCategory ? styleBg.id : defaultBackgroundForCategory(resolvedCategory).id);
      const savedBanner = deps.readStockBanner ? deps.readStockBanner() : normalizeBannerSettings();
      const resolvedBannerMode =
        a.bannerMode !== undefined
          ? String(a.bannerMode).trim().toLowerCase()
          : matchedStyle
            ? matchedStyle.bannerMode
            : savedBanner.mode;
      const resolvedBannerText =
        a.bannerText !== undefined
          ? String(a.bannerText)
          : matchedStyle
            ? matchedStyle.bannerText
            : savedBanner.texts?.[resolvedCategory];
      const stockMode = draftItems.length > 1 ? "roundup" : "single";

      // Tag stockCategory only when explicitly requested so mixed-category roundups still get caught when unspecified.
      const itemsForStock = explicitCategory
        ? draftItems.map((it) => ({ ...it, stockCategory: explicitCategory }))
        : draftItems;

      stockCommercialPayload = {
        mode: stockMode,
        category: resolvedCategory,
        backgroundId: resolvedBackgroundId,
        introText: a.introText !== undefined ? a.introText : matchedStyle?.introText,
        outroText: a.outroText !== undefined ? a.outroText : matchedStyle?.outroText,
        fontSize: a.fontSize || matchedStyle?.fontSize || "medium",
        speed: a.speed || matchedStyle?.speed || "normal",
        voice: a.voice || (matchedStyle ? stockVoiceForStyle(matchedStyle) : STOCK_DEFAULT_VOICE_ID),
        captionStyle: a.captionStyle || (matchedStyle ? stockCaptionStyleForStyle(matchedStyle) : STOCK_DEFAULT_CAPTION_STYLE),
        voiceoverEnabled: a.voiceoverEnabled !== undefined ? Boolean(a.voiceoverEnabled) : true,
        captionsEnabled: a.captionsEnabled !== undefined ? Boolean(a.captionsEnabled) : true,
        bannerMode: resolvedBannerMode,
        bannerText: resolvedBannerText,
      };

      // Validate through the exact same placement builder before creating the draft.
      try {
        buildStockCommercialProps({
          items: itemsForStock,
          backgroundId: stockCommercialPayload.backgroundId,
          mode: stockCommercialPayload.mode,
          banner:
            stockCommercialPayload.bannerMode === "off"
              ? null
              : { ...savedBanner, mode: stockCommercialPayload.bannerMode },
          look: stockCommercialPayload,
        });
      } catch (err: any) {
        return { result: { error: err?.message || "Could not build the stock commercial." } };
      }

      try {
        const draft = await deps.createVideoDraft({
          items: itemsForStock,
          channel: chosenChannel,
          format: "short",
          scheduledFor,
          voiceoverEnabled: stockCommercialPayload.voiceoverEnabled,
          captionsEnabled: stockCommercialPayload.captionsEnabled,
          voice: stockCommercialPayload.voice,
          captionStyle: stockCommercialPayload.captionStyle,
          stockCommercial: stockCommercialPayload,
        });
        return {
          result: {
            ok: true,
            option: "stock",
            mode: stockMode,
            styleUsed: matchedStyle ? matchedStyle.name : null,
            draft: {
              id: draft.id,
              title: draft.title,
              status: draft.status,
              format: draft.format,
              channel: draft.channel?.name || chosenChannel.name,
              voiceoverEnabled: draft.voiceoverEnabled !== false,
              captionsEnabled: draft.captionsEnabled !== false,
              voice: draft.voice || stockCommercialPayload.voice,
              captionStyle: draft.captionStyle || stockCommercialPayload.captionStyle,
              scheduledFor: draft.scheduledFor || null,
              trackedUrl: draft.trackedLink?.shortUrl || null,
              stockCommercial: draft.stockCommercial || null,
            },
            note: `Created ${stockMode === "roundup" ? `roundup (${draftItems.length} items)` : "single"} stock commercial draft "${draft.title}". It is draft-only in Video Drafts — nothing was posted.`,
          },
          links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
        };
      } catch (err: any) {
        return { result: { error: err?.message || "Failed to create stock commercial draft." } };
      }
    }

    // Option "just": Just this item / Just these items
    try {
      const voiceoverEnabled = a.voiceoverEnabled !== undefined ? Boolean(a.voiceoverEnabled) : true;
      const captionsEnabled = a.captionsEnabled !== undefined ? Boolean(a.captionsEnabled) : true;
      const draft = await deps.createVideoDraft({
        items: draftItems,
        channel: chosenChannel,
        format,
        scheduledFor,
        voiceoverEnabled,
        captionsEnabled,
        ...(a.voice ? { voice: a.voice } : {}),
        ...(a.captionStyle ? { captionStyle: a.captionStyle } : {}),
        stockCommercial: null,
      });
      return {
        result: {
          ok: true,
          option: "just",
          draft: {
            id: draft.id,
            title: draft.title,
            status: draft.status,
            format: draft.format,
            formatLabel: draft.formatLabel,
            channel: draft.channel?.name || chosenChannel.name,
            voiceoverEnabled: draft.voiceoverEnabled !== false,
            captionsEnabled: draft.captionsEnabled !== false,
            itemCount: draft.items?.length || draftItems.length,
            scheduledFor: draft.scheduledFor || null,
            trackedUrl: draft.trackedLink?.shortUrl || null,
          },
          note: `Created video draft "${draft.title}" (${draft.formatLabel || format}). It is draft-only in Video Drafts — nothing was posted.`,
        },
        links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
      };
    } catch (err: any) {
      return { result: { error: err?.message || "Failed to create video draft." } };
    }
  }
  if (name === "video_drafts_list") {
    const draftId = String(a.draftId || a.id || "").trim();
    if (draftId) {
      const draft = deps.getVideoDraft
        ? await deps.getVideoDraft(draftId)
        : deps.listVideoDrafts
          ? (await deps.listVideoDrafts()).find((d: any) => d.id === draftId) || null
          : null;
      if (!draft) return { result: { error: "Video draft not found." } };
      return {
        result: {
          ok: true,
          draft: {
            id: draft.id,
            title: draft.title,
            status: draft.status,
            kind: draft.kind || "item-video",
            format: draft.format,
            formatLabel: draft.formatLabel,
            channel: draft.channel?.name || null,
            itemCount: Array.isArray(draft.items) ? draft.items.length : 0,
            items: (draft.items || []).map((it: any) => ({ id: it.id, sku: it.sku || null, title: it.title })),
            scheduledFor: draft.scheduledFor || null,
            trackedUrl: draft.trackedLink?.shortUrl || null,
            stockCommercial: draft.stockCommercial || null,
            siteVariants: (draft.siteVariants || []).map((v: any) => ({
              site: v.site,
              siteLabel: v.siteLabel,
              status: v.status,
              approved: Boolean(v.approved),
              connected: Boolean(v.connected),
            })),
            createdAt: draft.createdAt || null,
          },
        },
        links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
      };
    }
    if (!deps.listVideoDrafts) {
      return { result: { error: "Video drafts are not available right now." } };
    }
    const all = await deps.listVideoDrafts();
    const statusFilter = a.status ? String(a.status).trim().toLowerCase() : "";
    const kindFilter = a.kind ? String(a.kind).trim().toLowerCase() : "";
    const filtered = all.filter((d: any) => {
      if (statusFilter && String(d.status || "").toLowerCase() !== statusFilter) return false;
      if (kindFilter && String(d.kind || "item-video").toLowerCase() !== kindFilter) return false;
      return true;
    });
    const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 50);
    return {
      result: {
        ok: true,
        total: filtered.length,
        drafts: filtered.slice(0, limit).map((d: any) => ({
          id: d.id,
          title: d.title,
          status: d.status,
          kind: d.kind || "item-video",
          channel: d.channel?.name || null,
          itemCount: Array.isArray(d.items) ? d.items.length : 0,
          scheduledFor: d.scheduledFor || null,
          trackedUrl: d.trackedLink?.shortUrl || null,
          backgroundLabel: d.stockCommercial?.backgroundLabel || null,
          mode: d.stockCommercial?.mode || null,
          siteVariantsCount: Array.isArray(d.siteVariants) ? d.siteVariants.length : 0,
        })),
      },
      links: [
        { label: "Open Video Drafts", path: "/video-drafts" },
        { label: "Open Weekly Video Calendar", path: "/video-calendar" },
      ],
    };
  }
  if (name === "video_draft_manage") {
    const draftId = String(a.draftId || a.id || "").trim();
    const action = String(a.action || "").trim().toLowerCase();
    const allowed = ["approve", "decline", "schedule", "set_voice_captions", "generate_variants", "approve_variant", "preview_variant"];
    if (!draftId) return { result: { error: "Give the exact video draftId first. List video drafts to find it." } };
    if (!allowed.includes(action)) {
      return { result: { error: `Choose action: ${allowed.join(", ")}.` } };
    }
    const draft = deps.getVideoDraft
      ? await deps.getVideoDraft(draftId)
      : deps.listVideoDrafts
        ? (await deps.listVideoDrafts()).find((d: any) => d.id === draftId) || null
        : null;
    if (!draft) return { result: { error: "Video draft not found." } };

    if (action === "set_voice_captions") {
      if (!deps.updateVideoDraft) return { result: { error: "Video draft updates are not available right now." } };
      const nextVoiceover = a.voiceoverEnabled !== undefined ? Boolean(a.voiceoverEnabled) : draft.voiceoverEnabled !== false;
      const nextCaptions = a.captionsEnabled !== undefined ? Boolean(a.captionsEnabled) : draft.captionsEnabled !== false;
      const updates: Record<string, any> = {
        voiceoverEnabled: nextVoiceover,
        captionsEnabled: nextCaptions,
      };
      if (a.voice) updates.voice = a.voice;
      if (a.captionStyle && typeof a.captionStyle === "object") updates.captionStyle = a.captionStyle;
      if (nextCaptions && draft.spokenScript?.spokenText && (!draft.captions || a.captionStyle)) {
        const cap = (deps.buildTimedCaptions || buildTimedCaptions)({
          text: draft.spokenScript.spokenText,
          audioDurationSeconds: draft.voiceover?.durationSeconds || null,
          totalSeconds: draft.stockCommercial?.totalSeconds || draft.spokenScript.estimatedSeconds || null,
          captionStyle: updates.captionStyle || draft.captionStyle || null,
        });
        updates.captions = {
          cueCount: cap.cueCount,
          durationSeconds: cap.durationSeconds,
          style: cap.style,
          timingSource: cap.timingSource,
          cues: cap.cues,
        };
      } else if (!nextCaptions) {
        updates.captions = null;
      }
      const updated = await deps.updateVideoDraft(draftId, updates);
      return {
        result: {
          ok: true,
          draft: {
            id: updated?.id || draftId,
            title: updated?.title || draft.title,
            voiceoverEnabled: updated?.voiceoverEnabled !== false,
            captionsEnabled: updated?.captionsEnabled !== false,
            voice: updated?.voice || draft.voice || STOCK_DEFAULT_VOICE_ID,
          },
          note: `Updated draft "${updated?.title || draft.title}": Voiceover ${nextVoiceover ? "on" : "off"}, Captions ${nextCaptions ? "on" : "off"}. Still waits for Approve; nothing was posted.`,
        },
        links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
      };
    }

    if (action === "approve") {
      if (!deps.approveVideoDraft) return { result: { error: "Video draft approval is not available right now." } };
      if ((draft.items || []).some((it: any) => isBlockedItem(it)) || isBlockedItem({ title: draft.title })) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      const updated = await deps.approveVideoDraft(draftId);
      return {
        result: {
          ok: true,
          draft: { id: updated?.id || draftId, title: updated?.title || draft.title, status: updated?.status || "ready_for_review" },
          note: "Draft marked ready for review. Publishing never happens automatically from BossListers.",
        },
        links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
      };
    }

    if (action === "decline") {
      if (!deps.declineVideoDraft) return { result: { error: "Video draft decline is not available right now." } };
      const updated = await deps.declineVideoDraft(draftId, a.reason);
      return {
        result: {
          ok: true,
          draft: { id: updated?.id || draftId, title: updated?.title || draft.title, status: updated?.status || "declined" },
          note: `Declined video draft "${updated?.title || draft.title}". Nothing was published.`,
        },
      };
    }

    if (action === "schedule") {
      if (!deps.scheduleVideoDraft) return { result: { error: "Video draft scheduling is not available right now." } };
      const slot = a.scheduledFor === undefined || a.scheduledFor === "" ? null : a.scheduledFor;
      try {
        const updated = await deps.scheduleVideoDraft(draftId, slot);
        return {
          result: {
            ok: true,
            draft: { id: updated?.id || draftId, title: updated?.title || draft.title, scheduledFor: updated?.scheduledFor || null },
            note: updated?.scheduledFor
              ? `Scheduled "${updated.title}" for ${updated.scheduledFor} on the video calendar. Draft-only; nothing posts automatically.`
              : `Cleared the calendar slot for "${updated?.title || draft.title}".`,
          },
          links: [{ label: "Open Weekly Video Calendar", path: "/video-calendar" }],
        };
      } catch (err: any) {
        return { result: { error: err?.message || "Could not schedule the video draft." } };
      }
    }

    const connectionStates = deps.resolveVideoSiteConnections
      ? await deps.resolveVideoSiteConnections(draft)
      : { youtube: { connected: false }, tiktok: { connected: false }, instagram: { connected: false } };

    if (action === "generate_variants") {
      if (!isDraftApprovedForVariants(draft)) {
        return { result: { error: "Approve this video draft first before making YouTube, TikTok, and Instagram variants." } };
      }
      if (!deps.updateVideoDraft) return { result: { error: "Video draft updates are not available right now." } };
      const variants = buildSiteVariants(draft, { connectionStates, signinHubUrl: SIGNIN_HUB_URL });
      const updated = await deps.updateVideoDraft(draftId, { siteVariants: variants });
      return {
        result: {
          ok: true,
          draftId: updated?.id || draftId,
          variants: variants.map((v: any) => ({
            site: v.site,
            siteLabel: v.siteLabel,
            status: v.status,
            connected: v.connected,
            connectionLabel: v.connectionLabel,
          })),
          note: "Created YouTube Short, TikTok, and Instagram Reel draft variants. Nothing posts automatically.",
        },
        links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
      };
    }

    if (action === "approve_variant") {
      if (!deps.updateVideoDraft) return { result: { error: "Video draft updates are not available right now." } };
      const site = String(a.site || "").trim().toLowerCase();
      const existing = Array.isArray(draft.siteVariants) ? draft.siteVariants : [];
      if (!existing.length) return { result: { error: "Generate site variants first." } };
      try {
        const { variants, approvedVariant } = approveSiteVariant(existing, site);
        if (!approvedVariant) return { result: { error: `Variant for ${site} not found.` } };
        const hydrated = hydrateVariantConnections(variants, connectionStates, SIGNIN_HUB_URL);
        await deps.updateVideoDraft(draftId, { siteVariants: hydrated });
        return {
          result: {
            ok: true,
            draftId,
            variant: hydrated.find((v: any) => v.site === site),
            note: `${approvedVariant.siteLabel} draft variant approved. Nothing was posted automatically.`,
          },
          links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
        };
      } catch (err: any) {
        return { result: { error: err?.message || "Could not approve that site variant." } };
      }
    }

    // preview_variant
    const site = String(a.site || "").trim().toLowerCase();
    const existing = Array.isArray(draft.siteVariants) ? draft.siteVariants : [];
    const variant = existing.find((v: any) => v.site === site);
    if (!variant) return { result: { error: "Site variant not found. Generate site variants first." } };
    const preview = deps.previewVideoSiteVariant
      ? await deps.previewVideoSiteVariant(variant, draft)
      : { platform: site, dryRun: true, title: variant.title || null, caption: variant.caption || variant.description || null };
    return {
      result: {
        ok: true,
        draftId,
        site,
        preview,
        note: "Dry-run preview only. Nothing was posted.",
      },
    };
  }
  if (name === "video_draft_channel") {
    const links = [
      { label: "Open Video Drafts", path: "/video-drafts" },
      { label: "Open Connected accounts", path: "/connected-accounts" },
    ];
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} YouTube channels and tokens never go through chat.` }, links };
    }
    const action = String(a.action || "list").trim().toLowerCase();
    if (!["list", "set"].includes(action)) {
      return { result: { error: 'Use action "list" to see your connected YouTube channels, or "set" to choose/change a video draft\'s channel.' }, links };
    }
    const draftId = String(a.draftId || a.id || "").trim();
    const findDraft = async () =>
      deps.getVideoDraft
        ? deps.getVideoDraft(draftId)
        : deps.listVideoDrafts
          ? (await deps.listVideoDrafts()).find((d: any) => d.id === draftId) || null
          : null;

    const listConnected = async () => {
      if (!deps.listYouTubeChannels) return null;
      try {
        const raw = stripSecrets(await deps.listYouTubeChannels());
        return (Array.isArray(raw) ? raw : []).map((ch: any) => ({
          channelId: ch.channelId || null,
          channelTitle: ch.channelTitle || ch.accountIdentifier || null,
          channelSubscriberCount: ch.channelSubscriberCount || null,
          status: ch.status || "connected",
        }));
      } catch {
        return [];
      }
    };

    if (action === "list") {
      const channels = await listConnected();
      if (channels === null) {
        return { result: { error: "Connected YouTube channels are not available right now." }, links };
      }
      let draftSummary = null;
      if (draftId) {
        const draft = await findDraft();
        if (!draft) return { result: { error: "Video draft not found." }, links };
        draftSummary = {
          id: draft.id,
          title: draft.title,
          currentChannel: draft.youtubeChannelTitle || null,
          source: draft.youtubeChannelSource || null,
          note:
            draft.youtubeChannelSource === "category-default"
              ? "Default picked from the item category. Change it any time with action set."
              : draft.youtubeChannelSource === "manual"
                ? "Your pick. Change it any time with action set."
                : "No channel picked yet. Choose one with action set.",
        };
      }
      return {
        result: {
          ok: true,
          count: channels.length,
          channels,
          ...(draftSummary ? { draft: draftSummary } : {}),
          note: "Connected YouTube channels only, safe metadata — never tokens. Picking a channel for a draft never publishes anything.",
        },
        links,
      };
    }

    // action === "set" — metadata change stored with the draft; never publishes
    const channelId = String(a.channelId || a.channel || "").trim();
    if (!draftId) return { result: { error: "Give the exact video draftId first. List video drafts to find it." }, links };
    if (!channelId) return { result: { error: 'Give the connected "channelId" to use. Use action "list" to see them.' }, links };
    const draft = await findDraft();
    if (!draft) return { result: { error: "Video draft not found." }, links };
    if (!deps.setVideoDraftChannel) {
      return { result: { error: "Setting a draft's YouTube channel is not available right now. Open /video-drafts and use the channel dropdown instead." }, links };
    }
    const out = await deps.setVideoDraftChannel(draftId, channelId);
    if (!out?.ok) {
      return { result: { error: out?.error || "That YouTube channel is not connected. Use action list to see the connected ones." }, links };
    }
    return {
      result: {
        ok: true,
        draft: {
          id: out.draft?.id || draftId,
          title: out.draft?.title || draft.title,
          youtubeChannelId: out.draft?.youtubeChannelId || channelId,
          youtubeChannelTitle: out.draft?.youtubeChannelTitle || null,
          youtubeChannelSource: out.draft?.youtubeChannelSource || "manual",
        },
        note: `Draft "${out.draft?.title || draft.title}" now goes to ${out.draft?.youtubeChannelTitle || "the picked channel"}. Stored with the draft — nothing posts until you approve it and publish in Shelfline.`,
      },
      links,
    };
  }
  if (name === "propose_send_video_to_shelfline") {
    const draftId = String(a.draftId || a.id || "").trim();
    if (!draftId) return { result: { error: "Give the exact video draftId to send to Shelfline." } };
    const draft = deps.getVideoDraft
      ? await deps.getVideoDraft(draftId)
      : deps.listVideoDrafts
        ? (await deps.listVideoDrafts()).find((d: any) => d.id === draftId) || null
        : null;
    if (!draft) return { result: { error: "Video draft not found." } };
    if ((draft.items || []).some((it: any) => isBlockedItem(it)) || isBlockedItem({ title: draft.title })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    if (!["ready_for_review", "approved"].includes(String(draft.status || ""))) {
      return { result: { error: "Approve this video draft first so it is ready_for_review before sending to Shelfline." } };
    }
    const channelId = String(a.channelId || draft.channel?.id || "").trim();
    if (!channelId) {
      return { result: { error: "This draft has no Shelfline channelId yet. Pick a connected channel first." } };
    }
    const channelName = String(a.channelName || draft.channel?.name || channelId);
    return {
      result: {
        ok: true,
        draftId: draft.id,
        channelId,
        channelName,
        note: "Waiting for Josh to confirm. Nothing has been sent to Shelfline yet.",
      },
      action: {
        type: "send_video_to_shelfline",
        draftId: draft.id,
        channelId,
        channelName,
        title: draft.title,
        summary: `Send approved video draft “${draft.title}” to Shelfline (${channelName}) for review. Publishing still requires your tap in Shelfline.`,
      },
    };
  }
  if (name === "video_calendar") {
    const action = String(a.action || "read").trim().toLowerCase();
    if (!["read", "build"].includes(action)) {
      return { result: { error: 'Choose action: "read" or "build".' } };
    }
    const nowMs = deps.now ? deps.now() : Date.now();
    const weekStart = String(a.weekStart || getMondayWeekStart(new Date(nowMs))).slice(0, 10);
    const sinceIso = new Date(nowMs - 90 * 86400000).toISOString();
    const [channels, mapping, drafts, links, orders] = await Promise.all([
      deps.listVideoChannels ? deps.listVideoChannels().catch(() => []) : Promise.resolve([]),
      deps.getVideoCategoryMapping ? deps.getVideoCategoryMapping().catch(() => ({})) : Promise.resolve({}),
      deps.listVideoDrafts ? deps.listVideoDrafts().catch(() => []) : Promise.resolve([]),
      deps.listVideoLinks ? deps.listVideoLinks().catch(() => []) : Promise.resolve([]),
      deps.listOrders(sinceIso).catch(() => []),
    ]);
    const scoreboard = buildVideoScoreboard({ drafts, orders, links });
    const learnLoop = analyzeVideoScoreboard(scoreboard);

    if (action === "read") {
      let calendar = deps.getSavedVideoCalendar ? await deps.getSavedVideoCalendar(weekStart) : null;
      const stockCommercials = stockCommercialDraftEntries(drafts);
      if (calendar) {
        const existingDraftIds = new Set((calendar.slots || []).map((s: any) => s.draftId).filter(Boolean));
        const scheduledStock = stockCommercials.filter((s: any) => s.scheduledFor && !existingDraftIds.has(s.draftId));
        if (scheduledStock.length) {
          calendar = { ...calendar, slots: [...(calendar.slots || []), ...scheduledStock] };
        }
      }
      return {
        result: {
          ok: true,
          weekStart,
          calendar,
          slotCount: calendar?.slots?.length || 0,
          stockCommercials,
          learnLoop: {
            enoughData: learnLoop.enoughData,
            bestDaysOverall: learnLoop.bestDaysOverall,
            statusText: learnLoop.statusText,
          },
        },
        links: [
          { label: "Open Weekly Video Calendar", path: "/video-calendar" },
          { label: "Open Video Drafts", path: "/video-drafts" },
        ],
      };
    }

    // action === "build" ("Build my week", strictly draft-only)
    if (!deps.buildWeeklyVideoCalendar) {
      return { result: { error: "Weekly video calendar builder is not available right now." } };
    }
    const products = await deps.listProducts().catch(() => []);
    const built = await deps.buildWeeklyVideoCalendar({
      products,
      orders,
      channels,
      categoryMapping: mapping,
      learnLoop,
      weekStart,
    });
    return {
      result: {
        ok: true,
        weekStart,
        createdCount: Array.isArray(built?.createdDrafts) ? built.createdDrafts.length : Number(built?.createdCount || 0),
        skippedExisting: Number(built?.skippedExisting || 0),
        calendar: built?.calendar || null,
        learnLoop: {
          enoughData: learnLoop.enoughData,
          bestDaysOverall: learnLoop.bestDaysOverall,
          statusText: learnLoop.statusText,
        },
        note: "Built your weekly video calendar as drafts only. Nothing posts until you approve.",
      },
      links: [
        { label: "Open Weekly Video Calendar", path: "/video-calendar" },
        { label: "Open Video Drafts", path: "/video-drafts" },
      ],
    };
  }
  if (name === "propose_video_draft_to_ebay") {
    const draftId = String(a.draftId || a.id || "").trim();
    if (!draftId) {
      return { result: { error: "Give the exact approved video draftId first. List video drafts to find it." } };
    }
    const listingOverride =
      a.listingId || a.sku || a.offerId
        ? {
            listingId: a.listingId ? String(a.listingId).trim() : null,
            sku: a.sku ? String(a.sku).trim() : null,
            offerId: a.offerId ? String(a.offerId).trim() : null,
            title: a.title ? String(a.title).trim() : null,
            listedOnEbay: true,
          }
        : undefined;
    if (listingOverride && isBlockedItem(listingOverride)) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    if (!deps.previewVideoDraftForEbay) {
      return { result: { error: "eBay listing video draft check is not available right now." } };
    }
    const preview = await deps.previewVideoDraftForEbay({ draftId, listingOverride });
    if (!preview?.ok || !preview?.video?.sha256) {
      return {
        result: {
          ok: false,
          code: preview?.code,
          error: preview?.error || "This video draft cannot be put on an eBay listing.",
          ...(Array.isArray(preview?.violations) && preview.violations.length ? { violations: preview.violations } : {}),
        },
        links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
      };
    }
    const resolvedListing = preview.listing || listingOverride || {};
    const label = resolvedListing.title || resolvedListing.listingId || resolvedListing.sku || preview.listingKey;
    const videoName = preview.video?.name || `draft:${draftId}`;
    return {
      result: {
        ok: true,
        draftId,
        listingKey: preview.listingKey,
        listing: resolvedListing,
        video: {
          name: videoName,
          bytes: preview.video.bytes,
          sha256: preview.video.sha256,
          needsConversion: Boolean(preview.video.needsConversion),
        },
        rulesCheck: preview.rulesCheck || { lengthOk: true, sizeOk: true, formatOk: true, contentOk: true, trackedLinksSocialOnly: true },
        note: "Confirm card shown to Josh. Nothing has been uploaded or attached to eBay yet. Tracked links stay on social posts only.",
      },
      action: {
        type: "ebay_listing_video_send",
        draftId,
        listing: resolvedListing,
        listingKey: preview.listingKey,
        videoPath: `draft:${draftId}`,
        videoName,
        videoSha256: preview.video.sha256,
        summary: `Upload approved video draft “${videoName}” and put it on live eBay listing “${label}” (${preview.listingKey}). Checks eBay rules, waits for eBay processing, and sets only videoIds. Tracked links stay on social posts only.`,
      },
      links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
    };
  }
  if (name === "ebay_listing_video" || name === "propose_ebay_listing_video") {
    const draftId = a.draftId ? String(a.draftId).trim() : null;
    if (name === "ebay_listing_video" && draftId) {
      const draftAction = String(a.action || (a.idempotencyKey ? "poll" : "preview"))
        .trim()
        .toLowerCase();
      const listingOverride =
        a.listingId || a.sku || a.offerId
          ? {
              listingId: a.listingId ? String(a.listingId).trim() : null,
              sku: a.sku ? String(a.sku).trim() : null,
              offerId: a.offerId ? String(a.offerId).trim() : null,
              listedOnEbay: true,
            }
          : undefined;
      if (draftAction === "poll") {
        if (!deps.pollVideoDraftEbayStatus) {
          return { result: { error: "eBay listing video draft polling is not available right now." } };
        }
        const polled = await deps.pollVideoDraftEbayStatus({
          draftId,
          idempotencyKey: a.idempotencyKey ? String(a.idempotencyKey) : undefined,
          listingOverride,
        });
        return { result: polled };
      }
      if (!deps.previewVideoDraftForEbay) {
        return { result: { error: "eBay listing video draft preview is not available right now." } };
      }
      const preview = await deps.previewVideoDraftForEbay({ draftId, listingOverride });
      if (!preview?.ok) {
        return {
          result: {
            ok: false,
            code: preview?.code,
            error: preview?.error || "This video draft failed eBay video rules.",
            ...(Array.isArray(preview?.violations) && preview.violations.length ? { violations: preview.violations } : {}),
          },
        };
      }
      return {
        result: {
          ok: true,
          draftId,
          listingKey: preview.listingKey,
          listing: preview.listing,
          video: preview.video,
          rulesCheck: preview.rulesCheck,
          note: "Read-only eBay rules check passed (zero eBay calls). Use propose_video_draft_to_ebay when ready to confirm and put it on eBay.",
        },
      };
    }
    const sku = a.sku ? String(a.sku).trim() : null;
    const products = sku ? await deps.listProducts().catch(() => []) : [];
    const matchedProduct: any = sku ? products.find((p) => p.sku === sku) || null : null;
    const listing = {
      listingId: a.listingId ? String(a.listingId).trim() : matchedProduct?.ebay_listing_id || null,
      sku: sku || matchedProduct?.sku || null,
      offerId: a.offerId ? String(a.offerId).trim() : matchedProduct?.ebay_offer_id || null,
      title: a.title ? String(a.title).trim() : matchedProduct?.title || null,
      slug: a.slug ? String(a.slug).trim() : matchedProduct?.slug || null,
      listedOnEbay:
        a.listedOnEbay !== undefined
          ? Boolean(a.listedOnEbay)
          : Boolean(matchedProduct?.ebay_listing_id || matchedProduct?.source === "ebay"),
    };
    if (!listing.listingId && !listing.sku && !listing.offerId) {
      return { result: { error: "Give a listing sku, listingId, or offerId first." } };
    }
    if (isBlockedItem(listing) || (matchedProduct && isBlockedItem(matchedProduct))) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }

    if (name === "ebay_listing_video") {
      const action = String(a.action || (a.videoPath ? "preview" : a.idempotencyKey ? "poll" : "list"))
        .trim()
        .toLowerCase();
      if (!["list", "preview", "poll"].includes(action)) {
        return { result: { error: "Choose action: list, preview, or poll." } };
      }
      if (action === "list") {
        if (!deps.listEbayListingVideos) {
          return { result: { error: "eBay listing video lookup is not available right now." } };
        }
        const info = await deps.listEbayListingVideos(listing);
        return {
          result: {
            ok: true,
            ...info,
            note: "Read-only lookup (zero eBay calls). Pass videoPath with propose_ebay_listing_video to attach one after Confirm.",
          },
        };
      }
      if (action === "preview") {
        if (!a.videoPath) return { result: { error: "Give videoPath to preview for this eBay listing." } };
        if (!deps.previewEbayListingVideo) {
          return { result: { error: "eBay listing video preview is not available right now." } };
        }
        const preview = await deps.previewEbayListingVideo({ listing, videoPath: String(a.videoPath) });
        if (!preview?.ok) return { result: { ok: false, error: preview?.error || "Video preview failed.", code: preview?.code } };
        return {
          result: {
            ok: true,
            listingKey: preview.listingKey,
            video: preview.video,
            needsConversion: preview.needsConversion,
            conversionReasons: preview.conversionReasons || [],
            note: "Read-only video preview (zero eBay calls). Use propose_ebay_listing_video when ready to confirm and attach it on eBay.",
          },
        };
      }
      if (!deps.pollEbayListingVideo) {
        return { result: { error: "eBay listing video polling is not available right now." } };
      }
      const polled = await deps.pollEbayListingVideo({
        listing,
        idempotencyKey: a.idempotencyKey ? String(a.idempotencyKey) : undefined,
      });
      return { result: polled };
    }

    // propose_ebay_listing_video -> dry-run preview + ONE Confirm card (publishes to live eBay listing!)
    const videoPath = String(a.videoPath || "").trim();
    if (!videoPath) {
      return { result: { error: "Choose a videoPath first (use ebay_listing_video to list available commercials/uploads)." } };
    }
    if (!deps.previewEbayListingVideo) {
      return { result: { error: "eBay listing video preview is not available right now." } };
    }
    const preview = await deps.previewEbayListingVideo({ listing, videoPath });
    if (!preview?.ok || !preview?.video?.sha256) {
      return {
        result: {
          ok: false,
          code: preview?.code,
          error: preview?.error || "This video cannot be sent to eBay yet.",
        },
      };
    }
    const label = listing.title || listing.sku || listing.listingId || preview.listingKey;
    const videoName = preview.video?.name || videoPath;
    return {
      result: {
        ok: true,
        listingKey: preview.listingKey,
        video: { name: videoName, bytes: preview.video.bytes, sha256: preview.video.sha256 },
        note: "Confirm card shown to Josh. Nothing has been uploaded or attached to eBay yet.",
      },
      action: {
        type: "ebay_listing_video_send",
        listing,
        listingKey: preview.listingKey,
        videoPath,
        videoName,
        videoSha256: preview.video.sha256,
        summary: `Upload and attach video “${videoName}” to live eBay listing “${label}” (${preview.listingKey}). Uses official eBay Media + listing API with before/after safety diff.`,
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
  if (name === "stock_photo_finder") {
    const sku = String(a.sku || "").trim();
    const action = String(a.action || "search").trim().toLowerCase();
    const links = [{ label: "Open Stock", path: "/stock" }];
    if (!sku) {
      return {
        result: { error: "Name the stock item's exact SKU first (inventory_search can find it). Nothing was searched or changed." },
        links,
      };
    }
    if (!deps.searchStockPhotosForSku) {
      return { result: { error: "Stock photo search is not available right now. Open Stock and tap Find stock photo on the item." }, links };
    }
    if (!["search", "use"].includes(action)) {
      return { result: { error: 'Use action "search" to list free candidates, or action "use" with a candidate index to prepare the Confirm card.' }, links };
    }
    const out = stripSecrets(await deps.searchStockPhotosForSku(sku));
    if (out?.blocked || out?.ok === false) {
      return { result: { error: out?.error || "This item can't be given a stock photo." }, links };
    }
    if (out?.eligible === false) {
      return {
        result: { ok: true, eligible: false, sku, warning: out.warning || "Used items need real photos of the actual item. A stock picture is reference only, so the finder stays off.", candidates: [] },
        links,
      };
    }
    const candidates = (Array.isArray(out?.candidates) ? out.candidates : []).map((c: any, index: number) => ({
      index,
      url: c.url,
      thumbUrl: c.thumbUrl || c.url,
      title: c.title || "",
      source: c.source || "",
      licence: c.licence || "",
      licenceUrl: c.licenceUrl || "",
      pageUrl: c.pageUrl || c.url,
    }));
    if (action === "use") {
      const index = Number(a.index ?? a.candidateIndex ?? a.candidate);
      if (!Number.isInteger(index) || index < 0) {
        return { result: { error: 'Say which candidate number to use, like {"action":"use","index":1}. Nothing was changed.' }, links };
      }
      const chosen = candidates[index];
      if (!chosen) {
        return { result: { error: `There ${candidates.length === 1 ? "is only 1 candidate" : `are ${candidates.length} candidates`} right now, so number ${index} does not exist. Search again first. Nothing was changed.` }, links };
      }
      return {
        result: {
          ok: true,
          readyToUse: { index: chosen.index, title: chosen.title, source: chosen.source, licence: chosen.licence },
          note: "Confirm card shown. Nothing changes until Josh taps Confirm — the stock photo becomes photo 1, his own photos stay after it and are never removed, and the source + licence are saved with the photo.",
        },
        action: {
          type: "stock_photo_use",
          sku,
          index,
          summary: `Use stock photo ${index + 1}${chosen.title ? ` "${chosen.title}"` : ""} as photo 1 for ${sku}. Source: ${chosen.source}. Licence: ${chosen.licence}. Your own photos stay after it and are never removed.`,
        },
        links,
      };
    }
    return {
      result: {
        ok: true,
        eligible: true,
        sku,
        query: out?.query || "",
        candidates,
        note: out?.note || "Free photos only, each with its source and licence. Josh taps one on the Stock page — or says use <number> here for a Confirm card. Nothing is applied automatically.",
      },
      links,
    };
  }
  if (name === "key_station") {
    const links = [{ label: "Open Key Station", path: "/key-station" }];
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} The Key Station never takes a password, code, or token in chat — open Key Station and type it in the browser window yourself.` }, links };
    }
    const action = String(a.action || "status").trim().toLowerCase();
    if (!["status", "start", "continue"].includes(action)) {
      return { result: { error: 'Use action "status" to read the step list, "start" with a site to open the walk-through, or "continue" after Josh finished a Your-turn step in the Station.' }, links };
    }
    if (!deps.keyStationAction) {
      return { result: { error: "The Key Station is not available right now. Open Key Station from Connections and pick the site there." }, links };
    }
    const stepTexts = (out: any) => (Array.isArray(out?.steps) ? out.steps.map((s: any) => (typeof s === "string" ? s : s?.text)).filter(Boolean).slice(-10) : []);
    if (action === "start") {
      const requested = String(a.site || a.siteId || a.platform || a.channel || "").trim();
      if (!requested) {
        return { result: { error: "Name the site first, like youtube, ebay, pinterest, instagram, tiktok, x, threads, linkedin, facebook, or shopify. Nothing was opened." }, links };
      }
      const target = resolveAccountPlatform(requested);
      if (!target) {
        return { result: { error: `I don't have a Key Station job for "${requested}". Sites: eBay, Shopify, Pinterest, YouTube, Facebook, Instagram, TikTok, X, Threads, LinkedIn. Bonanza, Facebook Marketplace and Whatnot use Add key on Connections instead.` }, links };
      }
      const modeWords = String(a.mode || "signin").trim().toLowerCase();
      const mode = ["signup", "create", "createaccount", "new account", "register"].includes(modeWords.replace(/[^a-z ]/g, "").trim()) || modeWords.includes("signup") || modeWords.includes("create")
        ? "signup"
        : ["reconnect", "connect"].includes(modeWords)
          ? "reconnect"
          : "signin";
      let out: any;
      try {
        out = stripSecrets(await deps.keyStationAction("start", { siteId: target.id, mode }));
      } catch (e: any) {
        return { result: { error: String(e?.message || "The Key Station could not start that job.").slice(0, 260) }, links };
      }
      return {
        result: {
          ok: true,
          started: { site: target.label || target.id, siteId: target.id, mode },
          stage: out?.stage || "",
          waitingForYou: out?.waitingForYou || null,
          steps: stepTexts(out),
          note: "Josh asked, so the job starts with no extra Confirm card — his asking is the permission. Buddy fills only shop/business/category/public-contact fields from saved settings; a password comes only from the vault; one-time codes, robot checks, payment, terms and consent wait for Josh himself in the Station window. Watch it live on the Key Station page.",
        },
        links: [{ label: `Open Key Station — ${target.label || target.id}`, path: `/key-station?site=${encodeURIComponent(target.id)}&mode=${mode}` }],
      };
    }
    let out: any;
    try {
      out = stripSecrets(await deps.keyStationAction(action, {}));
    } catch (e: any) {
      return { result: { error: String(e?.message || "The Key Station could not do that right now.").slice(0, 260) }, links };
    }
    return {
      result: {
        ok: true,
        active: !!out?.active,
        site: out?.siteLabel || null,
        siteId: out?.siteId || null,
        mode: out?.mode || null,
        stage: out?.stage || "",
        finished: !!out?.finished,
        waitingForYou: out?.waitingForYou || null,
        steps: stepTexts(out),
        recordedSteps: Array.isArray(out?.recordedSteps) ? out.recordedSteps : [],
        vaultSaved: out?.vaultSaved?.saved ? { saved: true, last4: out.vaultSaved.last4 || null } : null,
        note: action === "continue"
          ? "Buddy is re-checking the page. If a step still needs Josh, the step list says Waiting for YOU — he acts in the Station window, never in chat."
          : "Read-only step list. Secrets never appear here: passwords stay in the vault, and codes/CAPTCHAs/payment/terms always wait for Josh in the browser window.",
      },
      links: out?.siteId ? [{ label: "Open Key Station", path: `/key-station?site=${encodeURIComponent(out.siteId)}&mode=${encodeURIComponent(out.mode || "signin")}` }] : links,
    };
  }
  if (name === "new_ebay_listings") {
    const links = [{ label: "Open Command — New from eBay", path: "/command" }];
    const action = String(a.action || "status").trim().toLowerCase();
    if (action !== "status") {
      return { result: { error: 'Read-only tool: use action "status", optionally with an exact "sku" to focus one new listing.' }, links };
    }
    let rows: any[];
    try {
      if (deps.listNewEbayListings) {
        rows = await deps.listNewEbayListings(deps.tenantId);
      } else {
        const { listNewEbayListings } = require("../newEbayListings");
        rows = await listNewEbayListings(deps.tenantId, {});
      }
    } catch {
      return { result: { error: "New-from-eBay list is not available right now. The scheduled stock sync keeps recording new eBay listings; check Command again shortly." }, links };
    }
    const wantedSku = String(a.sku || "").trim();
    const shaped = (Array.isArray(rows) ? rows : [])
      .filter((r: any) => !wantedSku || String(r.sku || "") === wantedSku)
      .slice(0, 10)
      .map((r: any) => ({
        sku: r.sku || null,
        title: r.title || null,
        price: r.price != null ? Number(r.price) : null,
        imageUrl: r.image_url || r.imageUrl || null,
        firstSeenAt: r.first_seen_at || null,
        videoDraftWaiting: Boolean(r.video_draft_id),
        carryOver: r.carry_over?.summary || "Not checked yet — the next stock sync after this listing appeared writes the report.",
        carryOverSites: Array.isArray(r.carry_over?.sites)
          ? r.carry_over.sites.map((s: any) => ({ site: s.site, label: s.label, state: s.state, reason: s.reason }))
          : [],
      }));
    return {
      result: {
        ok: true,
        count: shaped.length,
        newListings: shaped,
        note: "Read-only. These are eBay listings the scheduled stock sync saw for the first time, recorded once each. Nothing here posts anywhere; to carry one to another connected site use Outbound sync or propose_outbound_stock_sync (Confirm card first).",
      },
      links,
    };
  }
  if (name === "youtube_channels") {
    const links = [{ label: "Open Connected accounts", path: "/connected-accounts" }];
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} YouTube channels and tokens never go through chat.` }, links };
    }
    const action = String(a.action || "status").trim().toLowerCase();
    if (!["status", "start"].includes(action)) {
      return { result: { error: 'Use action "status" to list connected YouTube channels, or "start" to get the Google sign-in link for adding one.' }, links };
    }
    if (action === "start") {
      if (!deps.startYouTubeChannelConnection) {
        return { result: { error: "Adding a YouTube channel is not available right now. Open Connected accounts and tap Add another YouTube channel instead." }, links };
      }
      try {
        const out = stripSecrets(await deps.startYouTubeChannelConnection());
        if (!out.authUrl) {
          return { result: { error: out.error || "Could not start the YouTube sign-in link." }, links };
        }
        return {
          result: {
            ok: true,
            started: true,
            note: "Open the link to sign in to Google and pick the channel to connect (Cards, Diecast, or a brand account). After you pick, the channel appears in Connected accounts with its own status, auto-refresh and remove button.",
          },
          links: [{ label: "Add a YouTube channel", path: out.authUrl }],
        };
      } catch (e: any) {
        return { result: { error: String(e?.message || "The YouTube sign-in link could not be created.").slice(0, 260) }, links };
      }
    }
    if (!deps.listYouTubeChannels) {
      return { result: { error: "Connected YouTube channels are not available right now." }, links };
    }
    try {
      const channels = stripSecrets(await deps.listYouTubeChannels());
      const list = (Array.isArray(channels) ? channels : []).map((ch: any) => ({
        channelId: ch.channelId || null,
        channelTitle: ch.channelTitle || ch.accountIdentifier || null,
        channelThumbnailUrl: ch.channelThumbnailUrl || null,
        channelSubscriberCount: ch.channelSubscriberCount || null,
      }));
      return {
        result: {
          ok: true,
          count: list.length,
          channels: list,
          note: "Safe metadata only — no tokens are returned. Each connected YouTube channel is its own vault slot with its own refresh token, status, auto-refresh and a remove button on Connected accounts.",
        },
        links,
      };
    } catch (e: any) {
      return { result: { error: String(e?.message || "Connected YouTube channels could not be read.").slice(0, 260) }, links };
    }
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
  if (name === "promotion_capabilities") {
    let pinterestStatus: any = null;
    if (deps.getPinterestStatusSummary) { try { pinterestStatus = await deps.getPinterestStatusSummary(); } catch { /* show honest fallback */ } }
    return {
      result: {
        storeFeed: "https://jardinsoutpost.pages.dev/feed.csv",
        googleMerchantCenterApi: false,
        metaFeedBuilder: true,
        metaCatalogAutomaticRefresh: Boolean(
          process.env.FB_ACCESS_TOKEN && process.env.FB_PAGE_ID && process.env.ADS_ORGANIC !== "OFF",
        ),
        facebookInstagramPhotoPosting: true,
        pinterestPhotoPosting: Boolean(pinterestStatus ? ["connected", "expiring_soon", "working"].includes(pinterestStatus.status) && pinterestStatus.selectedBoardId : (process.env.PINTEREST_ACCESS_TOKEN || process.env.PINTEREST_TOKEN) && process.env.PINTEREST_BOARD_ID),
        tiktokInboxUpload: true,
        dailyScheduler: Boolean(process.env.MORNING_RUN_SECRET || process.env.CRON_SECRET),
        saleAttributionCapture: Boolean(process.env.ADS_WEBHOOK_SECRET),
        bookEngine: true,
        tiktokDraftCsv: "/my-store",
        note: "Pinterest photo posting requires Josh to sign in and pick a board in Connected accounts; Google feed registration is manual. Ads uses signed store events and tagged orders. Scheduled daily execution runs through Morning Run.",
      },
    };
  }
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
            summary: `Post “${item.title || item.sku}” with its real price, photo, store link, and attribution tags to Facebook and Instagram, plus Pinterest when Josh has signed in and picked a board.`,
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
  if (name === "photo_background_remove") {
    const p = (await deps.listProducts()).find((x) => x.sku === String(a.sku));
    if (!p) return { result: { error: "No item with that SKU. Search inventory first." } };
    const photoUrl = (p as any).photos?.[0] || p.image_url || null;
    if (!photoUrl) return { result: { error: `Item ${p.sku} has no photo to cut out.` } };
    if (!deps.removePhotoBackground)
      return {
        result: {
          sku: p.sku,
          available: false,
          note: "Free local background removal is not configured on this server (install rembg: pip install -r scripts/requirements-bg-removal.txt). No paid engine was used.",
        },
      };
    const backgroundId = a.backgroundId ? String(a.backgroundId) : undefined;
    const edit = (a.brightness != null || a.contrast != null || a.rotate != null || a.cropAspect != null)
      ? {
          brightness: a.brightness != null ? Number(a.brightness) : undefined,
          contrast: a.contrast != null ? Number(a.contrast) : undefined,
          rotate: a.rotate != null ? Number(a.rotate) : undefined,
          cropAspect: a.cropAspect != null ? String(a.cropAspect) : undefined,
        }
      : undefined;
    const cutout = await deps.removePhotoBackground({ photoUrl: String(photoUrl), backgroundId, edit });
    if (cutout?.limited) {
      return { result: { sku: p.sku, available: false, error: cutout.error || "Customer usage limit reached. Please try again later." } };
    }
    return {
      result: {
        sku: p.sku,
        title: p.title,
        provider: cutout?.provider || null,
        model: cutout?.model || null,
        coverage_pct: cutout?.coveragePct ?? null,
        backgroundId: cutout?.backgroundId || backgroundId || "original",
        cutoutDataUrl: cutout?.cutoutDataUrl || null,
        backgroundDataUrl: cutout?.backgroundDataUrl || null,
        editedDataUrl: cutout?.editedDataUrl || null,
        edit: cutout?.edit || edit || null,
        note: "Free local cutout" + (cutout?.backgroundDataUrl ? " on the picked generated background with a soft contact shadow" : "") + (cutout?.editedDataUrl ? ", with the requested crop/rotate/brightness/contrast edit saved as a copy" : "") + "; the original photo is unchanged and only the background was removed. No cost, nothing posted.",
      },
    };
  }
  if (name === "propose_styleframe_render") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} StyleFrame links and photos never go through chat.` } };
    }
    const action = String(a.action || "list").trim().toLowerCase();
    const presets = STYLEFRAME.listPresets();
    if (action === "list") {
      return {
        result: {
          ok: true,
          presets,
          note: "Six StyleFrame presets. Rendering keyframes or a 360 gif needs your Confirm card — re-rendering replaces that preset's previous keyframes; the cutout and original photo are never altered. Nothing posts.",
        },
        links: [{ label: "Open StyleFrame Studio", path: "/styleframe" }],
      };
    }
    if (action !== "render") {
      return { result: { error: 'Use action "list" to see the presets, or "render" to render one (needs a Confirm card).' } };
    }
    let normalized;
    try {
      normalized = STYLEFRAME.normalizeStyleframeRequest({
        preset: a.preset != null ? String(a.preset) : undefined,
        renderAction: a.renderAction != null ? String(a.renderAction) : undefined,
        action: a.action != null && a.renderAction == null ? undefined : undefined,
        sku: a.sku != null ? String(a.sku) : "item",
        cutoutUrl: a.cutoutUrl != null ? String(a.cutoutUrl) : a.cutout_url != null ? String(a.cutout_url) : undefined,
      });
    } catch (e: any) {
      return { result: { error: e?.message || "Pick a valid preset and render action." } };
    }
    const isGif = normalized.action === "render_gif";
    return {
      result: {
        ok: true,
        note: "Waiting for Josh to confirm. Nothing was rendered yet.",
        preset: normalized.preset,
        renderAction: normalized.action,
        sku: normalized.sku,
        cutoutUrl: normalized.cutoutUrl,
      },
      action: {
        type: "render_styleframe",
        cutoutUrl: normalized.cutoutUrl,
        preset: normalized.preset,
        renderAction: normalized.action,
        sku: normalized.sku,
        summary: `Render ${isGif ? "the 360° turntable GIF" : "the four styleframe keyframes"} with the ${normalized.preset} preset into public/styleframes/${normalized.sku}/ (replaces this preset's previous keyframes; the original photo is untouched).`,
      },
    };
  }
  if (name === "photo_listing_draft") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    const mimeType = LISTING_PHOTO_MIMES.includes(String(a.imageMediaType || "")) ? String(a.imageMediaType) : null;
    if (!mimeType) {
      return { result: { error: "Send imageMediaType as image/jpeg, image/png, image/webp, image/heic or image/heif." } };
    }
    const b64 = typeof a.imageBase64 === "string" ? a.imageBase64 : "";
    if (!b64) {
      return { result: { error: "Missing imageBase64. Ask Josh to attach the photo again." } };
    }
    const cost = a.cost == null || a.cost === "" ? null : Number(a.cost);
    if (!deps.analyzeListingPhoto) {
      return { result: { error: "Photo reading is not available right now." } };
    }
    try {
      const out = await deps.analyzeListingPhoto({ imageBase64: b64, mediaType: mimeType, cost: cost != null && Number.isFinite(cost) && cost >= 0 ? cost : null });
      if (out && out.ok) {
        return {
          result: {
            ...out,
            note: "Draft preview only — nothing was saved or posted. When Josh approves, the usual save/list Confirm cards call the real code.",
          },
        };
      }
      return { result: { ok: false, error: out?.error || "I couldn't read that photo just now." } };
    } catch (e: any) {
      return { result: { ok: false, error: "I couldn't read that photo just now. Try again." } };
    }
  }
  if (name === "variation_photos_preview") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    if (!deps.analyzeVariationPhotos) {
      return { result: { error: "Variation photo analysis is not available right now." } };
    }
    const action = String(a.action || "suggest").trim().toLowerCase();
    if (!["analyze_chunk", "suggest", "group", "edit"].includes(action)) {
      return { result: { error: 'Use action "analyze_chunk", "suggest", "group" or "edit". Nothing posts.' } };
    }
    const photos = Array.isArray(a.photos)
      ? a.photos.slice(0, MAX_VARIATION_PHOTOS).map((p: any, i: number) => ({
          imageBase64: typeof p?.imageBase64 === "string" ? p.imageBase64 : "",
          mediaType: typeof p?.mediaType === "string" ? p.mediaType : "image/jpeg",
          index: Number.isInteger(p?.index) ? p.index : i,
        }))
      : undefined;
    try {
      const out = await deps.analyzeVariationPhotos({
        action,
        photos,
        startIndex: Number.isInteger(a.startIndex) ? Number(a.startIndex) : undefined,
        analyses: Array.isArray(a.analyses) ? a.analyses.slice(0, MAX_VARIATION_PHOTOS) : undefined,
        draft: a.draft,
        instruction: a.instruction != null ? String(a.instruction).slice(0, 500) : undefined,
        correction: a.correction != null ? String(a.correction).slice(0, 500) : undefined,
      });
      const note = "Private variation draft preview only — nothing is saved or posted, and variation posting is not offered from here.";
      return { result: out && out.ok ? { ...out, note } : { ok: false, error: out?.error || "Variation photo analysis failed." } };
    } catch {
      return { result: { ok: false, error: "Variation photo analysis failed. The completed chunks are safe to retry." } };
    }
  }
  if (name === "analyze_product_photo") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    if (!deps.analyzeProductPhoto) {
      return { result: { error: "Product photo analysis is not available right now." } };
    }
    const mimeType = PRODUCT_IMAGE_MIMES.includes(String(a.imageMediaType || "")) ? String(a.imageMediaType) : null;
    if (!mimeType || typeof a.imageBase64 !== "string" || !a.imageBase64) {
      return { result: { error: "Send imageBase64 and imageMediaType (jpeg, png, gif or webp)." } };
    }
    try {
      const out = await deps.analyzeProductPhoto({ imageBase64: a.imageBase64, imageMediaType: mimeType });
      if (out?.limited) return { result: { available: false, error: out.error || "Customer usage limit reached. Please try again later." } };
      if (out?.unavailable) return { result: { available: false, error: out.error } };
      return { result: out && out.ok ? { ...out, note: "Read-only analysis — nothing was saved. Spends paid Anthropic credits only when Josh asks." } : { ok: false, error: out?.error || "Image analysis failed." } };
    } catch (e: any) {
      return { result: { ok: false, error: e?.message || "Image analysis failed. Please try again." } };
    }
  }
  if (name === "extract_product_from_photo") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    if (!deps.extractProductFromPhoto) {
      return { result: { error: "Photo extraction is not available right now." } };
    }
    const mimeType = PRODUCT_IMAGE_MIMES.includes(String(a.imageMediaType || "")) ? String(a.imageMediaType) : null;
    if (!mimeType || typeof a.imageBase64 !== "string" || !a.imageBase64) {
      return { result: { error: "Send imageBase64 and imageMediaType (jpeg, png, gif or webp)." } };
    }
    try {
      const out = await deps.extractProductFromPhoto({ imageBase64: a.imageBase64, imageMediaType: mimeType });
      if (out?.unavailable) return { result: { available: false, error: out.error } };
      return { result: out && out.ok ? { ...out, note: "Read-only extraction — nothing was saved. Spends paid Anthropic credits only when Josh asks." } : { ok: false, error: out?.error || "Failed to extract product information." } };
    } catch (e: any) {
      return { result: { ok: false, error: e?.message || "Failed to extract product information." } };
    }
  }
  if (name === "omni_analyze") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    const type = String(a.type || "").trim().toLowerCase();
    if (!["image", "text"].includes(type)) {
      return { result: { error: 'Use type "image" with imageBase64, or type "text" with a query.' } };
    }
    if (!deps.omniAnalyze) {
      return { result: { error: "Product analysis is not available right now." } };
    }
    try {
      const out = await deps.omniAnalyze({
        type,
        query: a.query != null ? String(a.query) : undefined,
        imageBase64: a.imageBase64 != null ? String(a.imageBase64) : undefined,
        imageMediaType: a.imageMediaType != null ? String(a.imageMediaType) : undefined,
      });
      if (out && out.ok) return { result: { ...out, note: "Read-only analysis from the shared Omni-Lister analyzer — nothing was saved, stored or posted." } };
      return { result: out && out.limited ? { available: false, error: out.error || "Customer usage limit reached. Please try again later." } : { ok: false, error: out?.error || "Product analysis failed. Please try again." } };
    } catch {
      return { result: { ok: false, error: "Product analysis failed. Please try again." } };
    }
  }
  if (name === "omni_copywrite") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    const name = String(a.name || "").trim();
    if (!name) {
      return { result: { error: 'Tell me the product name (for example {"name":"Nike Hoodie Black L"}).' } };
    }
    if (!deps.omniCopywrite) {
      return { result: { error: "Ad copy generation is not available right now." } };
    }
    const price = a.price == null || a.price === "" ? 0 : Number(a.price);
    try {
      const out = await deps.omniCopywrite({
        name: name.slice(0, 200),
        description: a.description != null ? String(a.description).slice(0, 2000) : "",
        price: Number.isFinite(price) ? price : 0,
        sku: a.sku != null ? String(a.sku).slice(0, 64) : "SKU-ITEM",
        image_url: a.image_url != null ? String(a.image_url).slice(0, 2000) : null,
        cutout_url: a.cutout_url != null ? String(a.cutout_url).slice(0, 2000) : null,
        reviews: a.reviews && typeof a.reviews === "object" ? a.reviews : {},
        variantIndex: Number.isInteger(a.variantIndex) ? Number(a.variantIndex) : 0,
        aspect: a.aspect != null ? String(a.aspect) : "9:16",
      });
      if (out && out.ok) return { result: { ...out, note: "Ad copy and commercial mission only — nothing is posted, and nothing was stored." } };
      return { result: out && out.limited ? { available: false, error: out.error || "Customer usage limit reached. Please try again later." } : { ok: false, error: out?.error || "Failed to generate ad copy." } };
    } catch {
      return { result: { ok: false, error: "Failed to generate ad copy and commercial mission." } };
    }
  }
  if (name === "reseller_scan") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    if (!deps.resellerScan) {
      return { result: { error: "The scan pipeline is not available right now." } };
    }
    const photos = Array.isArray(a.photos)
      ? a.photos
          .filter((p: any) => p && typeof p.imageBase64 === "string" && p.imageBase64)
          .slice(0, 5)
          .map((p: any, i: number) => ({
            imageBase64: String(p.imageBase64),
            mediaType: p.mediaType != null ? String(p.mediaType) : "image/jpeg",
            fileName: p.fileName != null ? String(p.fileName).slice(-80) : `scan-${i + 1}.jpg`,
          }))
      : [];
    const barcode = a.barcode != null ? String(a.barcode).replace(/\D/g, "").slice(0, 14) : "";
    if (!photos.length && !barcode) {
      return { result: { error: "Send photos as an array of {imageBase64, mediaType, fileName}, or a barcode." } };
    }
    try {
      const out = await deps.resellerScan({
        photos,
        barcode: barcode || undefined,
        titleHint: a.titleHint != null ? String(a.titleHint).slice(0, 200) : undefined,
      });
      if (out && out.limited) return { result: { available: false, error: out.error || "Customer usage limit reached. Please try again later." } };
      return { result: { ok: out?.ok !== false, scan: out, note: "Preview scan only — no photo was stored, no public URL was created, and no listing or inventory row was written." } };
    } catch (e: any) {
      const status = Number.isInteger(e?.status) ? Number(e.status) : 500;
      return { result: { ok: false, error: status < 500 ? e.message : "The scan failed. Please try again." } };
    }
  }
  if (name === "omni_ingest_url") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const url = String(a.url || "").trim();
    if (!url || url.length > 2048) {
      return { result: { error: "Give me the product page URL (up to 2048 characters)." } };
    }
    if (!deps.omniIngestUrl) {
      return { result: { error: "URL ingest is not available right now." } };
    }
    try {
      const out = await deps.omniIngestUrl({ url });
      if (out?.limited) return { result: { available: false, error: out.error || "Customer usage limit reached. Please try again later." } };
      if (!out?.ok) return { result: { ok: false, error: out?.error || "Could not read that product page." } };
      return { result: { ok: true, product: out.product, reviews: out.reviews || {}, note: "Pulled from the live product page — nothing guessed, nothing downloaded, nothing saved, stored or posted." } };
    } catch {
      return { result: { ok: false, error: "Could not read that product page." } };
    }
  }
  if (name === "omni_save_product") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    const parsed = parseOmniSaveProductArgs(a);
    if (parsed.error) return { result: { error: parsed.error } };
    const product = parsed.product;
    if (isBlockedItem(product)) return { result: { error: "This item can't be listed or saved from Boss Listers." } };
    const price = typeof product.price === "number" ? product.price : 0;
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Nothing is in inventory until he confirms; if a row with this SKU already exists, its current values come back with the confirmation so they can be put back." },
      action: {
        type: "omni_save_product",
        product,
        summary: `Save "${product.title}" to your BossListers inventory as an unpublished draft (sku ${product.sku || "auto-generated"}, $${price.toFixed(2)}). Replaces any existing row with this SKU — previous values are kept.`,
      },
    };
  }
  if (name === "post_everything_preview") {
    const parsed = parsePostEverythingArgs(a);
    if (parsed.error) return { result: { error: parsed.error } };
    const productInfo = parsed.productInfo!;
    const marketplaces = parsed.marketplaces!;
    if (isBlockedItem({ ...productInfo, sku: productInfo.id })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    if (!deps.postEverythingPreview) {
      return { result: { error: "The posting preview is not available right now." } };
    }
    try {
      const out = await deps.postEverythingPreview({ productInfo, marketplaces });
      if (out?.limited) return { result: { available: false, error: out.error || "Customer usage limit reached. Please try again later." } };
      return { result: { ok: true, dryRun: true, sku: out?.sku, results: out?.results, note: "Dry run — every marketplace reports “skipped”; nothing was posted, hosted, written or charged. Ask me to propose the live post when you are ready." } };
    } catch {
      return { result: { ok: false, error: "The dry run failed. Please try again." } };
    }
  }
  if (name === "propose_post_everything") {
    const parsed = parsePostEverythingArgs(a);
    if (parsed.error) return { result: { error: parsed.error } };
    const productInfo = parsed.productInfo!;
    const marketplaces = parsed.marketplaces!;
    if (isBlockedItem({ ...productInfo, sku: productInfo.id })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Real listings are attempted only after he confirms — and only where a platform accepts them." },
      action: {
        type: "post_everything_live",
        product: productInfo,
        marketplaces,
        photoDataUrl: parsed.photoDataUrl,
        summary: `Post "${productInfo.title}" live to ${marketplaces.join(", ")}. Real listings will be created where each platform accepts them; blocked items are refused; posting can't be undone from here (the post checker verifies what went up).`,
      },
    };
  }
  if (name === "propose_storefront_action") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const action = String(a.action || "").trim().toLowerCase();
    if (action !== "publish" && action !== "end") {
      return { result: { error: 'Pick action "publish" (put the offer live) or "end" (withdraw it).' } };
    }
    const offerId = String(a.offerId || "").trim();
    if (!OFFER_ID_RE.test(offerId)) {
      return { result: { error: "offerId must be the numeric eBay offer id (6 to 20 digits)." } };
    }
    return {
      result: { ok: true, note: "Confirm card shown to Josh. The eBay offer changes only after he confirms. Owner only — this uses the shared platform eBay account." },
      action: {
        type: "storefront_offer_action",
        action: action as "publish" | "end",
        offerId,
        summary: action === "publish" ? `PUBLISH eBay offer ${offerId} live` : `END (withdraw) eBay offer ${offerId} — it stops selling on eBay`,
      },
    };
  }
  if (name === "manual_listing_package") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    let product: any = a.product && typeof a.product === "object" ? a.product : null;
    const sku = String(a.sku || "").trim();
    if (!product && sku) {
      if (!deps.listProducts) return { result: { error: "Saved listings are not available right now." } };
      product = (await deps.listProducts()).find((x) => x.sku === sku) || null;
      if (!product) return { result: { error: `No saved item with sku "${sku}". Search first.` } };
    }
    if (!product) {
      return { result: { error: 'Give me a saved sku ({"sku":"BL-123"}) or an inline product object ({"product":{"title":"...","price":32}}).' } };
    }
    let platforms: string[] | undefined;
    if (a.platforms != null) {
      if (!Array.isArray(a.platforms) || !a.platforms.length) {
        return { result: { error: 'platforms must be a non-empty list, for example ["facebook","mercari"].' } };
      }
      const normalized: string[] = (a.platforms as any[]).map((m: any) => String(m || "").trim().toLowerCase());
      const bad = normalized.filter((m) => !MANUAL_PLATFORMS[m]);
      if (bad.length) {
        return { result: { error: `Not a manual channel: ${bad.slice(0, 4).join(", ")}. Supported: ${MANUAL_PLATFORM_IDS.join(", ")}.` } };
      }
      platforms = [...new Set(normalized)];
    }
    if (!deps.manualListingPackage) {
      return { result: { error: "Manual listing packages are not available right now." } };
    }
    try {
      const out = await deps.manualListingPackage({ product, platforms });
      if (out?.error) return { result: { ok: false, error: out.error } };
      return { result: { ok: true, packages: out.packages, note: "Copy-paste packages only — nothing was posted, saved or uploaded anywhere. Paste them into each manual marketplace yourself, or mark the listing once you posted it." } };
    } catch {
      return { result: { ok: false, error: "Building the packages failed. Please try again." } };
    }
  }
  if (name === "propose_manual_status") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const sku = String(a.sku || "").trim();
    if (!INVENTORY_SKU_RE.test(sku)) {
      return { result: { error: "SKU may use letters, numbers, dots, dashes and underscores only (up to 60)." } };
    }
    const marketplace = String(a.marketplace || "").trim().toLowerCase();
    if (!MANUAL_PLATFORMS[marketplace]) {
      return { result: { error: `Not a manual channel: ${marketplace || "?"}. Supported: ${MANUAL_PLATFORM_IDS.join(", ")}.` } };
    }
    const status = String(a.status || "").trim().toLowerCase();
    if (!(MANUAL_STATUSES as readonly string[]).includes(status)) {
      return { result: { error: `status must be one of: ${MANUAL_STATUSES.join(", ")}.` } };
    }
    const listingUrl = a.listingUrl != null ? String(a.listingUrl).trim().slice(0, 500) : undefined;
    if (listingUrl && !/^https?:\/\//i.test(listingUrl)) {
      return { result: { error: "listingUrl must be an https link." } };
    }
    const listingId = a.listingId != null ? String(a.listingId).trim().slice(0, 120) : undefined;
    const notes = a.notes != null ? String(a.notes).slice(0, 1000) : undefined;
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Only the tracking row on marketplace_listings changes — nothing is posted anywhere." },
      action: {
        type: "manual_status_mark",
        sku,
        marketplace,
        status,
        listingUrl,
        listingId,
        notes,
        summary: `Mark ${sku} as "${status}" on ${MANUAL_PLATFORMS[marketplace].label}. Only the manual-listing tracking row changes; nothing is posted anywhere. The previous status comes back with the confirmation.`,
      },
    };
  }
  if (name === "propose_intake_run") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Drafts move forward only — nothing is posted or published. Free models first; paid only when the Lounge allows." },
      action: {
        type: "intake_run",
        summary: "Advance queued Lounge items through the intake pipeline (free models; paid only when the Lounge allows paid models). Drafts move forward only — nothing goes live.",
      },
    };
  }
  if (name === "propose_inventory_save") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    const parsed = parseInventorySaveArgs(a);
    if (parsed.error) return { result: { error: parsed.error } };
    const product = parsed.product;
    if (isBlockedItem({ ...product, sku: product.sku })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Nothing is in inventory until he confirms; an existing row with this SKU is replaced and its previous values come back with the confirmation." },
      action: {
        type: "inventory_save",
        product,
        summary: `Save "${product.title}" (sku ${product.sku}, $${product.price.toFixed(2)}) to your BossListers inventory as an UNPUBLISHED draft. Nothing goes live. Blocked items are refused.`,
      },
    };
  }
  if (name === "listings_list") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const id = a.id != null ? String(a.id).trim() : undefined;
    if (id && !LISTING_ID_RE.test(id)) {
      return { result: { error: "id must be 1-120 letters, digits, dots, dashes or underscores." } };
    }
    if (!deps.listingsList) {
      return { result: { error: "Saved listings are not available right now." } };
    }
    try {
      const out = await deps.listingsList({ id, sessionId: a.sessionId != null ? String(a.sessionId).slice(0, 120) : undefined });
      if (out?.limited) return { result: { available: false, error: out.error || "Customer usage limit reached. Please try again later." } };
      if (out?.error) return { result: { ok: false, error: out.error } };
      return { result: { ok: true, ...out, note: "Read-only — nothing was changed." } };
    } catch {
      return { result: { ok: false, error: "Reading your saved listings failed. Please try again." } };
    }
  }
  if (name === "propose_listing_save") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    const parsed = parseListingSaveArgs(a);
    if (parsed.error) return { result: { error: parsed.error } };
    const item = parsed.item;
    if (isBlockedItem({ ...item.input, sku: item.input?.sku })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    const verb = item.id ? `Overwrite the saved listing ${item.id}` : "Save a new generated listing";
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Nothing is saved until he confirms; if this overwrites an existing listing, its current contents come back with the confirmation." },
      action: {
        type: "listing_save",
        item,
        summary: `${verb} (sessionId ${item.sessionId || "anon"}). Unpublished saved listing only — nothing goes live.`,
      },
    };
  }
  if (name === "propose_listing_delete") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const id = String(a.id || "").trim();
    if (!id) return { result: { error: "Give me the listing id — run listings_list first." } };
    if (!LISTING_ID_RE.test(id)) return { result: { error: "id must be 1-120 letters, digits, dots, dashes or underscores." } };
    return {
      result: { ok: true, note: "Confirm card shown to Josh. The listing is deleted only after he confirms; its full contents come back with the confirmation so it can be restored." },
      action: {
        type: "listing_delete",
        id,
        summary: `Delete the saved listing ${id}. A copy of its contents is kept in the confirmation reply so it can be re-saved.`,
      },
    };
  }
  if (name === "card_reel_url") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const cardId = String(a.cardId || "").trim();
    if (!CARD_ID_RE.test(cardId)) {
      return { result: { error: "Give me the card id, for example card-xxxxxxxxxxxxxxxx." } };
    }
    if (!deps.cardReelUrl) {
      return { result: { error: "Card reel download links are not available right now." } };
    }
    try {
      const out = await deps.cardReelUrl({ cardId });
      if (!out?.ok) return { result: { ok: false, error: out?.error || "No reel has been made for this card yet." } };
      return { result: { ok: true, reelPath: out.reelPath, downloadUrl: out.downloadUrl, note: "The signed link works for one hour. Read-only — nothing was changed." } };
    } catch {
      return { result: { ok: false, error: "Fetching the reel link failed. Please try again." } };
    }
  }
  if (name === "propose_card_reel") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const cardId = String(a.cardId || "").trim();
    if (!CARD_ID_RE.test(cardId)) {
      return { result: { error: "Give me the card id, for example card-xxxxxxxxxxxxxxxx." } };
    }
    return {
      result: { ok: true, note: "Confirm card shown to Josh. The reel renders only after he confirms (3 renders per hour); the previous reel stays in the vault untouched." },
      action: {
        type: "card_reel_render",
        cardId,
        summary: `Render a new 12-second Card Showcase reel for ${cardId} into your private vault. Spends this hour’s render budget (3/hour max).`,
      },
    };
  }
  if (name === "channel_videos_list") {
    if (!deps.channelVideosList) {
      return { result: { error: "Channel list is not available right now." } };
    }
    try {
      const out = await deps.channelVideosList();
      if (out?.error) return { result: { ok: false, error: out.error } };
      return { result: { ok: true, channels: out.channels, categoryMapping: out.categoryMapping, note: "Read-only — nothing was changed." } };
    } catch {
      return { result: { ok: false, error: "Reading the channels failed. Please try again." } };
    }
  }
  if (name === "propose_channel_video_save") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const parsed = parseChannelChannelArg(a);
    if (parsed.error) return { result: { error: parsed.error } };
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Platform-wide channel config changes only after he confirms; previous values come back with the reply." },
      action: {
        type: "channel_video_save",
        channel: parsed.channel,
        summary: `Save the platform-wide channel "${parsed.channel.name}" (id ${parsed.channel.id}). Owner only. Previous config is kept.`,
      },
    };
  }
  if (name === "propose_channel_category_mapping") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const raw = a.categoryMapping && typeof a.categoryMapping === "object" && !Array.isArray(a.categoryMapping) ? a.categoryMapping : null;
    if (!raw) return { result: { error: "Give me the categoryMapping object, for example {\"categoryMapping\":{\"pokemon\":\"group-a\"}}." } };
    const entries = Object.entries(raw);
    if (!entries.length) return { result: { error: "The mapping is empty." } };
    if (entries.length > 200) return { result: { error: "At most 200 mapping entries." } };
    const mapping: Record<string, string> = {};
    for (const [k, v] of entries) {
      if (typeof k !== "string" || !k.trim() || k.length > 80) return { result: { error: "Every key must be a non-empty string of up to 80 characters." } };
      if (typeof v !== "string" && typeof v !== "number") return { result: { error: `Mapping for "${k}" must be a string (the channel group).` } };
      mapping[k.trim()] = String(v).slice(0, 500);
    }
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Platform-wide mapping changes only after he confirms; the previous mapping comes back with the reply." },
      action: {
        type: "channel_category_mapping",
        categoryMapping: mapping,
        summary: `Save the platform-wide category → channel mapping (${Object.keys(mapping).length} entries). Owner only. The previous mapping is kept.`,
      },
    };
  }
  if (name === "propose_channel_connection_update") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const channelId = String(a.channelId || "").trim();
    if (!CHANNEL_ID_RE.test(channelId)) return { result: { error: "channelId must be 1-80 letters, digits, dots, dashes or underscores." } };
    const youtubeChannelId = a.youtubeChannelId != null ? String(a.youtubeChannelId).slice(0, 120) : undefined;
    const status = a.status != null ? String(a.status).slice(0, 40) : undefined;
    if (youtubeChannelId == null && status == null) {
      return { result: { error: "Give me youtubeChannelId and/or status." } };
    }
    if (youtubeChannelId != null && !YT_ID_RE.test(youtubeChannelId)) {
      return { result: { error: "youtubeChannelId contains unsupported characters." } };
    }
    return {
      result: { ok: true, note: "Confirm card shown to Josh. The channel’s YouTube link changes only after he confirms; previous values come back with the reply." },
      action: {
        type: "channel_connection_update",
        channelId,
        youtubeChannelId: youtubeChannelId ?? null,
        status: status ?? null,
        summary: `Update channel ${channelId}’s YouTube connection${youtubeChannelId != null ? ` (id → ${youtubeChannelId})` : ""}${status != null ? ` (status → ${status})` : ""}. Owner only. Previous values are kept.`,
      },
    };
  }
  if (name === "propose_channel_video_delete") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const channelId = String(a.channelId || "").trim();
    if (!CHANNEL_ID_RE.test(channelId)) return { result: { error: "channelId must be 1-80 letters, digits, dots, dashes or underscores." } };
    return {
      result: { ok: true, note: "Confirm card shown to Josh. The channel is deleted only after he confirms; its full config comes back with the reply so it can be restored." },
      action: {
        type: "channel_video_delete",
        channelId,
        summary: `DELETE the platform-wide channel ${channelId}. Owner only. Its full config is kept and returned in the confirmation.`,
      },
    };
  }
  if (name === "commercial_job_status") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const jobId = String(a.jobId || "").trim();
    if (!JOB_ID_RE.test(jobId)) return { result: { error: "Give me the commercial job id (commercial_...)." } };
    if (!deps.commercialJobStatus) {
      return { result: { error: "Commercial job status is not available right now." } };
    }
    try {
      const out = await deps.commercialJobStatus({ jobId });
      if (!out?.ok) return { result: { ok: false, error: out?.error || "Job not found." } };
      return { result: { ok: true, job: out.job, note: "Read-only — nothing was changed." } };
    } catch {
      return { result: { ok: false, error: "Reading the job failed. Please try again." } };
    }
  }
  if (name === "propose_commercial_job") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: `${secretRefusal} Photos never go through chat.` } };
    }
    const listingId = String(a.listingId || "").trim();
    if (!JOB_ID_RE.test(listingId)) return { result: { error: "listingId is required (the id of one of your listings)." } };
    const images = Array.isArray(a.images) ? a.images.map((u: any) => String(u || "").trim()).filter((u: string) => /^https:\/\//i.test(u)).slice(0, 20) : [];
    if (!images.length) return { result: { error: "Give me at least one https image URL for the commercial." } };
    const productName = a.productName != null ? String(a.productName).slice(0, 300) : undefined;
    const description = a.description != null ? String(a.description).slice(0, 5000) : undefined;
    if (isBlockedItem({ title: productName, description })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    const priceRaw = a.price != null ? Number(a.price) : null;
    if (a.price != null && (!Number.isFinite(priceRaw) || (priceRaw as number) < 0)) {
      return { result: { error: "price must be a number of 0 or more." } };
    }
    const sessionId = a.sessionId != null ? String(a.sessionId).slice(0, 120) : undefined;
    return {
      result: { ok: true, note: "Confirm card shown to Josh. The commercial job is queued only after he confirms; nothing is created or spent before that." },
      action: {
        type: "commercial_job_create",
        listingId,
        images,
        productName,
        description,
        price: priceRaw,
        sessionId,
        summary: `Queue a commercial generation job for listing ${listingId} (${images.length} image(s)). Spends the video pipeline when configured.`,
      },
    };
  }
  if (name === "lot_create") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    const lotsLib = require("../lots");
    const title = String(a.title || "").trim();
    const price = Number(a.price);
    const memberSkus = lotsLib.cleanSkuList(a.memberSkus);
    const groupPhotoUrl = a.groupPhotoUrl != null ? String(a.groupPhotoUrl).trim() : "";
    const check = lotsLib.validateLot({ title, price, memberSkus, groupPhotoUrl });
    if (!check.ok) {
      return { result: { error: `${check.errors.join("; ")}. A lot is only made when you ask for one — give me a title, a price above 0, at least 2 real inventory SKUs, and the group photo.` } };
    }
    if (!/^https:\/\//i.test(groupPhotoUrl)) {
      return { result: { error: "A lot needs the group photo — the shot with everything together. Upload it or pick one first, then ask me again." } };
    }
    if (isBlockedItem({ title })) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    let products: Product[] = [];
    try {
      products = (await deps.listProducts()) as Product[];
    } catch {
      return { result: { error: "Inventory is unavailable right now. Try again in a moment." } };
    }
    const bySku = new Map((products || []).map((p) => [String((p as any)?.sku || ""), p]));
    const missing = check.value.memberSkus.filter((sku: string) => !bySku.has(sku));
    if (missing.length) {
      return { result: { error: `I can't find ${missing.join(", ")} in your inventory — real items only, no guessing SKUs.` } };
    }
    const members = check.value.memberSkus.map((sku: string) => {
      const p: any = bySku.get(sku);
      const photos = lotsLib.memberPhotoUrls(p);
      return { sku, title: String(p?.title || "").trim(), quantity: Number(p?.quantity) || 0, price: num(p?.price), photos: photos.length };
    });
    const outOfStock = members.find((m: any) => m.quantity < 1);
    if (outOfStock) {
      return { result: { error: `${outOfStock.sku} has 0 in stock — a lot needs every member available. Fix the stock first, then ask me again.` } };
    }
    const blockedMember = members.find((m: any) => isBlockedItem(m));
    if (blockedMember) {
      return { result: { error: `"${blockedMember.title || blockedMember.sku}" can't be listed or posted from Boss Listers.` } };
    }
    const lotQuantity = Math.min(...members.map((m: any) => m.quantity));
    const summary =
      `Lot "${check.value.title}" at $${check.value.price.toFixed(2)} for everything — one price, quantity ${lotQuantity} complete lot${lotQuantity === 1 ? "" : "s"} (limited by the scarcest member). ` +
      `Members: ${members.map((m: any) => `${m.sku} "${m.title}" (${m.quantity} in stock, ${m.photos} photo${m.photos === 1 ? "" : "s"})`).join("; ")}. ` +
      `Photo order: 1) the group photo first, then each member's photos in member order. ` +
      `Private lot draft only — nothing is listed, synced or posted until you confirm an eBay preview and approve it.`;
    return {
      result: { ok: true, note: "Confirm card shown to Josh. The lot is saved only after he confirms; nothing is listed, synced or posted before that." },
      action: {
        type: "lot_create",
        title: check.value.title,
        price: check.value.price,
        memberSkus: check.value.memberSkus,
        groupPhotoUrl,
        summary,
      },
    };
  }
  if (name === "lot_edit") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    if (!deps.getLot) {
      return { result: { error: "Lots are not available right now." } };
    }
    const lotsLib = require("../lots");
    const lotId = String(a.lotId || "").trim();
    if (!/^lot-[a-z0-9-]+$/i.test(lotId)) {
      return { result: { error: "Give me the lot id (lot-...)." } };
    }
    const LOT_OPS = ["add_member", "remove_member", "set_price", "set_group_photo", "set_title", "undo"] as const;
    const operationRaw = String(a.operation || "").trim();
    if (!(LOT_OPS as readonly string[]).includes(operationRaw)) {
      return { result: { error: `operation must be one of: ${LOT_OPS.join(", ")}.` } };
    }
    const operation = operationRaw as (typeof LOT_OPS)[number];
    let lot: any = null;
    try {
      lot = await deps.getLot({ lotId });
    } catch {
      lot = null;
    }
    if (!lot) {
      return { result: { error: "I can't find that lot." } };
    }
    const memberSku = a.memberSku != null ? String(a.memberSku).trim() : "";
    if (operation === "add_member" || operation === "remove_member") {
      if (!lotsLib.SKU_RE.test(memberSku)) {
        return { result: { error: "Give me the member's SKU." } };
      }
    }
    if (operation === "add_member") {
      if ((lot.memberSkus || []).includes(memberSku)) {
        return { result: { error: `${memberSku} is already in this lot.` } };
      }
      let products: Product[] = [];
      try {
        products = (await deps.listProducts()) as Product[];
      } catch {
        return { result: { error: "Inventory is unavailable right now. Try again in a moment." } };
      }
      const p: any = (products || []).find((row: any) => String(row?.sku || "") === memberSku);
      if (!p) {
        return { result: { error: `I can't find ${memberSku} in your inventory — real items only, no guessing SKUs.` } };
      }
      if (Number(p?.quantity) < 1) {
        return { result: { error: `${memberSku} has 0 in stock — a lot needs every member available.` } };
      }
      const memberTitle = String(p?.title || "").trim();
      if (isBlockedItem({ title: memberTitle, sku: memberSku })) {
        return { result: { error: `"${memberTitle || memberSku}" can't be listed or posted from Boss Listers.` } };
      }
      const photos = lotsLib.memberPhotoUrls(p);
      const summary = `Add ${memberSku} "${memberTitle}" (${p.quantity} in stock, ${photos.length} photo${photos.length === 1 ? "" : "s"}) to lot "${lot.title}". Members become ${[...(lot.memberSkus || []), memberSku].join(", ")}. Photo order: group photo first (unchanged), then every member's photos in member order. The lot keeps its price; quantity follows the scarcest member. Private draft only — nothing is listed or posted.`;
      return {
        result: { ok: true, note: "Confirm card shown to Josh. The lot changes only after he confirms; the previous state comes back with the reply for one-card undo." },
        action: { type: "lot_edit", lotId, operation, memberSku, summary },
      };
    }
    if (operation === "remove_member") {
      if (!(lot.memberSkus || []).includes(memberSku)) {
        return { result: { error: `${memberSku} is not in this lot.` } };
      }
      if ((lot.memberSkus || []).length <= 2) {
        return { result: { error: "A lot needs at least 2 members — remove one more only by making a new lot." } };
      }
      const summary = `Remove ${memberSku} from lot "${lot.title}". Members become ${(lot.memberSkus || []).filter((s: string) => s !== memberSku).join(", ")}. Photo order: group photo first (unchanged), then the remaining members' photos in member order. Private draft only — nothing is listed or posted.`;
      return {
        result: { ok: true, note: "Confirm card shown to Josh. The lot changes only after he confirms; the previous state comes back with the reply for one-card undo." },
        action: { type: "lot_edit", lotId, operation, memberSku, summary },
      };
    }
    if (operation === "set_price") {
      const price = Number(a.price);
      if (!Number.isFinite(price) || price <= 0) {
        return { result: { error: "Give me a price greater than 0." } };
      }
      const rounded = Math.round(price * 100) / 100;
      const summary = `Change lot "${lot.title}" price from $${Number(lot.price).toFixed(2)} to $${rounded.toFixed(2)} (one price for everything; quantity follows the scarcest member). Private draft only — nothing is listed or posted.`;
      return {
        result: { ok: true, note: "Confirm card shown to Josh. The lot changes only after he confirms; the previous price comes back with the reply for one-card undo." },
        action: { type: "lot_edit", lotId, operation, price: rounded, summary },
      };
    }
    if (operation === "set_group_photo") {
      const groupPhotoUrl = a.groupPhotoUrl != null ? String(a.groupPhotoUrl).trim() : "";
      if (!/^https:\/\//i.test(groupPhotoUrl)) {
        return { result: { error: "The group photo must be an https URL — the shot with everything together." } };
      }
      const summary = `Change lot "${lot.title}" group photo from ${lot.groupPhotoUrl ? "its current photo" : "none"} to the new https photo. The listing photo order stays: group photo first, then every member's photos in member order. Private draft only — nothing is listed or posted.`;
      return {
        result: { ok: true, note: "Confirm card shown to Josh. The lot changes only after he confirms; the previous photo comes back with the reply for one-card undo." },
        action: { type: "lot_edit", lotId, operation, groupPhotoUrl, summary },
      };
    }
    if (operation === "set_title") {
      const title = String(a.title || "").trim();
      if (title.length > lotsLib.MAX_TITLE) {
        return { result: { error: `The title is ${title.length} chars; eBay's limit is ${lotsLib.MAX_TITLE}.` } };
      }
      if (!title) {
        return { result: { error: "The title can't be empty." } };
      }
      if (isBlockedItem({ title })) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
      const summary = `Rename lot "${lot.title}" to "${title}". Everything else (members, price, photos) stays the same. Private draft only — nothing is listed or posted.`;
      return {
        result: { ok: true, note: "Confirm card shown to Josh. The lot changes only after he confirms; the previous title comes back with the reply for one-card undo." },
        action: { type: "lot_edit", lotId, operation, title, summary },
      };
    }
    // operation === "undo"
    const summary = `Undo the last change to lot "${lot.title}" (restores the previous title, price, members and group photo). Private draft only — nothing is listed or posted.`;
    return {
      result: { ok: true, note: "Confirm card shown to Josh. Only after he confirms is the previous lot state restored." },
      action: { type: "lot_edit", lotId, operation, summary },
    };
  }
  if (name === "lot_preview") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    if (!deps.getLot) {
      return { result: { error: "Lots are not available right now." } };
    }
    const lotsLib = require("../lots");
    const { dryRunLot } = require("../lotsPreview");
    const lotId = String(a.lotId || "").trim();
    if (!/^lot-[a-z0-9-]+$/i.test(lotId)) {
      return { result: { error: "Give me the lot id (lot-...)." } };
    }
    let lot: any = null;
    try {
      lot = await deps.getLot({ lotId });
    } catch {
      lot = null;
    }
    if (!lot) {
      return { result: { error: "I can't find that lot." } };
    }
    let products: Product[] = [];
    try {
      products = (await deps.listProducts()) as Product[];
    } catch {
      return { result: { error: "Inventory is unavailable right now. Try again in a moment." } };
    }
    const membersBySku = new Map((products || []).map((p: any) => [String(p?.sku || ""), p]));
    for (const sku of lot.memberSkus || []) {
      const row: any = membersBySku.get(sku);
      if (!row) {
        return { result: { error: `${sku} is not in your inventory anymore. Fix the lot before previewing.` } };
      }
      if (isBlockedItem(row)) {
        return { result: { error: "This item can't be listed or posted from Boss Listers." } };
      }
    }
    const description = a.description != null ? String(a.description).slice(0, 2000) : undefined;
    if (description && isBlockedItem({ title: description })) {
      return { result: { error: "That description can't be listed or posted from Boss Listers." } };
    }
    const condition = a.condition != null ? String(a.condition).slice(0, 60) : undefined;
    const categoryId = a.categoryId != null ? String(a.categoryId).slice(0, 20) : undefined;
    const out = dryRunLot({ lot, membersBySku, description, condition, categoryId });
    if (!out.ok) {
      return { result: { ok: false, errors: out.errors, error: `The lot dry run refused it: ${out.errors.join("; ")}.` } };
    }
    return {
      result: {
        ok: true,
        lot: out.lot,
        members: out.members,
        photoOrder: out.photoOrder,
        wouldEnd: out.wouldEnd,
        readyForLive: out.readyForLive,
        missing: out.missing,
        description: out.descriptionUsed,
        condition: out.conditionUsed,
        categoryId: out.categoryUsed,
        note: "Dry run only — nothing was posted, and the eBay payload never left the server. Live listing stays behind PUBLISH_LIVE and your Approve.",
      },
    };
  }
  if (name === "lot_video_draft") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) {
      return { result: { error: secretRefusal } };
    }
    if (!deps.getLot) {
      return { result: { error: "Lots are not available right now." } };
    }
    if (!deps.createVideoDraft) {
      return { result: { error: "Video draft creation is not available right now." } };
    }
    const lotsLib = require("../lots");
    const lotId = String(a.lotId || "").trim();
    if (!/^lot-[a-z0-9-]+$/i.test(lotId)) {
      return { result: { error: "Give me the lot id (lot-...)." } };
    }
    let lot: any = null;
    try {
      lot = await deps.getLot({ lotId });
    } catch {
      lot = null;
    }
    if (!lot) {
      return { result: { error: "I can't find that lot." } };
    }
    // Step 3 gate: no group photo, no draft — the commercial opens on the shot with everything together.
    const groupPhotoUrl = String(lot.groupPhotoUrl || "").trim();
    if (!/^https:\/\//i.test(groupPhotoUrl)) {
      return { result: { error: "No video draft — this lot has no group photo yet. The lot commercial opens on the shot with everything together (2 seconds). Upload it or set it with lot_edit (set_group_photo), then ask me again. Nothing was created." } };
    }
    let products: Product[] = [];
    try {
      products = (await deps.listProducts()) as Product[];
    } catch {
      return { result: { error: "Inventory is unavailable right now. Try again in a moment." } };
    }
    const bySku = new Map((products || []).map((p: any) => [String(p?.sku || ""), p]));
    const memberRows: any[] = [];
    for (const sku of lot.memberSkus || []) {
      const row: any = bySku.get(sku);
      if (!row) {
        return { result: { error: `No video draft — ${sku} is not in your inventory anymore. Fix the lot, then ask me again.` } };
      }
      memberRows.push({ sku, row, photos: lotsLib.memberPhotoUrls(row) });
    }
    if (isBlockedItem({ title: lot.title }) || memberRows.some((m) => isBlockedItem({ title: m.row?.title, sku: m.sku }))) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    // Step 3 gate: fewer than 2 member photos, no draft. Every member gets its own 2s moment.
    const memberPhotosTotal = memberRows.reduce((sum, m) => sum + m.photos.length, 0);
    if (memberPhotosTotal < 2) {
      const noPhotos = memberRows.filter((m) => !m.photos.length).map((m) => m.sku);
      return { result: { error: `No video draft — I need at least 2 photos of the items in this lot; right now there ${memberPhotosTotal === 1 ? "is 1" : "are none"}.${noPhotos.length ? ` No photos yet for: ${noPhotos.join(", ")}.` : ""} Add the photos, then ask me again. Nothing was created.` } };
    }
    const withoutPhoto = memberRows.filter((m) => !m.photos.length).map((m) => m.sku);
    if (withoutPhoto.length) {
      return { result: { error: `No video draft — each member plays for 2 seconds, so every member needs at least one photo. Missing: ${withoutPhoto.join(", ")}. Add the photos, then ask me again. Nothing was created.` } };
    }
    // Everything checks out — build the draft items from the real rows.
    const items = memberRows.map(({ sku, row, photos }) => ({
      id: sku,
      sku,
      title: String(row?.title || sku).trim(),
      condition: row?.condition || null,
      lane: row?.category || null,
      category: row?.category || null,
      imageUrl: photos[0],
      image_url: photos[0],
      image_urls: photos,
      storeUrl: row?.slug ? `https://jardinsoutpost.pages.dev/product/${encodeURIComponent(row.slug)}` : "",
      slug: row?.slug || null,
      description: row?.description || "",
      ebayListingId: row?.ebay_listing_id || null,
      listedOnEbay: Boolean(row?.ebay_listing_id || row?.source === "ebay"),
    }));
    let scheduledFor: string | null = null;
    if (a.scheduledFor !== undefined && a.scheduledFor !== null && String(a.scheduledFor).trim() !== "") {
      const cleanDate = String(a.scheduledFor).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) || !Number.isFinite(Date.parse(`${cleanDate}T12:00:00Z`))) {
        return { result: { error: "scheduledFor must be a real date in YYYY-MM-DD format." } };
      }
      scheduledFor = cleanDate;
    }
    const youtubeChannelId = a.youtubeChannelId != null ? String(a.youtubeChannelId).trim().slice(0, 200) : null;
    try {
      const draft = await deps.createVideoDraft({
        items,
        channel: null,
        format: "short",
        scheduledFor,
        youtubeChannelId,
        lotCommercial: {
          title: lot.title,
          mainPhoto: groupPhotoUrl,
          price: Number(lot.price),
          items: memberRows.map(({ row, photos }) => ({ title: String(row?.title || "").trim() || photos[0], photo: photos[0] })),
        },
      });
      const lotCommercial = draft?.lotCommercial || {};
      return {
        result: {
          ok: true,
          lotId,
          draft: {
            id: draft?.id,
            title: draft?.title,
            status: draft?.status,
            format: draft?.format,
            channel: draft?.channel?.name || null,
            youtubeChannelId: draft?.youtubeChannelId || youtubeChannelId || null,
            totalSeconds: lotCommercial.totalSeconds ?? null,
            scheduledFor: draft?.scheduledFor || null,
          },
          note: `Created lot commercial draft "${draft?.title}" — group photo ${lotCommercial.mainSeconds ?? 2}s, then ${items.length} item${items.length === 1 ? "" : "s"} at 2s each, 2s closing card (${lotCommercial.totalSeconds ?? "?"}s total). It is draft-only in Video Drafts with the channel dropdown — nothing was posted.`,
        },
        links: [{ label: "Open Video Drafts", path: "/video-drafts" }],
      };
    } catch (err: any) {
      return { result: { error: err?.message || "Failed to create the lot commercial draft." } };
    }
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
    const blockedSource = rejectedNonOwnerPrice(a.priceSource);
    if (blockedSource) return { result: { error: blockedSource } };
    const price = num(a.price);
    if (!Number.isFinite(price) || price <= 0)
      return { result: { error: "The price must be a number above 0." } };
    const p = (await deps.listProducts()).find((x) => x.sku === String(a.sku));
    if (!p) return { result: { error: "No item with that sku. Search first." } };
    if ((p.parent_sku || p.listing_config?.variationGroup) && p.ebay_listing_id) return { result: { error: "This option is live on eBay. Use propose_variation_ebay_edit with its parentSku or groupId and exact price, then Confirm." } };
    if (isBlockedItem(p)) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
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
    const action = String(a.action || "read").trim().toLowerCase();
    if (!["read", "approve", "decline"].includes(action)) {
      return { result: { error: 'Choose action: "read", "approve", or "decline".' } };
    }
    if (action === "approve") {
      if (!deps.approveWeeklyMission) {
        return {
          result: { error: "Approving the weekly mission is not wired right now. Open /mission to tap Approve." },
          links: [{ label: "Open Weekly Mission", path: "/mission" }],
        };
      }
      const approved = await deps.approveWeeklyMission();
      return {
        result: {
          ok: true,
          action: "approve",
          weekStart: approved?.mission?.weekStart || approved?.record?.weekStart || null,
          title: approved?.mission?.title || null,
          status: approved?.record?.status || "approved",
          boardSynced: Boolean(approved?.boardSynced),
          drafts: approved?.drafts || approved?.record?.drafts || null,
          message: approved?.message || "Weekly mission approved. Drafts only — nothing was listed or posted.",
        },
        links: [{ label: "Open Weekly Mission", path: "/mission" }],
      };
    }
    if (action === "decline") {
      if (!deps.declineWeeklyMission) {
        return {
          result: { error: "Declining the weekly mission is not wired right now. Open /mission to decline." },
          links: [{ label: "Open Weekly Mission", path: "/mission" }],
        };
      }
      const declined = await deps.declineWeeklyMission();
      return {
        result: {
          ok: true,
          action: "decline",
          weekStart: declined?.mission?.weekStart || declined?.record?.weekStart || null,
          title: declined?.mission?.title || null,
          status: declined?.record?.status || "declined",
          message: declined?.message || "Weekly mission declined. Nothing was drafted or posted.",
        },
        links: [{ label: "Open Weekly Mission", path: "/mission" }],
      };
    }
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
  if (name === "connected_accounts_status") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const requestedChannel = String(a.channel || a.platform || "").trim();
    if (requestedChannel) {
      const target = resolveAccountPlatform(requestedChannel);
      if (!target) {
        return {
          result: {
            error: `Unknown account "${requestedChannel}". Check /connected-accounts for supported sites.`,
          },
          links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
        };
      }
      if (target.unused) {
        return {
          result: {
            channel: target.id,
            label: target.label,
            status: "not_used",
            detail: `${target.label} is not used for this workspace.`,
          },
          links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
        };
      }
      if (target.kind === "marketplace" && deps.testChannelConnection) {
        try {
          const tested = stripSecrets(await deps.testChannelConnection(target.connector || target.id));
          const proof = deps.loadConnectionProof ? stripSecrets(await deps.loadConnectionProof().catch(() => ({}))) : {};
          const lastPost = proof?.lastPosts?.[target.id] || null;
          const expiry = proof?.tokenExpiry?.[target.id] || null;
          return {
            result: stripSecrets({
              channel: target.id,
              label: target.label,
              status: tested?.status === "connected" || tested?.status === "ok" ? "working" : "needs_one_tap",
              rawStatus: tested?.status || "unknown",
              detail: tested?.detail || "Checked live connection.",
              lastPost,
              expiresAt: expiry?.expiresAt || null,
              daysLeft: expiry?.daysLeft ?? null,
              reconnectUrl: target.reconnectUrl,
              humanStepNote: target.canConnect ? HUMAN_STEP_NOTE : undefined,
            }),
            links: [{ label: "Open Connected accounts", path: target.reconnectUrl }],
          };
        } catch (err: any) {
          return {
            result: {
              channel: target.id,
              label: target.label,
              status: "needs_one_tap",
              error: err?.message || `Could not test ${target.label} right now.`,
              reconnectUrl: target.reconnectUrl,
            },
            links: [{ label: "Open Connected accounts", path: target.reconnectUrl }],
          };
        }
      }
    }
    if (!deps.getConnectionHealth) {
      return {
        result: { error: "Connected account status checks are not wired right now." },
        links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
      };
    }
    const [health, proof, socialPlatforms, pinterestInfo, keyStatuses] = await Promise.all([
      deps.getConnectionHealth(),
      deps.loadConnectionProof ? deps.loadConnectionProof().catch(() => ({ lastPosts: {}, tokenExpiry: {} })) : Promise.resolve({ lastPosts: {}, tokenExpiry: {} }),
      deps.listSocialAccountStatuses ? deps.listSocialAccountStatuses().catch(() => []) : Promise.resolve([]),
      deps.getPinterestStatusSummary ? deps.getPinterestStatusSummary().catch(() => null) : Promise.resolve(null),
      deps.loadConnectionKeyStatuses ? deps.loadConnectionKeyStatuses().catch(() => []) : Promise.resolve([]),
    ]);
    const keyVault: Record<string, any> = {};
    for (const site of Array.isArray(keyStatuses) ? keyStatuses : []) {
      if (site?.id) keyVault[String(site.id)] = site;
    }
    const nowMs = deps.now ? deps.now() : Date.now();
    const { rows, counts } = buildConnectionsRows({
      health,
      proof,
      socialPlatforms,
      pinterestInfo,
      keyVault,
      now: nowMs,
    });
    const filtered = requestedChannel
      ? (() => {
          const target = resolveAccountPlatform(requestedChannel);
          return target ? rows.filter((r: any) => r.id === target.id) : rows;
        })()
      : rows;
    return {
      result: stripSecrets({
        accounts: filtered,
        counts,
        summary: `${counts.working} working, ${counts.needsOneTap} needs one tap, ${counts.expiringSoon} expiring soon, ${counts.notUsed} not used.`,
        note: "Live account status with last real post/listing proof. Amazon, Etsy, and TikTok Shop are marked not_used. Passwords and tokens are never shown.",
      }),
      links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
    };
  }
  if (name === "signin_checklist") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const action = String(a.action || "list").trim().toLowerCase();
    if (action === "check") {
      const siteId = String(a.siteId || a.site || "").trim().toLowerCase();
      if (!siteId) return { result: { error: "Give me the siteId to check (run signin_checklist first to see site IDs)." } };
      if (!deps.getSigninSite || !deps.checkSigninSite || !deps.saveSigninSiteStatus) {
        return { result: { error: "Sign-in status checks are not wired right now." } };
      }
      const site = await deps.getSigninSite(siteId);
      if (!site) return { result: { error: `No site found with id "${siteId}".` } };
      let status = "check_failed";
      let detail = "Check could not complete.";
      try {
        const checked = await deps.checkSigninSite(site);
        status = checked?.status || "check_failed";
        detail = checked?.detail || detail;
      } catch (err: any) {
        detail = `Check could not complete: ${err?.message || "request failed"}`;
      }
      const saved = await deps.saveSigninSiteStatus(siteId, status);
      return {
        result: stripSecrets({
          siteId,
          name: site.name,
          status: saved?.status || status,
          lastChecked: saved?.lastChecked || null,
          detail,
          signInUrl: site.loginUrl && site.loginUrl !== "check" ? site.loginUrl : "/signin",
          humanStepNote: status === "signed_in" ? undefined : HUMAN_STEP_NOTE,
        }),
        links: [
          { label: "Open Sign-in checklist", path: "/signin" },
          { label: "Open Connected accounts", path: "/connected-accounts" },
        ],
      };
    }
    if (action === "check_all") {
      if (!deps.listSigninSites || !deps.checkSigninSite || !deps.saveSigninSiteStatus) {
        return { result: { error: "Sign-in status checks are not wired right now." } };
      }
      const sites = await deps.listSigninSites();
      const paceMs = typeof deps.signinCheckPaceMs === "number" ? deps.signinCheckPaceMs : 0;
      const results: any[] = [];
      let signedIn = 0;
      let signedOut = 0;
      let failed = 0;
      for (let i = 0; i < sites.length; i += 1) {
        const site = sites[i];
        let status = "check_failed";
        let detail = "Check could not complete.";
        try {
          const checked = await deps.checkSigninSite(site);
          status = checked?.status || "check_failed";
          detail = checked?.detail || detail;
        } catch (err: any) {
          detail = `Check could not complete: ${err?.message || "request failed"}`;
        }
        const saved = await deps.saveSigninSiteStatus(site.id, status);
        results.push({
          siteId: site.id,
          name: site.name,
          status: saved?.status || status,
          lastChecked: saved?.lastChecked || null,
          detail,
          signInUrl: site.loginUrl && site.loginUrl !== "check" ? site.loginUrl : "/signin",
        });
        if (status === "signed_in") signedIn += 1;
        else if (status === "signed_out") signedOut += 1;
        else failed += 1;
        if (paceMs > 0 && i < sites.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, paceMs));
        }
      }
      return {
        result: stripSecrets({
          checked: results.length,
          signedIn,
          signedOut,
          failed,
          results,
          humanStepNote: signedOut > 0 ? HUMAN_STEP_NOTE : undefined,
        }),
        links: [
          { label: "Open Sign-in checklist", path: "/signin" },
          { label: "Open Connected accounts", path: "/connected-accounts" },
        ],
      };
    }
    // Default: "list" — combine Connections screen (/connected-accounts) checklist + Sign-in Hub sites
    const groupFilter = String(a.group || "").trim().toLowerCase();
    const [health, proof, socialPlatforms, pinterestInfo, hubSites, keyStatuses] = await Promise.all([
      deps.getConnectionHealth ? deps.getConnectionHealth().catch(() => ({})) : Promise.resolve({}),
      deps.loadConnectionProof ? deps.loadConnectionProof().catch(() => ({ lastPosts: {}, tokenExpiry: {} })) : Promise.resolve({ lastPosts: {}, tokenExpiry: {} }),
      deps.listSocialAccountStatuses ? deps.listSocialAccountStatuses().catch(() => []) : Promise.resolve([]),
      deps.getPinterestStatusSummary ? deps.getPinterestStatusSummary().catch(() => null) : Promise.resolve(null),
      deps.listSigninSites ? deps.listSigninSites().catch(() => []) : Promise.resolve([]),
      deps.loadConnectionKeyStatuses ? deps.loadConnectionKeyStatuses().catch(() => []) : Promise.resolve([]),
    ]);
    const keyVault: Record<string, any> = {};
    for (const site of Array.isArray(keyStatuses) ? keyStatuses : []) {
      if (site?.id) keyVault[String(site.id)] = site;
    }
    const nowMs = deps.now ? deps.now() : Date.now();
    const connections = buildConnectionsRows({
      health,
      proof,
      socialPlatforms,
      pinterestInfo,
      keyVault,
      now: nowMs,
    });
    const filteredHub = (Array.isArray(hubSites) ? hubSites : [])
      .filter((s: any) => !groupFilter || String(s.group || "").toLowerCase() === groupFilter)
      .map((s: any) => ({
        id: s.id,
        name: s.name,
        group: s.group,
        status: s.status || "never_checked",
        lastChecked: s.lastChecked || null,
        signInUrl: s.loginUrl && s.loginUrl !== "check" ? s.loginUrl : null,
      }));
    const needsSignIn = connections.rows
      .filter((r: any) => r.status === "needs_one_tap" || r.status === "expiring_soon")
      .map((r: any) => ({
        id: r.id,
        label: r.label,
        status: r.status,
        signInUrl: r.reconnectUrl || "/connected-accounts",
        detail: r.detail,
      }));
    return {
      result: stripSecrets({
        connectionsChecklist: connections.rows,
        connectionsCounts: connections.counts,
        needsSignIn,
        signinHubSites: filteredHub,
        humanStepNote: HUMAN_STEP_NOTE,
      }),
      links: [
        { label: "Open Connected accounts", path: "/connected-accounts" },
        { label: "Open Sign-in checklist", path: "/signin" },
      ],
    };
  }
  if (name === "reconnect_account") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const rawPlatform = String(a.platform || a.channel || "").trim();
    const mode = String(a.mode || "auto").trim().toLowerCase();
    if (!["auto", "refresh", "link"].includes(mode)) {
      return { result: { error: "Choose mode: auto, refresh, or link." } };
    }
    const target = rawPlatform && rawPlatform.toLowerCase() !== "all" ? resolveAccountPlatform(rawPlatform) : null;
    if (rawPlatform && rawPlatform.toLowerCase() !== "all" && !target) {
      return {
        result: {
          error: `Unknown account "${rawPlatform}". Open Connected accounts to see all supported sites.`,
          signInUrl: "/connected-accounts",
        },
        links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
      };
    }
    if (target?.unused) {
      return {
        result: {
          platform: target.id,
          label: target.label,
          status: "not_used",
          detail: `${target.label} is marked not_used for this workspace, so Buddy did not try to reconnect it.`,
        },
        links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
      };
    }
    // Handing a browser sign-in link only (never asks for or enters passwords, codes, or CAPTCHAs).
    if (mode === "link" || (target && !target.autoRefresh)) {
      let pinterestStatus: any = null;
      if (target?.id === "pinterest" && deps.getPinterestStatusSummary) { try { pinterestStatus = stripSecrets(await deps.getPinterestStatusSummary()); } catch { /* use the safe sign-in link */ } }
      const appFix = target?.id === "pinterest" && ["trial", "app_access", "app_not_configured", "missing_permission"].includes(pinterestStatus?.reasonCode);
      const signInUrl = appFix ? pinterestStatus?.fixUrl || "https://developers.pinterest.com/apps/" : target ? target.reconnectUrl : "/connected-accounts";
      const label = target ? target.label : "Connected accounts";
      const reason = appFix ? pinterestStatus?.detail || "Open the Pinterest developer app and request Standard access and approval." : target?.manualTokenInUi
        ? `${target.label} connects via a personal access token entered directly on the Connections page — never paste tokens into chat.`
        : target?.keySite
          ? `${target.label} connects with a key pasted once on the Connections page (Add key) — it is tested right away and saved in the secure vault. Never paste keys into chat, and no .env editing is needed.`
          : target?.manualEnv
          ? `${target.label} has no browser OAuth flow; its server settings are updated outside chat.`
          : `Open the sign-in link in your browser to connect or reconnect ${label}.`;
      return {
        result: stripSecrets({
          platform: target?.id || "all",
          label,
          needsHumanSignIn: !appFix,
          signInUrl: appFix ? undefined : signInUrl,
          fixUrl: appFix ? signInUrl : undefined,
          detail: reason,
          humanStepNote: HUMAN_STEP_NOTE,
        }),
        links: [{ label: appFix ? "Open Pinterest developer app" : `Sign in to ${label}`, path: signInUrl }],
      };
    }
    if (!deps.autoReconnectRefresh) {
      const signInUrl = target ? target.reconnectUrl : "/connected-accounts";
      return {
        result: {
          platform: target?.id || "all",
          needsHumanSignIn: true,
          signInUrl,
          detail: "Automatic server refresh is not wired here. Use the sign-in link in your browser.",
          humanStepNote: HUMAN_STEP_NOTE,
        },
        links: [{ label: "Open Connected accounts", path: signInUrl }],
      };
    }
    const refreshOpts: { platforms?: string[]; socialPlatforms?: string[] } = {};
    if (target) {
      if (target.kind === "marketplace") {
        refreshOpts.platforms = [target.id];
        refreshOpts.socialPlatforms = [];
      } else if (target.kind === "pinterest") {
        refreshOpts.platforms = [];
        refreshOpts.socialPlatforms = ["pinterest"];
      } else if (target.kind === "social" && target.socialKey) {
        refreshOpts.platforms = [];
        refreshOpts.socialPlatforms = [target.socialKey];
      }
    }
    const report = stripSecrets(await deps.autoReconnectRefresh(refreshOpts));
    const [health, proof] = await Promise.all([
      deps.getConnectionHealth ? deps.getConnectionHealth().catch(() => null) : Promise.resolve(null),
      deps.loadConnectionProof ? deps.loadConnectionProof().catch(() => null) : Promise.resolve(null),
    ]);
    const consentLinks = (Array.isArray(report?.consent) ? report.consent : []).map((item: any) => ({
      platform: item.platform,
      label: item.label || item.platform,
      reason: item.reason,
      signInUrl: item.platform === "social-pinterest" && item.reconnectUrl === "https://developers.pinterest.com/apps/" ? item.reconnectUrl : reconnectLinkFor(item.platform),
    }));
    const expiringLinks = (Array.isArray(report?.expiring) ? report.expiring : []).map((item: any) => ({
      platform: item.platform,
      label: item.label || item.platform,
      daysLeft: item.daysLeft,
      signInUrl: reconnectLinkFor(item.platform),
    }));
    const links: PageLink[] = [];
    for (const entry of [...consentLinks, ...expiringLinks].slice(0, 4)) {
      if (!links.some((l) => l.path === entry.signInUrl)) {
        links.push({ label: entry.signInUrl === "https://developers.pinterest.com/apps/" ? "Open Pinterest developer app" : `Reconnect ${entry.label}`, path: entry.signInUrl });
      }
    }
    if (target && !links.length) {
      links.push({ label: `Open ${target.label} on Connections`, path: target.reconnectUrl });
    } else if (!links.length) {
      links.push({ label: "Open Connected accounts", path: "/connected-accounts" });
    }
    const line = autoReconnectMorningLine(report) || (target ? `Checked ${target.label}; nothing needed a refresh right now.` : "Checked logins; nothing needed a refresh right now.");
    return {
      result: stripSecrets({
        platform: target?.id || "all",
        summary: line,
        fixed: report?.fixed || [],
        needsHumanSignIn: consentLinks,
        expiringSoon: expiringLinks,
        transient: report?.transient || [],
        skipped: report?.skipped || [],
        lastPost: target ? proof?.lastPosts?.[target.id] || null : undefined,
        healthAlertCount: Array.isArray(health?.alerts) ? health.alerts.length : undefined,
        humanStepNote: consentLinks.length || expiringLinks.length ? HUMAN_STEP_NOTE : undefined,
      }),
      links,
    };
  }
  if (name === "pinterest_connect") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const action = String(a.action || "connect").trim().toLowerCase();
    if (!["connect", "status"].includes(action)) return { result: { error: "Choose action: connect or status." } };
    let status: any = null;
    if (deps.getPinterestStatusSummary) { try { status = stripSecrets(await deps.getPinterestStatusSummary()); } catch { /* still hand Josh the safe sign-in link */ } }
    const trial = ["trial", "app_access", "app_not_configured", "missing_permission"].includes(status?.reasonCode);
    const fixUrl = trial ? status?.fixUrl || "https://developers.pinterest.com/apps/" : "/connected-accounts?connect=pinterest";
    return {
      result: stripSecrets({
        ok: true,
        status: status?.status || "not_connected",
        detail: status?.detail || "Open Pinterest sign-in in your browser. Josh signs in himself; Buddy never asks for a code or token.",
        needsHumanSignIn: action === "connect" && !trial,
        signInUrl: action === "connect" && !trial ? fixUrl : undefined,
        fixUrl: trial ? fixUrl : undefined,
        humanStepNote: HUMAN_STEP_NOTE,
      }),
      links: [{ label: trial ? "Open Pinterest developer app" : "Sign in to Pinterest", path: fixUrl }],
    };
  }
  if (name === "pinterest_boards") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const inferredAction = a.action
      ? String(a.action).trim().toLowerCase()
      : a.boardId || a.boardName
        ? "select"
        : a.name
          ? "create"
          : "list";
    if (!["list", "select", "create"].includes(inferredAction)) {
      return { result: { error: "Choose action: list, select, or create." } };
    }
    if (inferredAction === "create") {
      const boardName = String(a.name || a.boardName || "").trim();
      if (!boardName || boardName.length > 50) {
        return { result: { error: "Board name must be 1–50 characters." } };
      }
      const description = String(a.description || "").trim().slice(0, 500);
      return {
        result: {
          ok: true,
          name: boardName,
          description,
          note: "Confirm card shown to Josh. Creating a new public Pinterest board waits for Confirm.",
        },
        action: {
          type: "pinterest_create_board",
          name: boardName,
          description,
          summary: `Create a new public Pinterest board named "${boardName}"${description ? ` (${description.slice(0, 80)})` : ""}.`,
        },
        links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
      };
    }
    if (!deps.listPinterestBoards) {
      return {
        result: { error: "Pinterest board controls are not wired right now." },
        links: [{ label: "Open Connected accounts", path: "/connected-accounts?connect=pinterest" }],
      };
    }
    let listed: any;
    try { listed = stripSecrets(await deps.listPinterestBoards()); }
    catch { listed = { connected: false, error: "Pinterest boards could not be read. Try again shortly." }; }
    if (!listed?.connected) {
      return {
        result: {
          connected: false,
          error: listed?.error || "Connect Pinterest before managing boards.",
          reasonCode: listed?.reasonCode || undefined,
          fixUrl: listed?.fixUrl || undefined,
          signInUrl: listed?.fixUrl || reconnectLinkFor("pinterest"),
          humanStepNote: HUMAN_STEP_NOTE,
        },
        links: [{ label: ["trial", "app_access", "app_not_configured", "missing_permission"].includes(listed?.reasonCode) ? "Open Pinterest developer app" : "Connect Pinterest", path: listed?.fixUrl || reconnectLinkFor("pinterest") }],
      };
    }
    const boards = Array.isArray(listed.boards) ? listed.boards : [];
    if (inferredAction === "list") {
      return {
        result: stripSecrets({
          connected: true,
          selectedBoardId: listed.selectedBoardId || null,
          selectedBoardName: listed.selectedBoardName || boards.find((b: any) => b.id === listed.selectedBoardId)?.name || null,
          boards: boards.map((b: any) => ({
            id: String(b.id),
            name: b.name,
            description: b.description || "",
            privacy: b.privacy || "PUBLIC",
          })),
          note: boards.length
            ? "Pick a board by passing boardId or boardName with action:'select'."
            : "No Pinterest boards found on this account yet.",
        }),
        links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
      };
    }
    // inferredAction === "select"
    if (!deps.selectPinterestBoard) {
      return { result: { error: "Saving a default Pinterest board is not wired right now." } };
    }
    let targetBoardId = String(a.boardId || "").trim();
    if (!targetBoardId && a.boardName) {
      const wanted = String(a.boardName).trim().toLowerCase();
      const exact = boards.filter((b: any) => String(b.name || "").trim().toLowerCase() === wanted);
      const partial = exact.length
        ? exact
        : boards.filter((b: any) => String(b.name || "").trim().toLowerCase().includes(wanted));
      if (exact.length === 1) {
        targetBoardId = String(exact[0].id);
      } else if (partial.length === 1) {
        targetBoardId = String(partial[0].id);
      } else if (partial.length > 1) {
        return {
          result: {
            error: `More than one Pinterest board matched "${a.boardName}": ${partial.map((b: any) => b.name).join(", ")}. Pick the exact board name or ID.`,
            matches: partial.map((b: any) => ({ id: String(b.id), name: b.name })),
          },
        };
      } else {
        return {
          result: {
            error: `No Pinterest board matched "${a.boardName}".`,
            boards: boards.map((b: any) => ({ id: String(b.id), name: b.name })),
          },
        };
      }
    }
    if (!targetBoardId) {
      return { result: { error: "Choose a Pinterest board first (pass boardId or boardName)." } };
    }
    let saved: any;
    try { saved = stripSecrets(await deps.selectPinterestBoard(targetBoardId)); }
    catch { saved = { ok: false, error: "Pinterest board could not be saved. Try again shortly." }; }
    if (!saved?.ok) {
      return { result: { error: saved?.error || "Could not save that Pinterest board.", reasonCode: saved?.reasonCode || undefined, fixUrl: saved?.fixUrl || undefined } };
    }
    return {
      result: stripSecrets({
        ok: true,
        selectedBoardId: saved.selectedBoardId || targetBoardId,
        boardName: saved.boardName || boards.find((b: any) => String(b.id) === targetBoardId)?.name || null,
        note: "Default Pinterest board saved for this workspace. Nothing was posted to Pinterest.",
      }),
      links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
    };
  }
  if (name === "social_account_checks") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const action = String(a.action || "read").trim().toLowerCase();
    const links = [{ label: "Open Connected accounts", path: "/connected-accounts" }];
    if (action === "check") {
      if (!deps.runSocialAccountChecks) {
        return {
          result: { error: "A live posting-account check is only available to the workspace owner right now." },
          links,
        };
      }
      const report = stripSecrets(await deps.runSocialAccountChecks());
      const rows = Array.isArray(report?.results) ? report.results : [];
      return {
        result: stripSecrets({
          ok: report?.ok !== false,
          checkedAt: report?.checkedAt || null,
          checked: rows.length,
          working: rows.filter((r: any) => r.status === "ok").length,
          needsYou: rows.filter((r: any) => r.status === "needs_reconnect" || r.status === "down").length,
          accounts: rows.map((r: any) => ({
            id: r.id,
            label: r.label,
            status: r.status,
            reason: r.reason,
            lastOkAt: r.lastOkAt || null,
            checkedAt: r.checkedAt || null,
            fixUrl: r.fixUrl || "/connected-accounts",
          })),
          note: "Read-only account check finished — one safe GET per account, nothing was posted. Amazon, Etsy and TikTok Shop are not used and are never checked.",
        }),
        links,
      };
    }
    if (!deps.readSocialAccountChecks) {
      return { result: { error: "Saved posting-account checks are not available right now." }, links };
    }
    const stored = stripSecrets(await deps.readSocialAccountChecks());
    return {
      result: stripSecrets({
        ok: stored?.ok !== false,
        fromStore: true,
        checkedAt: stored?.checkedAt || null,
        accounts: (Array.isArray(stored?.results) ? stored.results : []).map((r: any) => ({
          id: r.id,
          label: r.label,
          status: r.status,
          reason: r.reason,
          lastOkAt: r.lastOkAt || null,
          checkedAt: r.checkedAt || null,
          fixUrl: r.fixUrl || "/connected-accounts",
        })),
        note: stored?.note || "Last saved read-only check per posting account. Nothing was posted.",
      }),
      links,
    };
  }
  if (name === "posting_phone_alerts") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const action = String(a.action || "read").trim().toLowerCase();
    const baseLinks = [{ label: "Open Connected accounts", path: "/connected-accounts" }];
    if (!["read", "check"].includes(action)) return { result: { error: "Use read for phone alert history or check to run the real posting-login checks." }, links: baseLinks };
    if (action === "read") {
      if (!deps.readPostingPhoneAlerts) return { result: { error: "Posting-login phone alerts are only available to the workspace owner." }, links: baseLinks };
      const history = stripSecrets(await deps.readPostingPhoneAlerts());
      const { postingAccountForId, postingFixUrl } = require("../connectionKeeperAlerts");
      const rows = Array.isArray(history?.alerts) ? history.alerts : [];
      const links = [...baseLinks];
      for (const row of rows) {
        const account = postingAccountForId(row.id);
        if (account && row.status === "broken") {
          const path = postingFixUrl(account, { fixUrl: row.reconnectUrl });
          if (!links.some((item) => item.path === path)) links.push({ label: `Reconnect ${account.label}`, path });
        }
      }
      return { result: stripSecrets({ ok: history?.ok !== false, ...(history?.ok === false ? { error: "Phone alert history could not be read right now." } : {}), configured: Boolean(history?.configured), publicLinkConfigured: Boolean(history?.publicLinkConfigured), windowHours: history?.windowHours || 24, alerts: rows.map((row: any) => ({ id: row.id, label: row.label, status: row.status, sentAt: row.sentAt || null, lastBrokenAt: row.lastBrokenAt || null, lastRecoveredAt: row.lastRecoveredAt || null, ...(row.status === "broken" && postingAccountForId(row.id) ? { reconnectUrl: postingFixUrl(postingAccountForId(row.id), { fixUrl: row.reconnectUrl }) } : {}) })), note: history?.error || history?.note || (rows.length ? "Real phone delivery history only; repeated login alerts are limited to once per 24 hours per site." : "No posting-login phone alerts have been sent yet.") }), links };
    }
    if (!deps.runPostingPhoneAlerts) return { result: { error: "A live posting-login phone check is only available to the workspace owner." }, links: baseLinks };
    const output = stripSecrets(await deps.runPostingPhoneAlerts());
    const report = output?.report || output || {};
    const { postingAccountForId, postingFixUrl, postingAlertKind } = require("../connectionKeeperAlerts");
    const accounts = (Array.isArray(report?.results) ? report.results : []).flatMap((row: any) => {
      const account = postingAccountForId(row.id);
      return account ? [{ id: account.id, label: account.label, status: row.status, reasonCode: row.reasonCode || null, reason: row.reason || null, lastOkAt: row.lastOkAt || null, checkedAt: row.checkedAt || null, fixUrl: postingFixUrl(account, row) }] : [];
    });
    const links = [...baseLinks];
    for (const row of accounts.filter((row: any) => postingAlertKind(row) === "broken")) {
      if (!links.some((item) => item.path === row.fixUrl)) links.push({ label: `Reconnect ${row.label}`, path: row.fixUrl });
    }
    return { result: stripSecrets({ ok: report?.ok !== false, ...(report?.ok === false ? { error: "Posting-login checks could not complete right now." } : {}), checkedAt: report?.checkedAt || null, checked: accounts.length, accounts, alerts: output?.alerts || null, note: output?.alerts?.configured === false ? "Phone delivery is not configured; set CHECKER_ALERT_EMAIL, RESEND_API_KEY and STOCK_ALERT_FROM_EMAIL. Nothing was posted." : "Real read-only posting-login checks only. Nothing was posted; repeated phone alerts are limited to once per 24 hours per site." }), links };
  }
  if (name === "connection_keys") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const action = String(a.action || "status").trim().toLowerCase();
    const links = [{ label: "Open Connections", path: "/connected-accounts" }];
    const pasteKeySites = ["bonanza", "facebook"];
    const requestedSite = String(a.site || a.siteId || a.platform || a.channel || "").trim().toLowerCase();
    let siteId: string | null = null;
    if (requestedSite) {
      const target = resolveAccountPlatform(requestedSite);
      if (!target || !pasteKeySites.includes(target.id)) {
        return {
          result: { error: `Unknown paste-key site "${requestedSite}". Paste-key sites are Bonanza and Facebook Marketplace (Page). Sign-in sites use Reconnect on the Connections screen.` },
          links,
        };
      }
      siteId = target.id;
    }
    if (action === "add") {
      const label = siteId === "facebook" ? "Facebook Marketplace" : "Bonanza";
      return {
        result: {
          ok: true,
          site: siteId,
          step: `Open Connections, tap Add key on ${label}, paste the key once there, and tap Save and test. The site is checked right away with a read-only call and the key is saved in the secure vault. Never paste a key in chat${siteId ? "" : " — name the site (bonanza or facebook) and Buddy will point at the right row"}.`,
          note: "No .env editing. Only the last 4 characters are ever shown after a successful test.",
        },
        links,
      };
    }
    if (!["status", "test"].includes(action)) {
      return { result: { error: "Use status to see saved paste-once keys, test to re-check the saved key, or add for the Add key steps." }, links };
    }
    if (action === "test") {
      if (!deps.retestConnectionKey) {
        return { result: { error: "Re-checking a saved key is only available to the workspace owner right now." }, links };
      }
      if (!siteId) return { result: { error: "Name the site to re-check: bonanza or facebook." }, links };
      const out = stripSecrets(await deps.retestConnectionKey(siteId));
      return {
        result: stripSecrets({
          ok: out?.ok === true,
          site: siteId,
          status: out?.status || "needs_signin",
          detail: out?.ok ? out.detail : out?.error || "The saved key did not pass its read-only check.",
          last4: out?.last4 || null,
          testedAt: out?.testedAt || null,
          storageText: out?.storageText || null,
          note: "Read-only re-check of the key already in the vault. Nothing was posted; no key value is shown.",
        }),
        links,
      };
    }
    if (!deps.loadConnectionKeyStatuses) {
      return { result: { error: "Saved key status is not available right now. Open Connections to see each site." }, links };
    }
    const statuses = stripSecrets(await deps.loadConnectionKeyStatuses());
    const sites = (Array.isArray(statuses) ? statuses : [])
      .filter((s: any) => !siteId || s.id === siteId)
      .map((s: any) => ({
        id: s.id,
        label: s.label,
        status: s.status,
        configured: Boolean(s.configured),
        last4: s.last4 || null,
        testedAt: s.testedAt || null,
        detail: s.detail,
        storageText: s.storageText,
        actionKind: "add_key",
        fields: (Array.isArray(s.fields) ? s.fields : []).map((f: any) => ({ key: f.key, label: f.label, required: Boolean(f.required) })),
      }));
    return {
      result: stripSecrets({
        ok: true,
        sites,
        note: "Paste-once keys only (Bonanza, Facebook Page). Values never appear here — last 4 characters after a passing test at most. Sites that sign in with a browser show Reconnect on Connections instead. Josh never edits .env files.",
      }),
      links,
    };
  }
  if (name === "key_keeper_alerts") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const action = String(a.action || "read").trim().toLowerCase();
    if (action === "run_checker") {
      if (!deps.runConnectionChecker) {
        return {
          result: { error: "Live Checker is only available to the workspace owner right now." },
          links: [{ label: "Open Checker", path: "/checker" }],
        };
      }
      const report = stripSecrets(await deps.runConnectionChecker());
      const rows = Array.isArray(report?.results) ? report.results : [];
      const broken = rows.filter((r: any) => r.status === "broken");
      const warnings = Array.isArray(report?.warnings) ? report.warnings : [];
      return {
        result: stripSecrets({
          ok: true,
          lastRunAt: report?.lastRunAt || null,
          stoppedWarning: Boolean(report?.stoppedWarning),
          warning: report?.warning || null,
          totalChecks: rows.length,
          brokenCount: broken.length,
          broken: broken.map((r: any) => ({
            id: r.id,
            name: r.name,
            status: r.status,
            detail: r.detail,
            actionUrl: r.actionUrl || "/connected-accounts",
          })),
          warnings: warnings.map((w: any) => ({
            key: w.key,
            label: w.label,
            text: w.text,
            url: w.url || null,
          })),
          note: "Read-only live Checker pass finished. No secrets or passwords were read or exposed.",
        }),
        links: [
          { label: "Open Checker", path: "/checker" },
          { label: "Open Connected accounts", path: "/connected-accounts" },
        ],
      };
    }
    if (!deps.readKeyKeeperAlerts && !deps.getConnectionHealth) {
      return {
        result: { error: "Key-keeper alerts are not wired right now." },
        links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
      };
    }
    const [keeperAlerts, health, proof] = await Promise.all([
      deps.readKeyKeeperAlerts ? deps.readKeyKeeperAlerts().catch(() => []) : Promise.resolve([]),
      deps.getConnectionHealth ? deps.getConnectionHealth().catch(() => ({})) : Promise.resolve({}),
      deps.loadConnectionProof ? deps.loadConnectionProof().catch(() => ({ lastPosts: {}, tokenExpiry: {} })) : Promise.resolve({ lastPosts: {}, tokenExpiry: {} }),
    ]);
    const nowMs = deps.now ? deps.now() : Date.now();
    const summary = buildKeyKeeperSummary({ keeperAlerts, health, proof, now: nowMs });
    return {
      result: stripSecrets({
        ...summary,
        summary: summary.totalAlerts
          ? `${summary.accountAlerts.length} account alert${summary.accountAlerts.length === 1 ? "" : "s"}, ${summary.expiringSoon.length} expiring soon, ${summary.missingKeyAlerts.length} missing key setting${summary.missingKeyAlerts.length === 1 ? "" : "s"} (names only).`
          : "All active connections and key checks look healthy.",
        humanStepNote: summary.accountAlerts.length || summary.expiringSoon.length ? HUMAN_STEP_NOTE : undefined,
      }),
      links: [
        { label: "Open Connected accounts", path: "/connected-accounts" },
        { label: "Open Checker", path: "/checker" },
      ],
    };
  }
  if (name === "propose_disconnect_account") {
    const secretRefusal = detectSecretInput(a);
    if (secretRefusal) return { result: { error: secretRefusal } };
    const rawPlatform = String(a.platform || a.channel || "").trim();
    const target = resolveAccountPlatform(rawPlatform);
    if (!target) {
      return {
        result: { error: `Unknown account "${rawPlatform}". Name the marketplace, Pinterest, or social account to disconnect.` },
      };
    }
    if (target.manualEnv) {
      return {
        result: {
          error: target.keySite
            ? `${target.label} uses a key pasted once on Connections (Add key) and saved in the secure vault, not a disconnectable OAuth connection.`
            : `${target.label} uses server environment settings, not a disconnectable OAuth connection.`,
        },
        links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
      };
    }
    const kind: "marketplace" | "pinterest" | "social" =
      target.id === "pinterest" ? "pinterest" : target.kind === "social" ? "social" : "marketplace";
    const platformKey = kind === "social" ? String(target.socialKey || target.id.replace(/^social-/, "")) : target.id;
    if (kind === "marketplace" && !DISCONNECTABLE_MARKETPLACES.has(platformKey)) {
      return { result: { error: `${target.label} cannot be disconnected from chat.` } };
    }
    if (kind === "social" && !DISCONNECTABLE_SOCIALS.has(platformKey)) {
      return { result: { error: `${target.label} cannot be disconnected from chat.` } };
    }
    return {
      result: {
        ok: true,
        platform: platformKey,
        kind,
        label: target.label,
        note: "Confirm card shown to Josh. Nothing has been disconnected yet.",
      },
      action: {
        type: "disconnect_account",
        platform: platformKey,
        kind,
        label: target.label,
        summary: `Disconnect ${target.label} from Boss Listers. Listing, syncing, or posting through ${target.label} will stop until you sign in again.`,
      },
      links: [{ label: "Open Connected accounts", path: "/connected-accounts" }],
    };
  }
  if (name === "orders_list") {
    const nowMs = deps.now ? deps.now() : Date.now();
    const orderId = String(a.orderId || a.id || "").trim();
    if (orderId) {
      let found: any = null;
      if (deps.getOrderById) {
        found = await deps.getOrderById(orderId);
      }
      if (!found) {
        const recent = await deps.listOrders(new Date(nowMs - 180 * 86400000).toISOString());
        found = recent.find(
          (o: any) => String(o.id || "") === orderId || String(o.marketplace_order_id || "") === orderId,
        ) || null;
      }
      if (!found) return { result: { error: "Order not found in the connected order records." } };
      const summary = summarizeOrders([found], { limit: 1 });
      return {
        result: {
          order: summary.orders[0],
          note: "Read-only order lookup. Use propose_order_update to save tracking, carrier, status, or notes after Confirm.",
        },
        links: [{ label: "Open Orders", path: "/orders" }],
      };
    }
    const days = Math.min(Math.max(Number(a.days) || 30, 1), 180);
    const sinceIso = new Date(nowMs - days * 86400000).toISOString();
    const fetched = await deps.listOrders(sinceIso);
    const summary = summarizeOrders(fetched, {
      status: a.status,
      marketplace: a.marketplace,
      search: a.search,
      limit: a.limit,
    });
    return {
      result: {
        days,
        ...summary,
        note: "Real connected order records only. Use shipping_plan to inspect Shippo rates or propose_order_update to save tracking/status after Confirm.",
      },
      links: [{ label: "Open Orders", path: "/orders" }],
    };
  }
  if (name === "propose_order_update") {
    const orderId = String(a.orderId || a.id || "").trim();
    if (!orderId) return { result: { error: "Give the exact orderId to update. Search orders_list first." } };
    const checked = validateOrderUpdate(a);
    if (!checked.ok) return { result: { error: checked.error } };
    const nowMs = deps.now ? deps.now() : Date.now();
    let order: any = deps.getOrderById ? await deps.getOrderById(orderId) : null;
    if (!order) {
      const recent = await deps.listOrders(new Date(nowMs - 180 * 86400000).toISOString());
      order = recent.find(
        (o: any) => String(o.id || "") === orderId || String(o.marketplace_order_id || "") === orderId,
      ) || null;
    }
    if (!order) return { result: { error: "Order not found in your records. Check orders_list first." } };
    const targetId = String(order.id || orderId);
    const displayId = String(order.marketplace_order_id || targetId);
    const parts = Object.entries(checked.changes).map(([k, v]) => `${k.replace(/_/g, " ")} = ${v == null ? "cleared" : String(v)}`);
    return {
      result: {
        ok: true,
        orderId: targetId,
        marketplaceOrderId: order.marketplace_order_id || null,
        changes: checked.changes,
        note: "Confirm card shown to Josh. Nothing changed on this order yet.",
      },
      action: {
        type: "order_update",
        orderId: targetId,
        marketplaceOrderId: order.marketplace_order_id || null,
        marketplace: String(order.marketplace || "unknown"),
        changes: checked.changes,
        summary: `Update order ${displayId} (${order.marketplace || "order"}): ${parts.join(", ")}. Saved locally in BossListers.`,
      },
      links: [{ label: "Open Orders", path: "/orders" }],
    };
  }
  if (name === "sales_profit_summary") {
    const action = String(a.action || "summary").trim().toLowerCase();
    if (!["summary", "missing_costs", "confirm_match", "reject_match"].includes(action)) {
      return { result: { error: 'Choose action: "summary", "missing_costs", "confirm_match", or "reject_match".' } };
    }
    if (action === "missing_costs") {
      const [products, buyList] = await Promise.all([
        deps.listProducts(),
        deps.readBuyList ? deps.readBuyList().catch(() => []) : Promise.resolve([]),
      ]);
      const missing = missingCostProducts(products);
      const items = missing.slice(0, 30).map((p: any) => ({
        sku: p.sku,
        title: p.title,
        price: Number(p.price) || null,
        cost: p.cost ?? null,
        suggested: suggestCostFor(p, buyList),
      }));
      return {
        result: {
          count: missing.length,
          items,
          truncated: missing.length > items.length,
          note: "Items missing what you paid (products.cost). Use set_item_cost with the real cost Joshua paid.",
        },
        links: [{ label: "Open Costs", path: "/costs" }],
      };
    }
    if (action === "confirm_match" || action === "reject_match") {
      const matchId = String(a.id || "").trim();
      if (!matchId) return { result: { error: "Give the unsure sale match id first." } };
      if (!deps.decideSaleMatch) {
        return { result: { error: "Sale match confirmation is not wired right now." } };
      }
      const decision = action === "confirm_match" ? "confirm" : "reject";
      const decided = await deps.decideSaleMatch(matchId, decision);
      return {
        result: {
          ok: true,
          id: matchId,
          decision,
          ...decided,
          note: `Recorded your ${decision} decision for unsure eBay sale match ${matchId}. Nothing was listed or sent.`,
        },
        links: [{ label: "Open Costs", path: "/costs" }],
      };
    }
    if (!deps.loadTrueProfit) {
      return {
        result: { error: "True profit summary is not wired right now." },
        links: [{ label: "Open Costs", path: "/costs" }],
      };
    }
    const days = a.days ? Math.min(Math.max(Number(a.days), 1), 120) : undefined;
    const profit = await deps.loadTrueProfit(days ? { days } : undefined);
    return {
      result: {
        ok: true,
        financeStatus: profit.financeStatus,
        financeDetail: profit.financeDetail,
        weeks: (profit.weeks || []).slice(0, 8),
        sales: (profit.sales || []).slice(0, 20),
        unsure: profit.unsure || [],
        note: "Cached true profit ledger (no live eBay calls). Sales missing fees or item costs are marked incomplete, never guessed.",
      },
      links: [{ label: "Open Costs", path: "/costs" }],
    };
  }
  if (name === "set_item_cost") {
    const blockedSource = rejectedNonOwnerPrice(a.costSource || a.priceSource);
    if (blockedSource) {
      return { result: { error: "Only save the real cost Joshua actually paid — never guess or use comps as cost." } };
    }
    const parsed = parseCost(a.cost);
    if (!parsed.ok) return { result: { error: parsed.error } };
    if (!deps.setItemCost) return { result: { error: "Saving item costs is not wired right now." } };
    const skuList: string[] = Array.isArray(a.skus)
      ? a.skus.map((s: unknown) => String(s || "").trim()).filter(Boolean)
      : a.sku
        ? [String(a.sku).trim()]
        : [];
    if (!skuList.length) return { result: { error: "Give sku or skus and the real cost Joshua paid." } };
    if (skuList.length === 1) {
      const updated = await deps.setItemCost(skuList[0], parsed.cost);
      if (!updated) return { result: { error: `Unknown SKU: ${skuList[0]}` } };
      return {
        result: {
          ok: true,
          sku: skuList[0],
          cost: parsed.cost,
          item: { sku: updated.sku, title: updated.title, cost: updated.cost, price: updated.price },
          note: "Saved local item cost (products.cost). Nothing was listed, posted, or repriced.",
        },
        links: [{ label: "Open Costs", path: "/costs" }],
      };
    }
    let updatedCount = 0;
    const errors: Array<{ sku: string; error: string }> = [];
    for (const sku of skuList.slice(0, 100)) {
      try {
        const saved = await deps.setItemCost(sku, parsed.cost);
        if (saved) updatedCount += 1;
        else errors.push({ sku, error: "Unknown SKU" });
      } catch (err: any) {
        errors.push({ sku, error: err?.message || "Could not save" });
      }
    }
    return {
      result: {
        ok: updatedCount > 0,
        cost: parsed.cost,
        updated: updatedCount,
        errors,
        note: "Saved local item costs (products.cost). Nothing was listed, posted, or repriced.",
      },
      links: [{ label: "Open Costs", path: "/costs" }],
    };
  }
  if (name === "stock_counts_and_sync_status") {
    const nowMs = deps.now ? deps.now() : Date.now();
    const [products, syncRaw] = await Promise.all([
      deps.listProducts().catch(() => []),
      deps.getStockSyncStatus
        ? deps.getStockSyncStatus().catch(() => null)
        : Promise.resolve(null),
    ]);
    const counts = summarizeStockCounts(products, syncRaw?.marketplaceInventoryCounts || null);
    const sync = syncRaw
      ? formatSyncStatusPayload({
          lastSync: syncRaw.lastSync,
          syncHistory: syncRaw.syncHistory,
          marketplaceInventoryCounts: syncRaw.marketplaceInventoryCounts,
          schedule: syncRaw.schedule,
          localReport: syncRaw.localReport,
          nowMs,
        })
      : {
          lastSync: null,
          marketplaceInventoryCounts: counts.marketplaceInventoryCounts,
          schedule: null,
          syncHistory: [],
          localSyncReport: null,
          localSyncReportLine: "Sync status store is not wired right now.",
        };
    return {
      result: {
        ok: true,
        counts,
        ...sync,
        note: "Read-only stock counts and sync status. Use run_stock_sync to run an inbound stock sync now.",
      },
      links: [
        { label: "Open Stock", path: "/stock" },
        { label: "Open Inventory", path: "/inventory" },
      ],
    };
  }
  if (name === "run_stock_sync") {
    const site = String(a.site || "ebay").trim().toLowerCase();
    if (!SYNC_SITES.has(site)) {
      return { result: { error: 'Choose site: "ebay", "shopify", "whatnot", or "all".' } };
    }
    const dryRun = Boolean(a.dryRun);
    const results: Record<string, any> = {};
    const runOne = async (target: "ebay" | "shopify" | "whatnot") => {
      if (target === "ebay") {
        if (!deps.runEbayStockSync) return { ok: false, error: "eBay stock sync is not wired right now." };
        const run = await deps.runEbayStockSync({ dryRun, trigger: "manual" });
        const sr = run?.syncResult || run || {};
        return {
          ok: true,
          site: "ebay",
          dryRun,
          itemsSeen: run?.itemsSeen ?? 0,
          created: sr.created ?? 0,
          updated: sr.updated ?? 0,
          skipped: sr.skipped ?? 0,
          errors: Array.isArray(sr.errors) ? sr.errors.length : Number(sr.errors || 0),
          conflicts: Array.isArray(sr.conflicts) ? sr.conflicts.length : Number(sr.conflicts || 0),
          message: dryRun
            ? `eBay dry run: would create ${sr.created ?? 0} and update ${sr.updated ?? 0} products (nothing written).`
            : `Synced eBay stock: ${sr.created ?? 0} created, ${sr.updated ?? 0} updated, ${sr.skipped ?? 0} skipped.`,
        };
      }
      if (target === "shopify") {
        if (dryRun) {
          return {
            ok: false,
            site: "shopify",
            error: "Shopify inbound sync does not have a dry-run mode; pass dryRun:false to sync Shopify stock into BossListers.",
          };
        }
        if (!deps.runShopifyStockSync) return { ok: false, error: "Shopify stock sync is not wired right now." };
        const run = await deps.runShopifyStockSync({ trigger: "manual" });
        return {
          ok: true,
          site: "shopify",
          dryRun: false,
          itemsSeen: run?.itemsSeen ?? 0,
          created: run?.created ?? 0,
          updated: run?.updated ?? 0,
          skipped: run?.skipped ?? 0,
          errors: Array.isArray(run?.errors) ? run.errors.length : Number(run?.errors || 0),
          message: run?.empty
            ? "No products found in Shopify store."
            : `Synced Shopify stock: ${run?.created ?? 0} created, ${run?.updated ?? 0} updated.`,
        };
      }
      if (!deps.runWhatnotStockSync) return { ok: false, error: "Whatnot stock sync is not wired right now." };
      const run = await deps.runWhatnotStockSync({ trigger: "manual" });
      return {
        ok: true,
        site: "whatnot",
        ...run,
        message: run?.skipped === "disabled_by_default"
          ? "Whatnot tenant inventory sync is disabled by default on this server."
          : `Synced Whatnot stock: ${run?.ordersApplied ?? 0} orders applied, ${run?.whatnotUpdated ?? 0} Whatnot updates.`,
      };
    };

    if (site === "all") {
      for (const target of ["ebay", "shopify"] as const) {
        try {
          results[target] = await runOne(target);
        } catch (err: any) {
          results[target] = { ok: false, site: target, error: err?.message || `${target} sync failed.` };
        }
      }
      if (deps.runWhatnotStockSync) {
        try {
          results.whatnot = await runOne("whatnot");
        } catch (err: any) {
          results.whatnot = { ok: false, site: "whatnot", error: err?.message || "whatnot sync failed." };
        }
      }
      const anyOk = Object.values(results).some((r: any) => r?.ok);
      return {
        result: {
          ok: anyOk,
          site: "all",
          dryRun,
          results,
          note: dryRun ? "Dry run only; nothing written." : "Inbound stock sync finished. No listings were published live.",
        },
        links: [{ label: "Open Stock", path: "/stock" }],
      };
    }

    try {
      const single = await runOne(site as "ebay" | "shopify" | "whatnot");
      return {
        result: single,
        links: [{ label: "Open Stock", path: "/stock" }],
      };
    } catch (err: any) {
      return {
        result: { ok: false, site, error: err?.message || `${site} stock sync failed.` },
        links: [{ label: "Open Stock", path: "/stock" }],
      };
    }
  }
  if (name === "propose_outbound_stock_sync") {
    const site = String(a.site || "").trim().toLowerCase();
    if (!OUTBOUND_SYNC_SITES.has(site)) {
      return { result: { error: 'Choose site: "facebook", "instagram", or "shopify".' } };
    }
    const sku = String(a.sku || "").trim();
    if (!sku) return { result: { error: "Give the exact stock sku to sync outbound." } };
    const product = (await deps.listProducts()).find((p) => p.sku === sku);
    if (!product) return { result: { error: `No saved item with SKU "${sku}". Search inventory first.` } };
    if (isBlockedItem(product)) {
      return { result: { error: "This item can't be listed or posted from Boss Listers." } };
    }
    if (Boolean(a.dryRun)) {
      if (!deps.previewOutboundStockSync) {
        return {
          result: {
            ok: true,
            dryRun: true,
            site,
            sku: product.sku,
            title: product.title || product.sku,
            note: "Dry-run preview only; nothing was posted live.",
          },
        };
      }
      const preview = await deps.previewOutboundStockSync(site as "facebook" | "instagram" | "shopify", product);
      return {
        result: {
          ok: true,
          dryRun: true,
          site,
          sku: product.sku,
          title: product.title || product.sku,
          listing: preview,
          note: `Dry-run successful — nothing was posted to ${site}. Call again without dryRun to show a Confirm card.`,
        },
      };
    }
    const siteLabel = site === "facebook" ? "Facebook Marketplace" : site === "instagram" ? "Instagram Shop" : "Shopify";
    return {
      result: {
        ok: true,
        site,
        sku: product.sku,
        title: product.title || product.sku,
        note: `Confirm card shown to Josh. Nothing has been pushed live to ${siteLabel} yet.`,
      },
      action: {
        type: "outbound_stock_sync",
        site: site as "facebook" | "instagram" | "shopify",
        sku: product.sku,
        title: product.title || product.sku,
        summary: `Push stock item “${product.title || product.sku}” (${product.sku}) live to ${siteLabel}.`,
      },
      links: [{ label: "Open Stock", path: "/stock" }],
    };
  }
  if (name === "stock_alerts") {
    const action = String(a.action || "list").trim().toLowerCase();
    const alertActions = new Set(["mark_read", "mark_unread", "mark_all_read", "archive", "restore", "clear_read", "send_pending_email"]);
    if (action === "list") {
      if (!deps.listStockAlerts) return { result: { error: "Stock alerts are not wired right now." } };
      const data = await deps.listStockAlerts();
      return {
        result: {
          ok: true,
          unreadCount: data.unreadCount,
          alerts: (data.alerts || []).slice(0, 30),
        },
        links: [{ label: "Open Stock", path: "/stock" }],
      };
    }
    if (action === "settings") {
      if (!deps.getStockAlertSettings) return { result: { error: "Stock alert settings are not wired right now." } };
      const data = await deps.getStockAlertSettings();
      return {
        result: {
          ok: true,
          settings: data.settings || { threshold: DEFAULT_STOCK_ALERT_THRESHOLD, email_enabled: false },
          emailAvailable: Boolean(data.emailAvailable),
        },
        links: [{ label: "Open Stock", path: "/stock" }],
      };
    }
    if (action === "update_settings") {
      const checked = validateThreshold(a.threshold);
      if (!checked.ok) return { result: { error: checked.error } };
      const emailEnabled = a.emailEnabled === true || a.email_enabled === true;
      if (!deps.updateStockAlertSettings) return { result: { error: "Stock alert settings are not wired right now." } };
      const saved = await deps.updateStockAlertSettings({ threshold: checked.threshold, email_enabled: emailEnabled });
      return {
        result: {
          ok: true,
          settings: saved.settings,
          emailAvailable: Boolean(saved.emailAvailable),
          note: `Saved low-stock alert threshold (${checked.threshold}) and refreshed alerts.`,
        },
        links: [{ label: "Open Stock", path: "/stock" }],
      };
    }
    if (alertActions.has(action)) {
      if (!deps.updateStockAlert) return { result: { error: "Stock alert actions are not wired right now." } };
      const updated = await deps.updateStockAlert({ action, id: a.id ? String(a.id).trim() : undefined });
      return {
        result: { ok: true, action, ...updated },
        links: [{ label: "Open Stock", path: "/stock" }],
      };
    }
    return {
      result: {
        error: 'Choose action: "list", "settings", "update_settings", "mark_read", "mark_unread", "mark_all_read", "archive", "restore", or "clear_read".',
      },
    };
  }
  if (name === "repricing_suggestions") {
    const action = String(a.action || "list").trim().toLowerCase();
    // Hard safety rule: repricing is SUGGESTIONS ONLY. Never set or apply a price here.
    if (["approve", "apply", "accept", "set_price", "set", "auto", "auto_apply"].includes(action)) {
      return {
        result: {
          error:
            "Repricing is suggestions only — Buddy never sets a price automatically. Tell Joshua the suggested number; if Joshua gives the exact price he wants, use propose_price so he sees the Confirm card first.",
        },
        links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
      };
    }
    if (action === "configure_margin") {
      const marginPct = Number(a.marginPct);
      if (!validMargin(marginPct)) {
        return { result: { error: "Minimum margin must be a number from 0 to 99.99 (up to 2 decimal places)." } };
      }
      if (!deps.configureRepricingMargin) {
        return { result: { error: "Repricing margin floor setup is only available to the workspace owner right now." } };
      }
      await deps.configureRepricingMargin(marginPct);
      return {
        result: {
          ok: true,
          marginPct,
          note: `Saved minimum margin floor at ${marginPct}%. No listing prices were changed.`,
        },
        links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
      };
    }
    if (action === "decline") {
      const proposalId = String(a.id || a.proposalId || "").trim();
      if (!proposalId) return { result: { error: "Give the exact repricing suggestion id to decline." } };
      if (!deps.declineRepricingSuggestion) {
        return { result: { error: "Declining repricing suggestions is only available to the workspace owner right now." } };
      }
      const res = await deps.declineRepricingSuggestion(proposalId);
      return {
        result: {
          ok: true,
          id: proposalId,
          state: res?.state || "declined",
          note: "Repricing suggestion declined. No price was changed.",
        },
        links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
      };
    }
    if (action !== "list" && action !== "read") {
      return { result: { error: 'Choose action: "list", "decline", or "configure_margin". Prices are suggestions only.' } };
    }
    if (!deps.getRepricingSnapshot) {
      return {
        result: {
          error: "Repricing suggestions are not wired for this account right now.",
          suggestOnlyPolicy:
            "Suggestions only — Buddy never sets a price without Joshua giving the exact number and confirming the Confirm card.",
        },
        links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
      };
    }
    const snapshot = await deps.getRepricingSnapshot();
    const formatted = formatRepricingSuggestions(snapshot, { sku: a.sku });
    return {
      result: {
        ok: true,
        ...formatted,
      },
      links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
    };
  }
  if (name === "shipping_plan") {
    const action = String(a.action || "summary").trim().toLowerCase();
    if (action === "risk") {
      const weightLb = a.weightLb == null || a.weightLb === "" ? null : Number(a.weightLb);
      const shipping = estimateShippingRisk({
        weightLb: weightLb != null && Number.isFinite(weightLb) ? weightLb : null,
        category: String(a.category || ""),
        fragile: Boolean(a.fragile),
        dimensions: a.dimensions && typeof a.dimensions === "object" ? a.dimensions : null,
      });
      return {
        result: {
          ok: true,
          shipping,
          note: "Estimated shipping profile and risk only. No label was priced or bought.",
        },
        links: [{ label: "Open Orders", path: "/orders" }],
      };
    }
    if (action === "decline") {
      const planId = String(a.planId || a.id || "").trim();
      if (!planId) return { result: { error: "Give the exact pending shipping planId to decline." } };
      if (!deps.declineShippingPlan) {
        return { result: { error: "Declining shipping plans is only available to the workspace owner right now." } };
      }
      const res = await deps.declineShippingPlan(planId);
      return {
        result: {
          ok: true,
          planId,
          state: res?.state || "declined",
          note: "Shipping plan declined. Nothing was bought; ship that order manually.",
        },
        links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
      };
    }
    if (action !== "summary" && action !== "list" && action !== "read") {
      return { result: { error: 'Choose action: "summary", "risk", or "decline".' } };
    }
    const nowMs = deps.now ? deps.now() : Date.now();
    const [planData, orders, products] = await Promise.all([
      deps.getShippingPlanSnapshot ? deps.getShippingPlanSnapshot().catch(() => null) : Promise.resolve(null),
      deps.listOrders(new Date(nowMs - 30 * 86400000).toISOString()).catch(() => []),
      deps.listProducts().catch(() => []),
    ]);
    const summary = summarizeShippingPlans({
      snapshot: planData?.snapshot || null,
      orders,
      products,
      dailyLabelCap: planData?.dailyLabelCap ?? null,
      spentToday: planData?.spentToday ?? 0,
    });
    return {
      result: {
        ok: true,
        ...summary,
      },
      links: [
        { label: "Open Buddy Live", path: "/buddy-live" },
        { label: "Open Orders", path: "/orders" },
      ],
    };
  }
  if (name === "propose_shipping_label") {
    if (!deps.getShippingPlanSnapshot) {
      return {
        result: { error: "Shipping label plans are only available to the workspace owner right now." },
        links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
      };
    }
    const planId = String(a.planId || a.id || "").trim();
    const orderId = String(a.orderId || a.marketplaceOrderId || "").trim();
    if (!planId && !orderId) {
      return { result: { error: "Give planId or orderId from shipping_plan first." } };
    }
    const planData = await deps.getShippingPlanSnapshot();
    const summary = summarizeShippingPlans({
      snapshot: planData?.snapshot || null,
      dailyLabelCap: planData?.dailyLabelCap ?? null,
      spentToday: planData?.spentToday ?? 0,
    });
    const match = summary.plans.find(
      (p: any) =>
        (planId && String(p.id || "") === planId) ||
        (orderId && String(p.marketplaceOrderId || "") === orderId),
    );
    if (!match) {
      return { result: { error: "No matching shipping plan found for today. Check shipping_plan first." } };
    }
    if (match.state !== "pending") {
      return { result: { error: `That shipping plan is already ${match.state}. Nothing was bought.` } };
    }
    if (match.estimated || !match.rateId) {
      return {
        result: {
          error: "That plan is an estimate from past eBay labels, not a buyable Shippo rate. Connect Shippo to buy labels.",
        },
      };
    }
    const cost = Number(match.labelCost);
    if (
      summary.dailyLabelCap != null &&
      Number.isFinite(cost) &&
      summary.spentToday + cost > summary.dailyLabelCap
    ) {
      return {
        result: {
          error: `Buying this $${cost.toFixed(2)} label would pass today's $${summary.dailyLabelCap.toFixed(2)} daily label cap (already spent $${summary.spentToday.toFixed(2)}). Raise the cap with set_label_cap first if you want to buy it.`,
        },
      };
    }
    const carrierLabel = [match.carrier, match.rateService].filter(Boolean).join(" ") || "Shippo label";
    const costText = Number.isFinite(cost) ? `$${cost.toFixed(2)}` : "the quoted rate";
    return {
      result: {
        ok: true,
        planId: match.id,
        marketplaceOrderId: match.marketplaceOrderId,
        carrier: carrierLabel,
        labelCost: Number.isFinite(cost) ? cost : null,
        note: "Confirm card shown to Josh. No label has been bought yet.",
      },
      action: {
        type: "shipping_decision",
        id: String(match.id),
        decision: "approve",
        marketplaceOrderId: match.marketplaceOrderId,
        carrier: carrierLabel,
        labelCost: Number.isFinite(cost) ? cost : null,
        summary: `Buy ${carrierLabel} shipping label for order ${match.marketplaceOrderId || match.id} at ${costText} via Shippo and upload tracking to eBay.`,
      },
      links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
    };
  }
  if (name === "ebay_sold_link") {
    let query = String(a.query || "").trim();
    let sourceLabel = "search";
    let matchedSku: string | null = null;
    let matchedIntakeId: string | null = null;
    let liveEbayUrl: string | null = null;
    let savedGradeLinks: Array<{ label: string; soldUrl: string; priceChartingUrl?: string | null }> = [];
    let cardInfo: any = a.card && typeof a.card === "object" ? a.card : null;

    if (!query && a.sku) {
      const sku = String(a.sku).trim();
      const product: any = (await deps.listProducts()).find((p) => p.sku === sku) || null;
      if (!product) return { result: { error: `No saved item with SKU "${sku}". Search inventory first.` } };
      query = String(product.title || product.sku || "").trim();
      sourceLabel = "stock";
      matchedSku = product.sku;
      if (product.ebay_listing_id && /^\d{6,20}$/.test(String(product.ebay_listing_id))) {
        liveEbayUrl = `https://www.ebay.com/itm/${String(product.ebay_listing_id)}`;
      }
    } else if (!query && (a.intakeId || a.id)) {
      const id = String(a.intakeId || a.id).trim();
      if (!deps.listLoungeItems) return { result: { error: "The Buddy Lounge is not available right now." } };
      const item = (await deps.listLoungeItems()).find((entry) => entry.id === id) || null;
      if (!item) return { result: { error: "No such Lounge draft. Search the Lounge first." } };
      query = String(item.draft?.title || item.sku || "").trim();
      sourceLabel = "lounge";
      matchedIntakeId = item.id;
      if (item.ebayListing?.url) liveEbayUrl = item.ebayListing.url;
      else if (item.ebayListing?.id) liveEbayUrl = `https://www.ebay.com/itm/${item.ebayListing.id}`;
      if (!cardInfo && item.draft?.card && typeof item.draft.card === "object") {
        cardInfo = item.draft.card;
      }
      if (Array.isArray(item.price?.grades)) {
        savedGradeLinks = item.price.grades
          .filter((g: any) => g && g.sold)
          .map((g: any) => ({
            label: String(g.label || "Grade"),
            soldUrl: String(g.sold),
            priceChartingUrl: g.priceCharting ? String(g.priceCharting) : null,
          }));
      }
    }

    const gradeLinks = savedGradeLinks.length ? savedGradeLinks : buildCardGradeSoldLinks(cardInfo);
    if (!query && gradeLinks.length && gradeLinks[0].soldUrl) {
      query = String((gradeLinks[0] as any).query || [cardInfo?.year, cardInfo?.set, cardInfo?.player, cardInfo?.cardNumber].filter(Boolean).join(" ")).trim();
      sourceLabel = "card";
    }
    const soldUrl = buildEbaySoldLink(query);
    if (!soldUrl) {
      return { result: { error: "Give a query, stock sku, Lounge intakeId, or card details to build the eBay sold link." } };
    }
    return {
      result: {
        ok: true,
        source: sourceLabel,
        query: query.slice(0, 80),
        sku: matchedSku,
        intakeId: matchedIntakeId,
        soldUrl,
        searchUrl: buildEbaySearchLink(query),
        priceChartingUrl: cardInfo ? buildPriceChartingLink(query) : null,
        liveEbayUrl,
        gradeLinks: gradeLinks.length ? gradeLinks : undefined,
        note: "Opens eBay's Sold & Completed filter so you can check real sold prices yourself. No price was set.",
      },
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
