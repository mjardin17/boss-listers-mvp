// lib/whatnotSync.js
// Keeps Whatnot in step with eBay, which is the master list of stock.
//  - an eBay item not yet on Whatnot is created there at the eBay price and quantity
//  - an item already on Whatnot gets its quantity set to the eBay quantity
//  - an item no longer live on eBay gets quantity 0 on Whatnot
// Nothing is guessed: an item whose Whatnot category or package weight can't be
// worked out from the real eBay listing is skipped and reported.
const fs = require("fs");
const path = require("path");
const { EbayInventoryFetcher, upgradeEbayImageUrl } = require("./ebayInventoryFetcher");
const { WhatnotConnector } = require("./channels/WhatnotConnector");
const { findBlockedListing } = require("./listingGuards");
const { LookupIncompleteError } = require("./channels/createGuard");
const { defaultWeightFor, categoryIdForTopLevel } = require("./whatnotWeightDefaults");

const STATE_FILE = path.join(__dirname, "..", "data", "whatnot-sync-state.json");
// Whatnot order ids the 15-minute inventory sync has already counted, so a sale is never counted twice.
const ORDERS_STATE_FILE = path.join(__dirname, "..", "data", "whatnot-orders-state.json");
const PRODUCT_PAGE_LIMIT = 40; // up to 2,000 Whatnot products scanned before failing lookup
const TAXONOMY_FILE = path.join(__dirname, "..", "data", "whatnot-taxonomy.json");

// Loaded once per process from data/whatnot-taxonomy.json. Every category id in
// CATEGORY_RULES and FALLBACK_BY_TOP_LEVEL must exist here.
let TAXONOMY = null;
function loadTaxonomy() {
  if (TAXONOMY) return TAXONOMY;
  try {
    TAXONOMY = JSON.parse(fs.readFileSync(TAXONOMY_FILE, "utf8"));
  } catch {
    TAXONOMY = { categories: [], categoryIdSet: [] };
  }
  return TAXONOMY;
}
function categoryIdExists(id) {
  // data/ is gitignored, so build the id list from the categories themselves
  // instead of relying on a precomputed categoryIdSet that may not exist.
  const tax = loadTaxonomy();
  const ids = Array.isArray(tax.categoryIdSet) && tax.categoryIdSet.length
    ? tax.categoryIdSet
    : (tax.categories || []).map((c) => c.id);
  return ids.some((x) => String(x) === String(id));
}

// First match wins. Each rule tests the eBay title plus eBay category path.
// JOB-WHATNOT-SKIPS specific rules go FIRST so they take precedence over broader rules.
const CATEGORY_RULES = [
  // Home & Garden > School Supplies > Notebooks & Binders -> Other Home & Garden [629]
  [/notebook|binder|school supply/i, /school supplies/i, "629"],
  // Sporting Goods > Golf > Golf Clubs & Equipment > Golf Clubs -> Golf Clubs [1180]
  [/golf club/i, /golf clubs|golf/i, "1180"],
  // Health & Beauty > Oral Care > Mouthwash -> Other Beauty [620]
  [/mouthwash/i, /oral care/i, "620"],
  // Home & Garden > Kitchen, Dining & Bar > Bar Tools & Accessories > Flasks -> Kitchen & Dining [624]
  [/flask/i, /bar tools|bar accessories/i, "624"],
  // Collectibles > Disneyana > Contemporary > Figurines > Other Contemp Disney Figurines -> Other Disneyana [310]
  [/disney figurine|disneyana/i, /disneyana|contemporary|figurine/i, "310"],
  // Health & Beauty > Oral Care > Standard Toothbrushes -> Other Beauty [620]
  [/toothbrush/i, /oral care/i, "620"],
  // Health & Beauty > Health Care > Feminine Care > Other Feminine Care -> Other Beauty [620]
  [/feminine care|feminine hygiene/i, /health care/i, "620"],
  [/transformers?/i, "385"],
  [/\b(tmnt|ninja turtles?)\b/i, "381"],
  [/star wars|mandalorian|darth vader/i, "383"],
  [/\bmarvel\b|avengers|spider-?man|captain america/i, "380"],
  [/\bwwe\b|wrestling/i, "382"],
  [/action figure/i, "390"],
  [/pok[eé]mon/i, "2"],
  [/football|nfl/i, "590"],
  [/baseball|mlb/i, "586"],
  [/basketball|nba/i, "593"],
  [/hockey|nhl/i, /card/i, "599"],
  [/sports trading cards/i, "139"],
  [/hello kitty|sanrio|kawaii/i, "314"],
  [/athletic shoes|sneakers?/i, "49"],
  [/curling iron|hair (care & )?styling|styling (gel|products)|pomade/i, "620"],
  [/hot wheels|matchbox|diecast|die-cast|jada|monster trucks?/i, "635"],
  [/plush|squishmallow/i, "640"],
  [/funko/i, "631"],
  [/lego/i, "634"],
  [/snow ?globe|halloween|christmas decor|home decor|holiday & seasonal|ornaments?/i, "626"],
  [/snack|candy|granola|warheads|bites/i, "621"],
  [/shampoo|conditioner|serum|lotion|body (mist|scrub|butter|spray)|toner|sunscreen|makeup|cleansing|skin|foot cream|soap|sponges|wipes|scalp/i, "618"],
  [/batter(y|ies)|charger|portable battery/i, "264"],
  [/\bebook\b|information products/i, null],
  [/toys?|figure|nerf|blaster|bluey|peanuts|playset/i, "150"],
];

function categoryFor(title, ebayCategory) {
  const text = `${title} ${ebayCategory || ""}`;
  for (const rule of CATEGORY_RULES) {
    const id = rule[rule.length - 1];
    const tests = rule.slice(0, -1);
    if (tests.every((re) => re.test(text))) return id;
  }
  // Generic fallback by eBay top-level category so future items do not skip.
  // Only ids that exist in data/whatnot-taxonomy.json are used.
  const topLevel = String(ebayCategory || "").split(">")[0]?.trim().toLowerCase();
  if (topLevel) {
    const fallback = categoryIdForTopLevel(topLevel);
    if (fallback && categoryIdExists(fallback)) return fallback;
  }
  return null;
}

const num = (n) => Number(n?.["#text"] ?? n) || 0;

/** Weight (ounces) and box size (inches) from an eBay item's ShippingPackageDetails. */
function packageOf(item) {
  const pkg = item?.ShippingPackageDetails || {};
  const ounces = num(pkg.WeightMajor) * 16 + num(pkg.WeightMinor);
  const dims = [num(pkg.PackageLength), num(pkg.PackageWidth), num(pkg.PackageDepth)];
  return {
    ounces: ounces > 0 ? ounces : null,
    dimensions: dims.every((d) => d > 0) ? { length: dims[0], width: dims[1], height: dims[2], unit: "inch" } : null,
  };
}

/** Plain text from an eBay HTML description so Whatnot never receives raw HTML markup. */
function stripHtml(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** Deduplicated full-size photo URLs from GetItem PictureDetails plus listing fallback. */
function photosOf(ebayItem, fullItem) {
  const raw = [
    ...[].concat(fullItem?.PictureDetails?.PictureURL || []),
    ...(Array.isArray(ebayItem?.imageUrls) ? ebayItem.imageUrls : []),
    ...(ebayItem?.imageUrl ? [ebayItem.imageUrl] : []),
  ];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const rawUrl = typeof entry === "string" ? entry : entry?.["#text"] || "";
    const url = upgradeEbayImageUrl(String(rawUrl).trim());
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= 10) break;
  }
  return out;
}

function skuForListing(item) {
  const raw = item?.sku || (item?.ebayListingId ? `ebay-${item.ebayListingId}` : "");
  return String(raw || "").trim();
}

function ebaySkuForListing(item) {
  return item?.ebayListingId ? `ebay-${String(item.ebayListingId).trim()}` : null;
}

function expandEbayListings(listings = []) {
  // A group listing arrives as ONE row carrying its choices; expand it so every choice keeps
  // its own key and count here — otherwise a member's Whatnot entry would look "off eBay"
  // (its key never appears in the list) and be zeroed by mistake.
  return (Array.isArray(listings) ? listings : []).flatMap((it) => {
    if (!Array.isArray(it?.variations) || !it.variations.length) return [it];
    return it.variations.map((v) => ({
      ...it,
      sku: v.sku || it.sku,
      quantity: Math.max(0, Number(v.quantity) || 0),
      price: v.price != null ? v.price : it.price,
      title: v.choice ? `${it.title} (${v.choice})`.slice(0, 80) : it.title,
      variationOf: it.ebayListingId,
    }));
  });
}

function loadState(statePath = STATE_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return {
      ...parsed,
      items: parsed && typeof parsed.items === "object" && parsed.items ? parsed.items : {},
      skipped: Array.isArray(parsed?.skipped) ? parsed.skipped : [],
    };
  } catch {
    return { items: {}, skipped: [] };
  }
}
function saveState(state, statePath = STATE_FILE) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

async function getEbayItem(fetcher, token, itemId) {
  const body = `<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>${itemId}</ItemID><DetailLevel>ReturnAll</DetailLevel></GetItemRequest>`;
  const res = await fetch(fetcher.tradingApiUrl, {
    method: "POST",
    headers: { "Content-Type": "text/xml", "X-EBAY-API-SITEID": "0", "X-EBAY-API-COMPATIBILITY-LEVEL": "1155", "X-EBAY-API-CALL-NAME": "GetItem", "X-EBAY-API-IAF-TOKEN": token },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  const reply = fetcher.xmlParser.parse(await res.text()).GetItemResponse;
  return Array.isArray(reply?.Item) ? reply.Item[0] : reply?.Item || null;
}

/**
 * Loads the seller's Whatnot product index once per sync run (paginated GET /products).
 * Throws if any page fails or if more pages exist past maxPages — never returns a partial
 * index, because a partial index could cause a duplicate create.
 */
async function loadWhatnotCatalogIndex(whatnot, { maxPages = PRODUCT_PAGE_LIMIT } = {}) {
  const byExternalId = new Map();
  const products = [];
  let cursor = null;
  for (let i = 0; i < maxPages; i++) {
    const page = await whatnot.request("GET", `/products?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { ok: [200], step: "list_products" });
    const rows = Array.isArray(page.json?.data) ? page.json.data : [];
    for (const p of rows) {
      products.push(p);
      if (p?.external_id) byExternalId.set(String(p.external_id), p);
    }
    cursor = page.json?.next_cursor || null;
    if (!cursor) return { byExternalId, products };
  }
  throw new LookupIncompleteError(
    "Whatnot has more products than the lookup cap reads, so it cannot confirm a SKU is new. Nothing was created.",
    { platform: "whatnot" },
  );
}

/**
 * Looks up a product on Whatnot by SKU (external_id, e.g. ebay-<itemId>).
 * Returns:
 *   { status: "found", product }   -> already exists on Whatnot; never create a duplicate
 *   { status: "not_found" }        -> confirmed absent; safe to create
 *   { status: "failed", error }    -> lookup could not finish; skip and retry next run
 */
async function lookupWhatnotBySku(whatnot, sku, { catalogIndex = null, altSkus = [], maxPages = PRODUCT_PAGE_LIMIT } = {}) {
  const keys = [sku, ...altSkus].map((k) => String(k || "").trim()).filter(Boolean);
  if (!keys.length) return { status: "failed", error: "missing SKU for Whatnot lookup" };
  try {
    const index = catalogIndex || (await loadWhatnotCatalogIndex(whatnot, { maxPages }));
    for (const k of keys) {
      const hit = index.byExternalId.get(k);
      if (hit) return { status: "found", product: hit };
    }
    return { status: "not_found" };
  } catch (err) {
    return { status: "failed", error: String(err?.message || err).slice(0, 200) };
  }
}

async function setQuantity(whatnot, productId, quantity) {
  const page = await whatnot.request("GET", `/products/${productId}/variants?limit=50`, { ok: [200], step: "list_variants" });
  const variants = Array.isArray(page.json?.data) ? page.json.data : [];
  if (!variants.length) throw new Error("no variants on Whatnot product");
  await whatnot.syncInventory(variants.map((v) => ({ variant_id: v.id, quantity })));
}

/**
 * Create-new-items step for Whatnot (reused by both runWhatnotSync and the 15-minute
 * scheduled inventory sync).
 *
 * Rules:
 *  - Every live eBay item not yet on Whatnot is created as a Buy It Now stock listing
 *    (reserve_for_live: false, no show_ids — nothing goes live or into a show).
 *  - Before creating, looks the item up on Whatnot by SKU (ebay-<itemId>).
 *    "found" adopts the existing Whatnot product into state (never duplicates);
 *    "not_found" creates; "failed" skips and retries next run.
 *  - Saves data/whatnot-sync-state.json immediately after every real create (only with a
 *    returned Whatnot product id).
 *  - Items that can't be created (unknown category, missing weight, no photo, etc.) are
 *    recorded with their reason in syncState.skipped so Buddy / Needs Josh surfaces them.
 *  - Base Set 2 Charizard 4/130 is hard-blocked via lib/listingGuards.js.
 */
async function createMissingWhatnotItems({
  whatnot,
  syncState,
  listings = [],
  getItem,
  blocked = null,
  digitalSkus = [],
  live = true,
  limit = Infinity,
  only = null,
  saveSync = () => {},
  logChange = () => {},
  now = new Date(),
  catalogIndex = null,
}) {
  const expanded = expandEbayListings(listings).filter((i) => !only || i.sku === only || String(i.ebayListingId) === only);
  const result = {
    ebayLive: expanded.length,
    alreadyOnWhatnot: 0,
    adopted: [],
    created: [],
    skipped: [],
    failed: [],
  };
  if (blocked) {
    result.failed.push({ reason: `Whatnot creates skipped: eBay read looked bad (${blocked})` });
    return result;
  }

  syncState.items = syncState.items || {};
  const digitalSet = new Set((digitalSkus || []).map((s) => String(s)));
  const candidates = [];

  for (const it of expanded) {
    const key = skuForListing(it);
    if (!key) {
      result.skipped.push({ sku: String(it?.ebayListingId || "unknown"), title: String(it?.title || ""), reason: "missing SKU and eBay item id" });
      continue;
    }
    if (findBlockedListing(it)) {
      result.skipped.push({ sku: key, title: "Restricted item", reason: "blocked by listing guard", blocked: true });
      continue;
    }
    if (syncState.items[key]?.productId) {
      result.alreadyOnWhatnot += 1;
      continue;
    }
    candidates.push({ it, key });
  }

  let index = catalogIndex;
  if (candidates.length && !index) {
    try {
      index = await loadWhatnotCatalogIndex(whatnot);
    } catch (err) {
      result.failed.push({ reason: `Whatnot lookup failed: ${String(err?.message || err).slice(0, 200)}` });
      return result;
    }
  }

  let createdCount = 0;
  for (const { it, key } of candidates) {
    const ebaySku = ebaySkuForListing(it);
    const altSkus = ebaySku && ebaySku !== key ? [ebaySku] : [];
    const lookup = await lookupWhatnotBySku(whatnot, key, { catalogIndex: index, altSkus });
    if (lookup.status === "failed") {
      result.failed.push({ sku: key, title: it.title, reason: `Whatnot lookup failed: ${lookup.error}` });
      continue;
    }
    if (lookup.status === "found") {
      const existingId = lookup.product?.id ? String(lookup.product.id) : null;
      result.alreadyOnWhatnot += 1;
      if (existingId) {
        if (live) {
          syncState.items[key] = {
            productId: existingId,
            quantity: Math.max(0, Number(it.quantity) || 0),
            url: lookup.product.url || null,
            createdAt: lookup.product.created_at || now.toISOString(),
            adoptedAt: now.toISOString(),
          };
          saveSync(syncState);
        }
        result.adopted.push({ sku: key, productId: existingId, title: it.title });
        logChange({ whatnot: "adopted", sku: key, product: existingId, title: it.title });
      }
      continue;
    }

    if (digitalSet.has(key)) {
      result.skipped.push({ sku: key, title: it.title, reason: "digital item — not listed on Whatnot" });
      continue;
    }
    if (createdCount >= limit) continue;

    let full = null;
    try {
      full = getItem ? await getItem(it.ebayListingId, it) : null;
    } catch (err) {
      result.failed.push({ sku: key, title: it.title, reason: `eBay GetItem failed: ${String(err?.message || err).slice(0, 200)}` });
      continue;
    }

    const title = String(full?.Title || it.title || "").trim().slice(0, 80);
    const rawDescription = full?.Description || it.description || "";
    if (findBlockedListing({ ...it, title, description: rawDescription })) {
      result.skipped.push({ sku: key, title: "Restricted item", reason: "blocked by listing guard", blocked: true });
      continue;
    }

    const ebayCategory = full?.PrimaryCategory?.CategoryName || "";
    const categoryId = categoryFor(title, ebayCategory);
    const pkg = packageOf(full);
    const photos = photosOf(it, full);
    const price = Number(it.price);
    const qty = Math.max(0, Number(it.quantity) || 0);

    if (!title) {
      result.skipped.push({ sku: key, title: "(no title)", reason: "no title on the eBay listing" });
      continue;
    }
    if (!categoryId) {
      result.skipped.push({ sku: key, title, reason: `no Whatnot category for "${ebayCategory || "unknown category"}"` });
      continue;
    }
    let weightEstimated = false;
    if (!pkg.ounces) {
      // Do not guess silently: use a per-category default weight from a settings
      // file Joshua can edit, and flag the item "weight estimated" so he can correct it.
      pkg.ounces = defaultWeightFor(categoryId);
      weightEstimated = true;
    }
    if (!photos.length) {
      result.skipped.push({ sku: key, title, reason: "no photo on the eBay listing" });
      continue;
    }
    if (!(price > 0) || qty < 1) {
      result.skipped.push({ sku: key, title, reason: "no price or quantity on eBay" });
      continue;
    }

    const description = (stripHtml(rawDescription) || title).slice(0, 2000);
    const product = {
      title,
      description,
      category_id: categoryId,
      dimension_profile: {
        weight: { value: pkg.ounces, unit: "ounce" },
        ...(pkg.dimensions ? { dimensions: pkg.dimensions } : {}),
      },
      price: Math.max(1, Math.round(price)), // Whatnot takes whole dollars only
      quantity: qty,
      sku: key,
      images: photos,
      transaction_type: "buy_it_now",
      reserve_for_live: false,
    };

    if (!live) {
      result.created.push({ sku: key, key, title, categoryId, ounces: pkg.ounces, weightEstimated, price: product.price, quantity: qty, photos: photos.length, dryRun: true });
      createdCount += 1;
      continue;
    }

    try {
      const res = await whatnot.createListing(product, { dryRun: false, confirm: "PUBLISH_LIVE" });
      const productId = res && res.listingId ? String(res.listingId) : null;
      if (!productId) {
        result.failed.push({ sku: key, title, reason: "Whatnot created a listing without returning a product id" });
        continue;
      }
      syncState.items[key] = {
        productId,
        quantity: qty,
        url: res.url || null,
        createdAt: now.toISOString(),
        ...(weightEstimated ? { weightEstimated: true } : {}),
      };
      saveSync(syncState);
      if (index?.byExternalId) index.byExternalId.set(key, { id: productId, external_id: key, url: res.url || null });
      result.created.push({ sku: key, key, title, productId, url: res.url || null, price: product.price, quantity: qty, categoryId });
      logChange({ whatnot: "created", sku: key, product: productId, title, price: product.price, quantity: qty, categoryId });
      createdCount += 1;
    } catch (err) {
      result.failed.push({ sku: key, title, reason: String(err?.message || err).slice(0, 200) });
    }
  }

  if (live) {
    // Only record non-blocked skipped items in state so Buddy / Needs Josh shows real blockers.
    syncState.skipped = result.skipped
      .filter((s) => !s.blocked)
      .map((s) => ({ sku: s.sku, title: s.title, reason: s.reason, at: now.toISOString() }));
    syncState.lastRun = now.toISOString();
    saveSync(syncState);
  }
  return result;
}

/**
 * Buddy / Needs Josh alert for eBay items that could not be created on Whatnot.
 * Returns [] when every live item was synced cleanly.
 */
function collectWhatnotSkipAlerts({ statePath = STATE_FILE, fsImpl = fs } = {}) {
  try {
    if (!fsImpl.existsSync(statePath)) return [];
    const state = JSON.parse(fsImpl.readFileSync(statePath, "utf8"));
    const skipped = Array.isArray(state?.skipped) ? state.skipped.filter((s) => s && !s.blocked && s.reason) : [];
    if (!skipped.length) return [];
    const lines = skipped.map((s) => `${s.sku}${s.title ? ` (${String(s.title).slice(0, 45)})` : ""}: ${s.reason}`);
    return [
      {
        id: "whatnot-skipped-items",
        kind: "setting",
        title: `Whatnot: ${skipped.length} eBay item${skipped.length === 1 ? "" : "s"} could not be created`,
        why: lines.join("; "),
        actionUrl: "/buddy-live",
        details: skipped,
      },
    ];
  } catch {
    return [];
  }
}

/**
 * @param {{ tenantId: string, live?: boolean, limit?: number, only?: string }} opts
 * live=false only reports what would happen.
 */
async function runWhatnotSync({ tenantId, live = false, limit = Infinity, only = null }) {
  const fetcher = new EbayInventoryFetcher();
  const whatnot = new WhatnotConnector();
  const state = loadState();
  const listed = await fetcher.fetchAllListings(tenantId, {});
  const rawList = listed.items || listed;
  const expanded = expandEbayListings(rawList);
  const ebayItems = expanded.filter((i) => !only || i.sku === only || String(i.ebayListingId) === only);
  const token = await fetcher.connector._getAccessToken(tenantId);
  const report = { created: [], updated: [], zeroed: [], skipped: [], failed: [] };
  const seen = new Set();

  for (const it of ebayItems) {
    const key = skuForListing(it);
    seen.add(key);
    const qty = Math.max(0, Number(it.quantity) || 0);
    const known = state.items[key];
    if (known?.productId && known.quantity !== qty) {
      try {
        if (live) { await setQuantity(whatnot, known.productId, qty); known.quantity = qty; }
        report.updated.push({ key, quantity: qty });
      } catch (err) {
        report.failed.push({ key, title: it.title, error: String(err.message).slice(0, 200) });
      }
    }
  }

  const created = await createMissingWhatnotItems({
    whatnot,
    syncState: state,
    listings: rawList,
    getItem: (itemId) => getEbayItem(fetcher, token, itemId),
    live,
    limit,
    only,
    saveSync: (s) => saveState(s),
  });
  report.created.push(...created.created);
  report.skipped.push(...created.skipped.map((s) => ({ key: s.sku, title: s.title, reason: s.reason })));
  report.failed.push(...created.failed.map((f) => ({ key: f.sku, title: f.title, error: f.reason })));

  // Sold or ended on eBay: take it to 0 on Whatnot so it can't be sold twice.
  if (!only) {
    for (const [key, known] of Object.entries(state.items)) {
      if (seen.has(key) || !known.productId || known.quantity === 0) continue;
      try {
        if (live) { await setQuantity(whatnot, known.productId, 0); known.quantity = 0; }
        report.zeroed.push({ key });
      } catch (err) {
        report.failed.push({ key, error: String(err.message).slice(0, 200) });
      }
    }
  }
  if (live) { state.lastRun = new Date().toISOString(); saveState(state); }
  return report;
}

// ---------------------------------------------------------------------------------------------
// Used by the 15-minute inventory sync (scripts/inventory-count-sync.js --auto). Quantities only:
// nothing here creates a listing, changes a price or publishes anything.
// ---------------------------------------------------------------------------------------------

const ORDER_OVERLAP_MS = 60 * 60 * 1000; // re-read the last hour of orders each run; handled ids stop double counting
const ORDER_PAGE_LIMIT = 20; // at most 20 pages x 50 orders per run
const SKIP_ORDER_STATUSES = new Set(["cancelled", "failed"]); // nothing was sold

function loadOrdersState() {
  try {
    const s = JSON.parse(fs.readFileSync(ORDERS_STATE_FILE, "utf8"));
    return { checkpoint: s.checkpoint || null, orders: s.orders || {}, items: s.items || {} };
  } catch {
    return { checkpoint: null, orders: {}, items: {} };
  }
}
function saveOrdersState(state) {
  fs.mkdirSync(path.dirname(ORDERS_STATE_FILE), { recursive: true });
  fs.writeFileSync(ORDERS_STATE_FILE, JSON.stringify(state, null, 2));
}

/** eBay listing id for a sync key: the BossListers product's ebay_listing_id, else the id in "ebay-<id>". */
function listingIdFinder(products = []) {
  const bySku = new Map(products.filter((p) => p && p.sku && p.ebay_listing_id).map((p) => [p.sku, String(p.ebay_listing_id)]));
  return (key) => bySku.get(key) || (/^ebay-(\d+)$/.exec(key) || [])[1] || null;
}

async function listAll(whatnot, basePath, step, { stopWhen } = {}) {
  const out = [];
  let cursor = null;
  for (let i = 0; i < ORDER_PAGE_LIMIT; i++) {
    const sep = basePath.includes("?") ? "&" : "?";
    const page = await whatnot.request("GET", `${basePath}${sep}limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { ok: [200], step });
    const data = Array.isArray(page.json?.data) ? page.json.data : [];
    for (const row of data) {
      if (stopWhen && stopWhen(row)) return out;
      out.push(row);
    }
    cursor = page.json?.next_cursor;
    if (!cursor) return out;
  }
  return out;
}

/**
 * Direction 1: sold on Whatnot -> lower eBay. Reads new Whatnot orders (GET /orders, newest first,
 * paged) and, for each sold item that is synced from eBay, lowers that eBay listing's quantity by
 * the units sold (or ends the listing on its last unit). eBay is lowered here and in the eBay map
 * the sync already read; the sync's own count step then lowers the BossListers database to match
 * (eBay below its baseline = a sale). Every handled order and order item is recorded so a sale is
 * never counted twice. An order whose eBay change failed is left unrecorded and retried next run.
 *
 * Group listings count per item instead of per listing:
 *   - a "choices" member lowers ITS OWN variation on eBay (ReviseInventoryStatus with the SKU);
 *     the listing is never ended, because the other choices are still for sale on it.
 *   - a "lot" member never touches eBay: only surplus units (more on hand than the live lot
 *     holds) are sellable on Whatnot, and a surplus sale does not change how many lots exist.
 *     The database count drops directly instead, through `changeDb` (the same
 *     set_inventory_count the sync already uses), so nothing is double counted.
 *
 * @param {{ whatnot: object, syncState: {items: object}, ordersState: object, ebayMap: Map<string, number>,
 *           listingIdFor: (key: string) => string|null, enabled: boolean,
 *           changeEbay: { set: (listingId: string, qty: number, sku?: string) => Promise<void>, end: (listingId: string) => Promise<void> },
 *           groupVariations?: Map<string, Map<string, number>>|null, groupModes?: Map<string, "choices"|"lot">|null,
 *           changeDb?: ((sale: {sku: string, sold: number, externalId: string, note?: string}) => Promise<{ok: boolean, from?: number, to?: number, already?: boolean, reason?: string}>)|null,
 *           saveOrders?: (state: object) => void, logChange?: (entry: object) => void, now?: Date }} opts
 */
async function applyWhatnotOrders({ whatnot, syncState, ordersState, ebayMap, listingIdFor, enabled, changeEbay, groupVariations = null, groupModes = null, changeDb = null, saveOrders = () => {}, logChange = () => {}, now = new Date() }) {
  const result = { ordersRead: 0, ebayLowered: [], dbLowered: [], held: [], failed: [] };
  const items = Object.entries(syncState.items || {}).filter(([, v]) => v && v.productId);
  if (!items.length) return result;
  const keyByProduct = new Map(items.map(([key, v]) => [String(v.productId), key]));
  const keyFor = (it) =>
    keyByProduct.get(String(it.product_id)) ||
    [it.product_external_id, it.variant_external_id, it.purchased_item && it.purchased_item.sku].find((k) => k && syncState.items[k]?.productId) ||
    null;

  // First run: start at the oldest synced Whatnot product, since no order can be older than that.
  const oldestProduct = Math.min(...items.map(([, v]) => Date.parse(v.createdAt) || now.getTime()));
  const since = (ordersState.checkpoint ? Date.parse(ordersState.checkpoint) : oldestProduct) - ORDER_OVERLAP_MS;

  let orders;
  try {
    orders = await listAll(whatnot, "/orders", "list_orders", { stopWhen: (o) => o.created_at && Date.parse(o.created_at) < since });
  } catch (err) {
    result.failed.push({ reason: `Whatnot orders: ${String(err.message).slice(0, 200)}` });
    return result;
  }
  result.ordersRead = orders.length;
  let newest = ordersState.checkpoint ? Date.parse(ordersState.checkpoint) : null;
  let oldestUnfinished = null;

  for (const order of orders.slice().reverse()) { // oldest first
    const created = order.created_at ? Date.parse(order.created_at) : null;
    if (created && (!newest || created > newest)) newest = created;
    if (ordersState.orders[order.id]) continue;
    if (SKIP_ORDER_STATUSES.has(order.status)) {
      ordersState.orders[order.id] = { at: now.toISOString(), status: order.status, note: "not sold" };
      saveOrders(ordersState);
      continue;
    }
    let done = true;
    let lines;
    try {
      lines = await listAll(whatnot, `/orders/${encodeURIComponent(order.id)}/items`, "list_order_items");
    } catch (err) {
      result.failed.push({ order: order.id, reason: `Whatnot order items: ${String(err.message).slice(0, 200)}` });
      done = false;
      lines = [];
    }
    for (const line of lines) {
      const itemKey = `${order.id}:${line.id}`;
      if (ordersState.items[itemKey]) continue;
      const key = keyFor(line);
      if (!key) { ordersState.items[itemKey] = { at: now.toISOString(), note: "not an eBay-synced item" }; continue; }
      const sold = Math.max(1, Number(line.quantity) || 1);
      const listingId = listingIdFor(key);
      const mode = groupModes && key != null ? groupModes.get(String(key)) : undefined;

      // A lot item: its stock lives inside the shared lot listing. A Whatnot sale of one only
      // ever comes out of surplus units (never out of the lots), so eBay does not move — the
      // database count is lowered directly instead, idempotently, through changeDb.
      if (mode === "lot") {
        if (!enabled) {
          result.held.push({ sku: key, reason: `Whatnot order ${order.id} sold ${sold}; Whatnot sales are switched off` });
          done = false;
          continue;
        }
        if (!changeDb) {
          result.held.push({ sku: key, reason: `Whatnot order ${order.id} sold ${sold}; item is part of an eBay lot and this run has no database step` });
          done = false;
          continue;
        }
        try {
          const res = await changeDb({ sku: String(key), sold, externalId: `whatnot-order:${itemKey}`, note: `Whatnot order ${order.id} sold ${sold}` });
          if (!res || !res.ok) {
            result.failed.push({ sku: key, order: order.id, reason: res && res.reason ? `database: ${res.reason}` : "database did not apply the count" });
            done = false;
            continue;
          }
          ordersState.items[itemKey] = { at: now.toISOString(), sku: key, sold, db: res.already ? "already counted" : `${res.from}>${res.to}` };
          result.dbLowered.push({ sku: key, order: order.id, sold, ...(res.already ? { already: true } : { from: res.from, to: res.to }) });
          logChange({ whatnot: "order", order: order.id, sku: key, sold, db: res.already ? "already counted" : `${res.from} -> ${res.to}` });
        } catch (err) {
          result.failed.push({ sku: key, order: order.id, reason: `database: ${String(err.message).slice(0, 200)}` });
          done = false;
        }
        continue;
      }

      // A choices member follows its own variation on the shared listing. If the listing is
      // live but eBay gave no count for this choice, hold the sale instead of guessing.
      let live;
      if (mode === "choices") {
        live = groupVariations && listingId ? groupVariations.get(listingId)?.get(String(key)) : undefined;
        if (live === undefined && listingId && ebayMap.has(listingId)) {
          result.held.push({ sku: key, reason: `Whatnot order ${order.id} sold ${sold}; group listing ${listingId} returned no stock count for this item, so nothing was counted` });
          done = false;
          continue;
        }
      } else {
        live = listingId ? ebayMap.get(listingId) : undefined;
      }
      if (live === undefined) {
        ordersState.items[itemKey] = { at: now.toISOString(), sku: key, sold, note: "already off eBay" };
        logChange({ whatnot: "order", order: order.id, sku: key, sold, ebay: "not live, nothing to lower" });
        continue;
      }
      if (!enabled) {
        result.held.push({ sku: key, reason: `Whatnot order ${order.id} sold ${sold}; eBay changes from Whatnot sales are switched off` });
        done = false;
        continue;
      }
      const to = Math.max(0, live - sold);
      try {
        if (mode === "choices") {
          // Revise just this choice. Never end: the listing carries the other choices too.
          await changeEbay.set(listingId, to, String(key));
          groupVariations.get(listingId).set(String(key), to);
          const total = ebayMap.get(listingId);
          if (Number.isFinite(total)) ebayMap.set(listingId, Math.max(0, total - (live - to)));
          ordersState.items[itemKey] = { at: now.toISOString(), sku: key, sold, ebay: `${live}>${to}`, variation: true };
          result.ebayLowered.push({ sku: key, order: order.id, from: live, to, ended: false, variation: true });
          logChange({ whatnot: "order", order: order.id, sku: key, sold, ebay: `choice ${live} -> ${to}`, variation: true });
          continue;
        }
        if (to > 0) await changeEbay.set(listingId, to);
        else await changeEbay.end(listingId);
        if (to > 0) ebayMap.set(listingId, to);
        else ebayMap.delete(listingId);
        ordersState.items[itemKey] = { at: now.toISOString(), sku: key, sold, ebay: `${live}>${to}` };
        result.ebayLowered.push({ sku: key, order: order.id, from: live, to, ended: to === 0 });
        logChange({ whatnot: "order", order: order.id, sku: key, sold, ebay: to > 0 ? `${live} -> ${to}` : `${live} -> 0, listing ended` });
      } catch (err) {
        result.failed.push({ sku: key, order: order.id, reason: `eBay: ${String(err.message).slice(0, 200)}` });
        done = false;
      }
    }
    if (done) ordersState.orders[order.id] = { at: now.toISOString(), soldAt: order.created_at || null, status: order.status };
    else if (created && (!oldestUnfinished || created < oldestUnfinished)) oldestUnfinished = created;
    saveOrders(ordersState); // after every order, so a crash can't count it again
  }

  const checkpoint = oldestUnfinished ? Math.min(oldestUnfinished, newest || oldestUnfinished) : newest;
  if (checkpoint) ordersState.checkpoint = new Date(checkpoint).toISOString();
  // Keep the handled lists small: anything well before the checkpoint can no longer be re-read.
  const keepAfter = (Date.parse(ordersState.checkpoint || now.toISOString()) || now.getTime()) - 7 * 24 * 3600 * 1000;
  for (const bag of [ordersState.orders, ordersState.items]) {
    for (const [id, v] of Object.entries(bag)) if (Date.parse(v.at) < keepAfter) delete bag[id];
  }
  saveOrders(ordersState);
  return result;
}

/**
 * Direction 2: sold or ended on eBay -> lower Whatnot. For every product in whatnot-sync-state.json,
 * the Whatnot quantity follows eBay (0 when the eBay listing is gone). It only ever LOWERS a
 * quantity, so an item Josh holds at 0 stays at 0; it raises one only when that item is marked
 * "released": true in the state file. A listing missing from eBay's list is only zeroed when eBay
 * itself says it sold or ended, and never when the eBay read looked bad (plan blocked).
 *
 * Group listings count per item: a "choices" member follows its own variation's count, and a
 * "lot" member is only offered Whatnot the units that are NOT committed to the live lot
 * (database count minus the lot's count) — the committed units belong to the eBay lot, so
 * selling them twice is impossible. Without the member's database count, the item is held.
 *
 * @param {{ whatnot: object, syncState: {items: object}, ebayMap: Map<string, number>, listingIdFor: Function,
 *           blocked?: string|null, whyGone?: (listingId: string) => Promise<string>,
 *           groupVariations?: Map<string, Map<string, number>>|null, groupModes?: Map<string, "choices"|"lot">|null,
 *           counts?: Map<string, number>|null,
 *           saveSync?: (state: object) => void, logChange?: (entry: object) => void }} opts
 */
async function pushWhatnotQuantities({ whatnot, syncState, ebayMap, listingIdFor, blocked = null, whyGone = async () => "unknown", groupVariations = null, groupModes = null, counts = null, saveSync = () => {}, logChange = () => {} }) {
  const result = { lowered: [], raised: [], held: [], failed: [] };
  let changed = false;
  for (const [key, known] of Object.entries(syncState.items || {})) {
    if (!known || !known.productId) continue;
    try {
      const mode = groupModes && key != null ? groupModes.get(String(key)) : undefined;
      const listingId = listingIdFor(key);
      const listingLive = listingId ? ebayMap.get(listingId) : undefined;
      let live; // the eBay count this item follows; undefined = not live on eBay
      let target;
      if (mode === "lot") {
        const db = counts && key != null ? counts.get(String(key)) : undefined;
        if (db === undefined) {
          result.held.push({ sku: key, reason: "part of an eBay lot but this run had no database count for it; Whatnot left alone" });
          continue;
        }
        live = listingLive;
        // Only the surplus — units on hand beyond the live lots — may sell elsewhere.
        target = live === undefined ? db : Math.max(0, db - live);
      } else if (mode === "choices") {
        live = listingId && groupVariations ? groupVariations.get(listingId)?.get(String(key)) : undefined;
        if (live === undefined && listingLive !== undefined) {
          result.held.push({ sku: key, reason: `group listing ${listingId} returned no stock count for this item; Whatnot left alone` });
          continue;
        }
        target = live === undefined ? 0 : Math.max(0, Number(live) || 0);
      } else {
        live = listingLive;
        target = live === undefined ? 0 : Math.max(0, Number(live) || 0);
      }
      const page = await whatnot.request("GET", `/products/${encodeURIComponent(known.productId)}/variants?limit=50`, { ok: [200], step: "list_variants" });
      const variants = Array.isArray(page.json?.data) ? page.json.data : [];
      if (!variants.length) { result.failed.push({ sku: key, reason: "Whatnot: no variants on the product" }); continue; }
      const writes = [];
      let goneChecked = null;
      for (const v of variants) {
        const current = v.inventory?.available_quantity;
        if (!Number.isInteger(current)) { result.failed.push({ sku: key, reason: "Whatnot did not report a quantity" }); continue; }
        if (current === target) continue;
        if (target > current && known.released !== true) continue; // held on purpose: never raised
        if (target < current && live === undefined) {
          if (blocked) { result.held.push({ sku: key, reason: `not zeroed on Whatnot: eBay read looked bad (${blocked})` }); continue; }
          goneChecked = goneChecked || (await whyGone(listingId).catch(() => "unknown"));
          if (goneChecked !== "sold" && goneChecked !== "ended") { result.held.push({ sku: key, reason: `missing from eBay's live list, but eBay reports it as "${goneChecked}"; Whatnot left at ${current}` }); continue; }
        }
        writes.push({ variant_id: v.id, quantity: target, from: current });
      }
      if (!writes.length) continue;
      const out = await whatnot.syncInventory(writes.map((w) => ({ variant_id: w.variant_id, quantity: w.quantity })));
      const results = Array.isArray(out?.results) ? out.results : [];
      writes.forEach((w, i) => {
        const r = results[i] || {};
        const ok = r.status === "applied" || r.status === "already_applied" || (!r.status && !r.error);
        if (!ok) { result.failed.push({ sku: key, reason: `Whatnot refused the quantity: ${r.status || r.error || "no result"}` }); return; }
        const from = Number.isInteger(r.previous_quantity) ? r.previous_quantity : w.from;
        const to = Number.isInteger(r.new_quantity) ? r.new_quantity : w.quantity;
        (to < from ? result.lowered : result.raised).push({ sku: key, from, to });
        logChange({ whatnot: "quantity", sku: key, product: String(known.productId), from, to, why: live === undefined ? "gone from eBay" : mode === "lot" ? `lot on eBay holds ${live}; Whatnot holds the surplus (${target})` : `eBay has ${live}` });
        known.quantity = to;
        changed = true;
      });
    } catch (err) {
      result.failed.push({ sku: key, reason: `Whatnot: ${String(err.message).slice(0, 200)}` });
    }
  }
  if (changed) saveSync(syncState);
  return result;
}

module.exports = {
  runWhatnotSync,
  createMissingWhatnotItems,
  loadWhatnotCatalogIndex,
  lookupWhatnotBySku,
  collectWhatnotSkipAlerts,
  getEbayItem,
  categoryFor,
  packageOf,
  photosOf,
  stripHtml,
  expandEbayListings,
  skuForListing,
  applyWhatnotOrders,
  pushWhatnotQuantities,
  listingIdFinder,
  loadState,
  saveState,
  loadOrdersState,
  saveOrdersState,
  STATE_FILE,
};
