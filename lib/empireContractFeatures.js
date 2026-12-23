// Preserved newer branch Empire OS stock/book feature module.
// The Empire OS module contract for Boss Listers. Empire OS (the hub) calls:
//   GET  /empire/health        no key: is Boss Listers up and set up? (no data, no secrets)
//   POST /empire/event         an Empire OS event; accepted and kept in memory
//   GET  /empire/listings      stock list summary by stage + the newest items
//   GET  /empire/money         read-only money summary from the shared cached orders/profit pipeline
//   GET  /empire/card-orders   read-only trading-card order lines from saved product categories
//   GET  /empire/platforms     which selling sites have credentials set (names only, no probing)
//   POST /empire/stock/add     add an item to the in-house stock list as an UNLISTED draft
//                              ("dryRun": true only checks it). Nothing is ever posted to a selling site.
//   POST /empire/books/draft   an Orchestra book Josh approved becomes a DRAFT listing package in the stock list:
//                              title, description, price (default $4.99 ebook), keywords, cover and targets.
//                              Same rules as stock/add: unlisted, unapproved, nothing posted; Josh says yes on his phone.
// next.config.js rewrites /empire/* to pages/api/empire/*. Every route except health needs the
// shared key: header X-Empire-Key must equal EMPIRE_SHARED_KEY. Without that variable the
// routes answer 503 (fail closed). Data is read for the platform owner's tenant only.
// Pure logic with injected dependencies, so it can be tested without a server or database.

const crypto = require("crypto");
const { STAGES, stockStage, missingForApproval, newItemRow, summarize } = require("./stockList");

const MODULE_ID = "bosslisters";
const CONTRACT_VERSION = 1;
const STARTED_AT = Date.now();
const MAX_EVENTS = 50;
const EMPIRE_ROUTES = ["/empire/health", "/empire/event", "/empire/listings", "/empire/sales", "/empire/money", "/empire/card-orders", "/empire/card-brain", "/empire/platforms", "/empire/stock/add", "/empire/books/draft", "/empire/mission"];

// Selling sites and the env variables each one needs (same lists as lib/channels/apiConnectors.js).
const PLATFORM_ENV = {
  ebay: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_REFRESH_TOKEN", "EBAY_ENVIRONMENT"],
  etsy: ["ETSY_KEYSTRING", "ETSY_SHARED_SECRET", "ETSY_REDIRECT_URI"],
  facebook: ["FB_ACCESS_TOKEN", "FB_PAGE_ID"],
  instagram: ["IG_ACCESS_TOKEN", "IG_APP_ID"],
  bonanza: ["BONANZA_DEV_ID", "BONANZA_CERT_ID", "BONANZA_ACCESS_TOKEN"],
  shopify: ["SHOPIFY_STORE_URL", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"],
  woocommerce: ["WOOCOMMERCE_STORE_URL", "WOOCOMMERCE_CONSUMER_KEY", "WOOCOMMERCE_CONSUMER_SECRET"],
  amazon: ["AMAZON_CLIENT_ID", "AMAZON_CLIENT_SECRET"],
  tiktok_shop: ["TIKTOK_SHOP_APP_KEY", "TIKTOK_SHOP_APP_SECRET"],
};

const events = [];

const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest();

/**
 * Checks the X-Empire-Key header against EMPIRE_SHARED_KEY (constant-time).
 * @returns {{ ok: true } | { ok: false, status: number, error: string }}
 */
function checkEmpireKey(headers, env = process.env) {
  const expected = String(env.EMPIRE_SHARED_KEY || "").trim();
  if (!expected) return { ok: false, status: 503, error: "Empire OS access is off: set EMPIRE_SHARED_KEY in Boss Listers" };
  const raw = headers && (headers["x-empire-key"] ?? headers["X-Empire-Key"]);
  const given = Array.isArray(raw) ? raw[0] : raw;
  if (!given) return { ok: false, status: 401, error: "Missing X-Empire-Key header" };
  if (!crypto.timingSafeEqual(sha256(given), sha256(expected))) return { ok: false, status: 401, error: "Wrong X-Empire-Key" };
  return { ok: true };
}

/** The tenant Empire OS works for: the platform owner (Josh). */
function ownerTenantId(env = process.env, config = safeConfig()) {
  return String(env.PLATFORM_OWNER_TENANT_ID || config.ownerTenantId || "").trim() || null;
}

function safeConfig() {
  try {
    return require("../config/inventory-sync.json");
  } catch {
    return {};
  }
}

/** Health report in the Empire OS shape. Says what is set up, never any values. */
function buildHealth({ env = process.env, dataDirWritable = true, now = new Date() } = {}) {
  const checks = {
    dataDirWritable,
    supabaseConfigured: Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY),
    empireKeyConfigured: Boolean(String(env.EMPIRE_SHARED_KEY || "").trim()),
    ownerTenantConfigured: Boolean(ownerTenantId(env)),
  };
  const problems = [];
  if (!checks.dataDirWritable) problems.push("the data folder is not writable");
  if (!checks.supabaseConfigured) problems.push("Supabase is not configured, so listings cannot be read");
  if (!checks.empireKeyConfigured) problems.push("EMPIRE_SHARED_KEY is not set, so Empire OS can only see this health check");
  const status = !checks.dataDirWritable ? "unhealthy" : problems.length ? "degraded" : "healthy";
  return {
    status,
    details: {
      module: MODULE_ID,
      app: "Boss Listers",
      contract: CONTRACT_VERSION,
      uptimeSeconds: Math.round((now.getTime() - STARTED_AT) / 1000),
      checks,
      problems,
      routes: EMPIRE_ROUTES,
      eventsReceived: events.length,
    },
    checkedAt: now.toISOString(),
  };
}

// ---- book drafts (Orchestra "approved book" -> a draft listing package) --------------------------------------------
const BOOK_DEFAULT_PRICE = 4.99;
const BOOK_TARGETS = ["store", "kdp", "d2d", "etsy", "payhip", "gumroad", "ingramspark"];
const BOOK_TARGET_DEFAULT = ["store", "kdp", "d2d", "etsy"];
const clean = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
// Same photo rule as the Stock page (pages/api/stock.js): a data URL, jpeg/png/webp, 8 MB at most.
const COVER_RULE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const COVER_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** @returns {{ ok: true, buffer: Buffer, type: string, ext: string } | { ok: false, error: string } | null} null when no cover was sent */
function parseCover(dataUrl) {
  if (dataUrl === undefined || dataUrl === null || dataUrl === "") return null;
  const m = COVER_RULE.exec(String(dataUrl));
  if (!m) return { ok: false, error: "cover_data_url must be a jpeg, png or webp data URL" };
  const buffer = Buffer.from(m[2], "base64");
  if (!buffer.length || buffer.length > MAX_COVER_BYTES) return { ok: false, error: "The cover is empty or too large (8 MB at most)" };
  return { ok: true, buffer, type: m[1], ext: COVER_EXT[m[1]] };
}

/** Turns what Orchestra sends into a normalised book package. Pure; never trusts the input. */
function bookPackage(input) {
  const body = input && typeof input === "object" ? input : {};
  const price = body.price === undefined || body.price === null || body.price === "" ? BOOK_DEFAULT_PRICE : Number(body.price);
  const keywords = (Array.isArray(body.keywords) ? body.keywords : []).map((k) => clean(k, 60)).filter(Boolean).slice(0, 7);
  const wanted = (Array.isArray(body.targets) && body.targets.length ? body.targets : BOOK_TARGET_DEFAULT).map((x) => clean(x, 20).toLowerCase());
  const targets = [...new Set(wanted.filter((x) => BOOK_TARGETS.includes(x)))];
  const coverUrl = /^https:\/\/[^\s]+$/i.test(String(body.cover_url || "")) ? String(body.cover_url).slice(0, 500) : null;
  return {
    title: clean(body.title, 200),
    subtitle: clean(body.subtitle, 160),
    author: clean(body.author, 120),
    description: String(body.description ?? "").trim().slice(0, 4000),
    price,
    keywords,
    targets,
    coverUrl,
    coverName: clean(body.cover_file, 200),
    bookId: clean(body.book_id, 60),
    format: clean(body.format || "ebook", 20),
  };
}

/** The package as readable text, kept in the draft's description so nothing needs a new database column. */
function bookDraftText(pk) {
  const lines = [pk.description, "", "--- BOOK DRAFT PACKAGE (from Orchestra; waiting for Josh's yes, nothing is posted) ---"];
  if (pk.subtitle) lines.push(`Subtitle: ${pk.subtitle}`);
  if (pk.author) lines.push(`Author: ${pk.author}`);
  lines.push(`Format: ${pk.format}`, `Price: $${pk.price.toFixed(2)}`);
  lines.push(`Keywords: ${pk.keywords.join(", ") || "(none)"}`);
  lines.push(`Targets: ${pk.targets.join(", ") || "(none)"}`);
  lines.push(`Cover: ${pk.coverUrl || pk.coverName || "(none yet)"}`);
  if (pk.bookId) lines.push(`Orchestra book: ${pk.bookId}`);
  return lines.join("\n").trim().slice(0, 7000);
}

/**
 * Saves an approved Orchestra book as an UNLISTED draft in the owner's stock list (status "draft", published false,
 * not approved), exactly like stock/add. It waits in the stock list for Josh's yes. dryRun only checks it.
 */
async function addBookDraft({ tenantId, input, insertStockItem, uploadImage, now = Date.now() }) {
  const pk = bookPackage(input);
  if (!pk.title) return { status: 400, body: { ok: false, error: "Give the book a title" } };
  if (!Number.isFinite(pk.price) || pk.price < 0) return { status: 400, body: { ok: false, error: "The price must be a number, 0 or more" } };
  if (!pk.targets.length) return { status: 400, body: { ok: false, error: `targets must include one of: ${BOOK_TARGETS.join(", ")}` } };
  const made = newItemRow({ title: pk.title, description: bookDraftText(pk), price: pk.price, quantity: 1, condition: "New (digital book)", location: "Digital" }, { tenantId, now });
  if (!made.ok) return { status: 400, body: { ok: false, error: made.error } };
  made.row.image_url = pk.coverUrl;
  // A cover sent as a data URL is checked now and, on a real save, uploaded with the Stock page's own photo storage
  // (lib/supabaseStorage.uploadPublicImage: the public product-photos bucket). No new table or column.
  const cover = parseCover(input && input.cover_data_url);
  if (cover && !cover.ok) return { status: 400, body: { ok: false, error: cover.error } };
  const dry = Boolean(input && input.dryRun === true);
  let coverUploaded = false, coverError = null;
  if (cover && !dry) {
    if (typeof uploadImage !== "function") coverError = "cover upload is not available";
    else {
      try {
        made.row.image_url = await uploadImage(cover.buffer, `${made.row.sku}-cover.${cover.ext}`, cover.type);
        coverUploaded = true;
      } catch (err) {
        coverError = "the cover could not be uploaded";   // the draft is still saved; never echo a storage error
      }
    }
  }
  pk.coverUrl = made.row.image_url || pk.coverUrl;
  made.row.description = bookDraftText(pk);
  const summary = { title: pk.title, price: pk.price, keywords: pk.keywords, targets: pk.targets, cover: pk.coverUrl || pk.coverName || null, coverUploaded, coverError, coverReceived: Boolean(cover && cover.ok), stage: stockStage(made.row), missing: missingForApproval(made.row) };
  if (dry) {
    return { status: 200, body: { ok: true, dryRun: true, wouldCreate: summary, note: "Checked only. Nothing was saved." } };
  }
  const saved = await insertStockItem(made.row);
  const { tenant_id, ...item } = saved || made.row;
  return {
    status: 201,
    body: {
      ok: true,
      dryRun: false,
      item: { sku: item.sku, title: item.title, price: item.price, status: item.status, published: item.published, stage: stockStage(saved || made.row) },
      package: summary,
      note: "Saved to your stock list as an unlisted draft. Nothing was posted to any selling site. It waits for Josh's yes.",
    },
  };
}

/** Accepts an Empire OS event. Kept in memory (last 50); nothing is posted anywhere. */
function acceptEvent(input, now = new Date()) {
  const e = input && typeof input === "object" ? input : {};
  if (typeof e.topic !== "string" || !e.topic.trim()) return { status: 400, body: { accepted: false, error: "topic is required" } };
  const event = {
    topic: e.topic.trim().slice(0, 120),
    source: typeof e.source === "string" ? e.source.slice(0, 120) : null,
    correlationId: typeof e.correlationId === "string" ? e.correlationId.slice(0, 120) : null,
    receivedAt: now.toISOString(),
  };
  events.unshift(event);
  events.length = Math.min(events.length, MAX_EVENTS);
  return { status: 202, body: { accepted: true, topic: event.topic } };
}

const recentEvents = () => events.slice();

const LISTING_FIELDS = ["sku", "title", "price", "quantity", "condition", "status", "source", "published", "image_url", "updated_at"];
const pick = (p) => Object.fromEntries(LISTING_FIELDS.map((k) => [k, p[k] ?? null]));

/** Stock list summary by stage plus the newest items, for the Empire OS panel. */
async function listingsReport({ tenantId, listStock, digitalSkus = [], limit = 10, offset = 0, stage = null }) {
  const products = await listStock(tenantId);
  const n = Math.max(1, Math.min(100, Number(limit) || 10));
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  const withStage = products.map((p) => ({ ...pick(p), stage: stockStage(p), missing: missingForApproval(p) }));
  const filtered = stage ? withStage.filter((p) => p.stage === stage) : withStage;
  return {
    ok: true,
    total: products.length,
    stages: STAGES,
    summary: summarize(products, { digitalSkus }),
    offset: from,
    matching: filtered.length,
    items: filtered.slice(from, from + n),
  };
}

/** Which selling sites have their credentials set. Names only; no values, no live calls. */
function platformsReport(env = process.env) {
  return {
    ok: true,
    probed: false,
    note: "Credentials present or not. Boss Listers did not call any selling site.",
    platforms: Object.entries(PLATFORM_ENV).map(([marketplace, names]) => {
      const missing = names.filter((n) => !env[n]);
      return { marketplace, credsPresent: missing.length === 0, missing };
    }),
  };
}

/**
 * Adds one item to the in-house stock list as an unlisted draft (status "draft", not published),
 * exactly like the Stock page's Add form. dryRun only checks it.
 */
async function addStockItem({ tenantId, input, insertStockItem, now = Date.now() }) {
  const body = input && typeof input === "object" ? input : {};
  const made = newItemRow(body, { tenantId, now });
  if (!made.ok) return { status: 400, body: { ok: false, error: made.error } };
  const preview = { ...made.row };
  delete preview.tenant_id;
  if (body.dryRun === true) {
    return { status: 200, body: { ok: true, dryRun: true, wouldCreate: { ...preview, stage: stockStage(made.row) }, note: "Checked only. Nothing was saved." } };
  }
  const saved = await insertStockItem(made.row);
  const item = saved ? pick(saved) : pick(preview);
  return {
    status: 201,
    body: {
      ok: true,
      dryRun: false,
      item: { ...item, stage: stockStage(saved || made.row), missing: missingForApproval(saved || made.row) },
      note: "Saved to your stock list as an unlisted draft. Nothing was posted to any selling site.",
    },
  };
}

module.exports = {
  MODULE_ID,
  CONTRACT_VERSION,
  EMPIRE_ROUTES,
  PLATFORM_ENV,
  checkEmpireKey,
  ownerTenantId,
  buildHealth,
  acceptEvent,
  recentEvents,
  listingsReport,
  platformsReport,
  addStockItem,
  addBookDraft,
  parseCover,
  bookPackage,
  BOOK_DEFAULT_PRICE,
  BOOK_TARGETS,
};
