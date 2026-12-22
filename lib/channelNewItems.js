"use strict";
// lib/channelNewItems.js
// Same new-item rule as Whatnot for every other connected stock channel
// (Facebook Catalog, Bonanza, Etsy, TikTok Shop, WooCommerce, Amazon):
//  - Every live eBay item not yet on that connected site is created there as a
//    stock/draft listing with real eBay title, price, quantity and photos.
//  - Before creating, looks the item up on that site by SKU (ebay-<itemId>).
//    "found" adopts the existing listing into state (never duplicates);
//    "not_found" creates; "failed" skips and retries next run.
//  - Saves mapping in data/channel-new-items-state.json after each real create
//    (only with a returned listing id).
//  - Items that can't be created (unknown category, missing weight, no photo,
//    etc.) are saved in skipped[] and surfaced in Buddy / Needs Josh with the reason.
//  - Base Set 2 Charizard 4/130 is hard-blocked via lib/listingGuards.js.
//  - Never touches retired Shopify or social feeds (Instagram/Pinterest).

const fs = require("fs");
const path = require("path");
const { findBlockedListing } = require("./listingGuards");
const { LookupIncompleteError } = require("./channels/createGuard");
const { metaCondition } = require("./metaFeed");
const { expandEbayListings, skuForListing, photosOf, stripHtml, packageOf } = require("./whatnotSync");
const {
  FacebookConnector,
  BonanzaConnector,
  EtsyConnector,
  TikTokShopConnector,
  WooCommerceConnector,
  AmazonConnector,
} = require("./channels/apiConnectors");

const CHANNEL_STATE_FILE = path.join(__dirname, "..", "data", "channel-new-items-state.json");
const STORE_ORIGIN = "https://jardinsoutpost.pages.dev";
const sameTitle = (t) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim();
// Bonanza title key: trim, collapse spaces, ignore case, allow 80-char cut.
const bonanzaTitleKey = (t) => sameTitle(t).slice(0, 80);

function loadChannelState(statePath = CHANNEL_STATE_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return { channels: parsed && typeof parsed.channels === "object" && parsed.channels ? parsed.channels : {} };
  } catch {
    return { channels: {} };
  }
}

function saveChannelState(state, statePath = CHANNEL_STATE_FILE) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function ensureChannelBucket(state, channelId) {
  state.channels = state.channels || {};
  if (!state.channels[channelId]) state.channels[channelId] = { items: {}, skipped: [], lastRun: null };
  state.channels[channelId].items = state.channels[channelId].items || {};
  state.channels[channelId].skipped = Array.isArray(state.channels[channelId].skipped) ? state.channels[channelId].skipped : [];
  return state.channels[channelId];
}

function productLookupMaps(products = []) {
  const bySku = new Map();
  const byListingId = new Map();
  for (const p of products || []) {
    if (!p) continue;
    if (p.sku) bySku.set(String(p.sku), p);
    if (p.ebay_listing_id) byListingId.set(String(p.ebay_listing_id), p);
  }
  return { bySku, byListingId };
}

/**
 * Shared runner for one connected site adapter.
 * Adapter contract:
 *   id: string, label: string
 *   isConfigured(env): boolean
 *   prepare?({ tenantId, env }): Promise<{ ready: boolean, notConnected?: boolean, error?: string, context?: any }>
 *   lookup({ sku, item, dbProduct, context }): Promise<{ status: "found", listingId: string, url?: string|null } | { status: "not_found" } | { status: "failed", error: string }>
 *   buildPayload({ sku, item, dbProduct, full, context }): { ok: true, payload: object } | { ok: false, reason: string }
 *   create({ payload, sku, item, context }): Promise<{ listingId: string|null, url?: string|null }>
 */
async function syncNewItemsForChannel(adapter, {
  tenantId,
  listings = [],
  products = [],
  channelState,
  getItem = null,
  blocked = null,
  digitalSkus = [],
  live = true,
  limit = Infinity,
  env = process.env,
  saveState = () => {},
  logChange = () => {},
  now = new Date(),
}) {
  if (!adapter.isConfigured(env)) return null;
  const bucket = ensureChannelBucket(channelState, adapter.id);
  const expanded = expandEbayListings(listings);
  const result = {
    channel: adapter.id,
    label: adapter.label,
    ebayLive: expanded.length,
    alreadyOnSite: 0,
    adopted: [],
    created: [],
    skipped: [],
    failed: [],
  };

  if (blocked) {
    result.failed.push({ reason: `${adapter.label} creates skipped: eBay read looked bad (${blocked})` });
    return result;
  }

  const { bySku, byListingId } = productLookupMaps(products);
  const digitalSet = new Set((digitalSkus || []).map(String));
  const candidates = [];

  for (const it of expanded) {
    const key = skuForListing(it);
    if (!key) continue;
    if (findBlockedListing(it)) {
      result.skipped.push({ sku: key, title: "Restricted item", reason: "blocked by listing guard", blocked: true });
      continue;
    }
    if (bucket.items[key]?.listingId) {
      result.alreadyOnSite += 1;
      continue;
    }
    const dbProduct = bySku.get(key) || (it.ebayListingId ? byListingId.get(String(it.ebayListingId)) : null) || null;
    candidates.push({ it, key, dbProduct });
  }

  if (!candidates.length) {
    if (live) {
      bucket.skipped = [];
      bucket.lastRun = now.toISOString();
      saveState(channelState);
    }
    return result;
  }

  let context = {};
  if (typeof adapter.prepare === "function") {
    try {
      const prep = await adapter.prepare({ tenantId, env });
      if (prep && prep.notConnected) return null;
      if (!prep || !prep.ready) {
        result.failed.push({ reason: `${adapter.label} lookup failed: ${prep?.error || "site not ready"}` });
        return result;
      }
      context = prep.context || {};
    } catch (err) {
      result.failed.push({ reason: `${adapter.label} lookup failed: ${String(err?.message || err).slice(0, 200)}` });
      return result;
    }
  }

  // Bonanza: if two eBay listings share the same normalised title, skip both
  // to avoid creating ambiguous duplicate listings on Bonanza.
  if (adapter.skipDuplicateTitles) {
    const dupTitle = new Set();
    const titleCounts = new Map();
    for (const { it } of candidates) {
      const t = bonanzaTitleKey(it.title);
      titleCounts.set(t, (titleCounts.get(t) || 0) + 1);
    }
    for (const [t, count] of titleCounts) {
      if (count > 1) dupTitle.add(t);
    }
    if (dupTitle.size) {
      result.skipped.push(
        ...candidates
          .filter(({ it }) => dupTitle.has(bonanzaTitleKey(it.title)))
          .map(({ it, key }) => ({
            sku: key,
            title: it.title,
            reason: `Two eBay listings share the title "${it.title}" — not creating on Bonanza to avoid duplicates.`,
          })),
      );
    }
  }

  let createdCount = 0;
  for (const { it, key, dbProduct } of candidates) {
    let lookup;
    try {
      lookup = await adapter.lookup({ sku: key, item: it, dbProduct, context });
    } catch (err) {
      lookup = { status: "failed", error: String(err?.message || err).slice(0, 200) };
    }
    if (!lookup || lookup.status === "failed") {
      result.failed.push({ sku: key, title: it.title, reason: `${adapter.label} lookup failed: ${lookup?.error || "unknown"}` });
      continue;
    }
    if (lookup.status === "skipped") {
      result.skipped.push({ sku: key, title: it.title, reason: lookup.reason });
      continue;
    }
    if (lookup.status === "found") {
      result.alreadyOnSite += 1;
      if (lookup.listingId) {
        if (live) {
          bucket.items[key] = {
            listingId: String(lookup.listingId),
            url: lookup.url || null,
            quantity: Math.max(0, Number(it.quantity) || 0),
            adoptedAt: now.toISOString(),
          };
          saveState(channelState);
        }
        result.adopted.push({ sku: key, listingId: String(lookup.listingId), title: it.title });
      }
      continue;
    }

    if (digitalSet.has(key) && adapter.skipDigital !== false) {
      result.skipped.push({ sku: key, title: it.title, reason: `digital item — not listed on ${adapter.label}` });
      continue;
    }
    if (createdCount >= limit) continue;

    let full = null;
    if (adapter.needsGetItem && typeof getItem === "function") {
      try {
        full = await getItem(it.ebayListingId, it);
      } catch (err) {
        result.failed.push({ sku: key, title: it.title, reason: `eBay GetItem failed: ${String(err?.message || err).slice(0, 200)}` });
        continue;
      }
      if (findBlockedListing({ ...it, title: full?.Title || it.title, description: full?.Description || it.description || "" })) {
        result.skipped.push({ sku: key, title: "Restricted item", reason: "blocked by listing guard", blocked: true });
        continue;
      }
    }

    const built = adapter.buildPayload({ sku: key, item: it, dbProduct, full, context });
    if (!built || !built.ok) {
      result.skipped.push({ sku: key, title: it.title, reason: built?.reason || `not ready for ${adapter.label}` });
      continue;
    }
    if (findBlockedListing(built.payload)) {
      result.skipped.push({ sku: key, title: "Restricted item", reason: "blocked by listing guard", blocked: true });
      continue;
    }

    if (!live) {
      result.created.push({ sku: key, title: it.title, dryRun: true });
      createdCount += 1;
      continue;
    }

    try {
      const out = await adapter.create({ payload: built.payload, sku: key, item: it, context });
      const listingId = out && out.listingId ? String(out.listingId) : null;
      if (!listingId) {
        result.failed.push({ sku: key, title: it.title, reason: `${adapter.label} create returned no listing id` });
        continue;
      }
      bucket.items[key] = {
        listingId,
        url: out.url || null,
        quantity: Math.max(0, Number(it.quantity) || 0),
        createdAt: now.toISOString(),
      };
      saveState(channelState);
      if (typeof adapter.rememberCreated === "function") {
        adapter.rememberCreated({ sku: key, listingId, item: it, dbProduct, context });
      }
      result.created.push({ sku: key, title: it.title, listingId, url: out.url || null });
      logChange({ channel: adapter.id, action: "created", sku: key, listingId, title: it.title });
      createdCount += 1;
    } catch (err) {
      result.failed.push({ sku: key, title: it.title, reason: `${adapter.label}: ${String(err?.message || err).slice(0, 200)}` });
    }
  }

  if (live) {
    bucket.skipped = result.skipped
      .filter((s) => !s.blocked)
      .map((s) => ({ sku: s.sku, title: s.title, reason: s.reason, at: now.toISOString() }));
    bucket.lastRun = now.toISOString();
    saveState(channelState);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Built-in adapters for connected marketplace sites
// ---------------------------------------------------------------------------

function makeFacebookAdapter({ connector = null, fetchImpl = fetch } = {}) {
  const fb = connector || new FacebookConnector();
  return {
    id: "facebook",
    label: "Facebook Catalog",
    skipDigital: false,
    needsGetItem: false,
    isConfigured: (env) => Boolean(env.FB_ACCESS_TOKEN && env.FB_PAGE_ID),
    async prepare({ env }) {
      const token = env.FB_ACCESS_TOKEN;
      const catalogId = env.FB_CATALOG_ID || (await fb._resolveCatalogId(token));
      const byRetailerId = new Map();
      const byTitle = new Map();
      let after = null;
      const maxPages = 30;
      for (let page = 0; page < maxPages; page++) {
        const url = `${FacebookConnector.GRAPH_BASE}/${encodeURIComponent(catalogId)}/products?fields=id,retailer_id,name&limit=100&access_token=${encodeURIComponent(token)}${after ? `&after=${encodeURIComponent(after)}` : ""}`;
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
        const body = await res.json().catch(() => null);
        if (!res.ok) return { ready: false, error: body?.error?.message || `HTTP ${res.status}` };
        for (const row of Array.isArray(body?.data) ? body.data : []) {
          if (row.retailer_id) byRetailerId.set(String(row.retailer_id), row);
          if (row.name) byTitle.set(sameTitle(row.name), row);
        }
        after = body?.paging?.cursors?.after || null;
        if (!body?.paging?.next || !after) {
          return { ready: true, context: { catalogId, byRetailerId, byTitle } };
        }
      }
      throw new LookupIncompleteError("Facebook catalog has more products than the lookup cap reads.", { platform: "facebook" });
    },
    async lookup({ sku, item, dbProduct, context }) {
      const hit =
        context.byRetailerId.get(sku) ||
        (dbProduct?.id ? context.byRetailerId.get(String(dbProduct.id)) : null) ||
        (item?.title ? context.byTitle.get(sameTitle(item.title)) : null);
      if (hit) return { status: "found", listingId: String(hit.id), url: null };
      return { status: "not_found" };
    },
    buildPayload({ sku, item, dbProduct }) {
      const title = String(item.title || "").trim();
      const price = Number(item.price);
      const qty = Math.max(0, Number(item.quantity) || 0);
      const photos = photosOf(item, null);
      if (!photos.length && dbProduct?.image_url) photos.push(String(dbProduct.image_url));
      const cond = metaCondition(item.condition || dbProduct?.condition || "used") || "used";
      if (!title) return { ok: false, reason: "no title on the eBay listing" };
      if (!photos.length) return { ok: false, reason: "no photo on the eBay listing" };
      if (!(price > 0) || qty < 1) return { ok: false, reason: "no price or quantity on eBay" };
      const slug = dbProduct?.slug || sku;
      return {
        ok: true,
        payload: {
          sku: dbProduct?.id ? String(dbProduct.id) : sku,
          title: title.slice(0, 150),
          description: stripHtml(item.description || dbProduct?.description) || title,
          price,
          quantity: qty,
          condition: cond,
          images: photos,
          url: `${STORE_ORIGIN}/product/${encodeURIComponent(slug)}`,
        },
      };
    },
    async create({ payload }) {
      const out = await fb.createListing(payload, { dryRun: false, confirm: "PUBLISH_LIVE" });
      return { listingId: out?.listingId || null, url: payload.url };
    },
    rememberCreated({ sku, listingId, item, dbProduct, context }) {
      const rec = { id: listingId, retailer_id: dbProduct?.id ? String(dbProduct.id) : sku, name: item.title };
      context.byRetailerId.set(sku, rec);
      if (dbProduct?.id) context.byRetailerId.set(String(dbProduct.id), rec);
      if (item.title) context.byTitle.set(sameTitle(item.title), rec);
    },
  };
}

function makeBonanzaAdapter({ connector = null } = {}) {
  const bon = connector || new BonanzaConnector();
  return {
    id: "bonanza",
    label: "Bonanza",
    needsGetItem: false,
    skipDuplicateTitles: true,
    isConfigured: (env) => Boolean(env.BONANZA_DEV_ID && env.BONANZA_CERT_ID && env.BONANZA_ACCESS_TOKEN && env.BONANZA_BOOTH_ID),
    async prepare() {
      // Probe booth lookup once; if the token is unapproved or Bonanza returns 500, fail cleanly
      // and retry next run without creating anything.
      await bon._findExistingItem({ sku: "__bosslisters_probe__", title: "", ebayListingId: null });
      return { ready: true, context: {} };
    },
    async lookup({ sku, item }) {
      try {
        const hit = await bon._findExistingItem({ sku, title: item?.title, ebayListingId: item?.ebayListingId });
        if (hit?.live && hit.result?.listingId) {
          return { status: "found", listingId: String(hit.result.listingId), url: hit.result.url || null };
        }
        return { status: "not_found" };
      } catch (err) {
        if (err.code === "booth_not_online") {
          return { status: "skipped", reason: "waiting: booth not activated yet" };
        }
        throw err;
      }
    },
    buildPayload({ sku, item, dbProduct }) {
      const title = String(item.title || "").trim();
      const price = Number(item.price);
      const qty = Math.max(0, Number(item.quantity) || 0);
      const photos = photosOf(item, null);
      if (!photos.length && dbProduct?.image_url) photos.push(String(dbProduct.image_url));
      if (!title) return { ok: false, reason: "no title on the eBay listing" };
      if (!photos.length) return { ok: false, reason: "no photo on the eBay listing" };
      if (!(price > 0) || qty < 1) return { ok: false, reason: "no price or quantity on eBay" };
      return {
        ok: true,
        payload: {
          sku,
          title: title.slice(0, 80),
          description: stripHtml(item.description || dbProduct?.description) || title,
          price,
          quantity: qty,
          condition: item.condition || dbProduct?.condition || "used",
          image_urls: photos.slice(0, 4),
          category_id: item.ebayCategoryId || undefined,
        },
      };
    },
    async create({ payload }) {
      const out = await bon.createListing(payload, { dryRun: false, confirm: "PUBLISH_LIVE" });
      return { listingId: out?.listingId || null, url: out?.url || null };
    },
  };
}

function makeEtsyAdapter({ connector = null } = {}) {
  const etsy = connector || new EtsyConnector();
  return {
    id: "etsy",
    label: "Etsy",
    needsGetItem: false,
    isConfigured: (env) => Boolean(env.ETSY_KEYSTRING && env.ETSY_SHARED_SECRET),
    async prepare({ tenantId }) {
      try {
        await etsy._getAccessToken(tenantId);
        return { ready: true, context: { tenantId } };
      } catch (err) {
        if (/not connected|hasn't connected/i.test(String(err?.message || ""))) {
          return { ready: false, notConnected: true };
        }
        return { ready: false, error: err.message };
      }
    },
    async lookup({ sku, context }) {
      const hit = await etsy._findExistingListing({ sku }, { tenantId: context.tenantId });
      if (hit?.live && hit.result?.listingId) {
        return { status: "found", listingId: String(hit.result.listingId), url: null };
      }
      return { status: "not_found" };
    },
    buildPayload({ sku, item, dbProduct }) {
      const title = String(item.title || "").trim();
      const price = Number(item.price);
      const qty = Math.max(0, Number(item.quantity) || 0);
      const photos = photosOf(item, null);
      if (!photos.length && dbProduct?.image_url) photos.push(String(dbProduct.image_url));
      if (!title) return { ok: false, reason: "no title on the eBay listing" };
      if (!photos.length) return { ok: false, reason: "no photo on the eBay listing" };
      if (!(price > 0) || qty < 1) return { ok: false, reason: "no price or quantity on eBay" };
      return {
        ok: true,
        payload: {
          sku,
          title: title.slice(0, 140),
          description: stripHtml(item.description || dbProduct?.description) || title,
          price,
          quantity: qty,
          images: photos,
        },
      };
    },
    async create({ payload, context }) {
      // Stock draft only — never published live without explicit approval.
      const out = await etsy.createListing(payload, { dryRun: false, targetState: "draft", tenantId: context.tenantId });
      return { listingId: out?.listingId || out?.listing_id || null, url: out?.url || null };
    },
  };
}

function makeWooCommerceAdapter({ connector = null, fetchImpl = fetch } = {}) {
  const woo = connector || new WooCommerceConnector();
  return {
    id: "woocommerce",
    label: "WooCommerce",
    needsGetItem: false,
    isConfigured: (env) => Boolean(env.WOOCOMMERCE_STORE_URL && env.WOOCOMMERCE_CONSUMER_KEY && env.WOOCOMMERCE_CONSUMER_SECRET),
    async prepare({ env }) {
      const base = WooCommerceConnector.normalizeUrl(env.WOOCOMMERCE_STORE_URL);
      const auth = Buffer.from(`${env.WOOCOMMERCE_CONSUMER_KEY}:${env.WOOCOMMERCE_CONSUMER_SECRET}`).toString("base64");
      return { ready: true, context: { base, auth } };
    },
    async lookup({ sku, context }) {
      const res = await fetchImpl(`${context.base}/wp-json/wc/v3/products?sku=${encodeURIComponent(sku)}&per_page=5`, {
        headers: { Authorization: `Basic ${context.auth}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(body)) {
        return { status: "failed", error: `HTTP ${res.status}` };
      }
      const hit = body.find((p) => String(p.sku) === sku);
      if (hit) return { status: "found", listingId: String(hit.id), url: hit.permalink || null };
      return { status: "not_found" };
    },
    buildPayload({ sku, item, dbProduct }) {
      const title = String(item.title || "").trim();
      const price = Number(item.price);
      const qty = Math.max(0, Number(item.quantity) || 0);
      const photos = photosOf(item, null);
      if (!photos.length && dbProduct?.image_url) photos.push(String(dbProduct.image_url));
      if (!title) return { ok: false, reason: "no title on the eBay listing" };
      if (!photos.length) return { ok: false, reason: "no photo on the eBay listing" };
      if (!(price > 0) || qty < 1) return { ok: false, reason: "no price or quantity on eBay" };
      return {
        ok: true,
        payload: {
          sku,
          title,
          description: stripHtml(item.description || dbProduct?.description) || title,
          price,
          quantity: qty,
          condition: item.condition || dbProduct?.condition || "",
          images: photos,
        },
      };
    },
    async create({ payload }) {
      // Stock draft only (publish: false).
      const out = await woo.createListing(payload, { dryRun: false, publish: false });
      return { listingId: out?.productId ? String(out.productId) : null, url: out?.permalink || null };
    },
  };
}

function makeTikTokShopAdapter({ connector = null } = {}) {
  const tt = connector || new TikTokShopConnector();
  return {
    id: "tiktok-shop",
    label: "TikTok Shop",
    needsGetItem: true,
    isConfigured: (env) => Boolean(env.TIKTOK_SHOP_APP_KEY && env.TIKTOK_SHOP_APP_SECRET),
    async prepare({ tenantId }) {
      try {
        await tt._getAccessToken(tenantId);
        const shopCipher = await tt.getShopCipher(tenantId);
        return { ready: true, context: { tenantId, shopCipher } };
      } catch (err) {
        if (/not connected|hasn't connected/i.test(String(err?.message || ""))) {
          return { ready: false, notConnected: true };
        }
        return { ready: false, error: err.message };
      }
    },
    async lookup({ sku, context }) {
      const hit = await tt._findExistingProduct({ sku, shopCipher: context.shopCipher, tenantId: context.tenantId });
      if (hit?.live && hit.result?.listingId) {
        return { status: "found", listingId: String(hit.result.listingId), url: null };
      }
      return { status: "not_found" };
    },
    buildPayload({ sku, item, dbProduct, full, context }) {
      const title = String(full?.Title || item.title || "").trim();
      const price = Number(item.price);
      const qty = Math.max(0, Number(item.quantity) || 0);
      const photos = photosOf(item, full);
      const pkg = packageOf(full);
      const categoryId = dbProduct?.listing_config?.tiktokCategoryId || null;
      if (!title) return { ok: false, reason: "no title on the eBay listing" };
      if (!categoryId) return { ok: false, reason: "no TikTok Shop leaf category mapped for this item" };
      if (!pkg.ounces) return { ok: false, reason: "no package weight on the eBay listing" };
      if (!photos.length) return { ok: false, reason: "no photo on the eBay listing" };
      if (!(price > 0) || qty < 1) return { ok: false, reason: "no price or quantity on eBay" };
      return {
        ok: true,
        payload: {
          sku,
          title: title.slice(0, 120),
          description: stripHtml(full?.Description || item.description) || title,
          price,
          quantity: qty,
          categoryId,
          imageUrls: photos.slice(0, 9),
          weightLb: Math.max(0.1, Math.round((pkg.ounces / 16) * 100) / 100),
          dimensionsIn: pkg.dimensions || undefined,
          shopCipher: context.shopCipher,
          tenantId: context.tenantId,
        },
      };
    },
    async create({ payload }) {
      const out = await tt.createListing(payload, { dryRun: false });
      return { listingId: out?.listingId || null, url: out?.url || null };
    },
  };
}

function makeAmazonAdapter({ connector = null } = {}) {
  const amz = connector || new AmazonConnector();
  return {
    id: "amazon",
    label: "Amazon",
    needsGetItem: false,
    isConfigured: (env) => Boolean(env.AMAZON_CLIENT_ID && env.AMAZON_CLIENT_SECRET && env.AMAZON_SELLER_ID),
    async prepare({ tenantId, env }) {
      try {
        await amz._getAccessToken(tenantId);
        return {
          ready: true,
          context: {
            tenantId,
            sellerId: env.AMAZON_SELLER_ID,
            marketplaceId: env.AMAZON_MARKETPLACE_ID || "ATVPDKIKX0DER",
          },
        };
      } catch (err) {
        if (/not connected|hasn't connected/i.test(String(err?.message || ""))) {
          return { ready: false, notConnected: true };
        }
        return { ready: false, error: err.message };
      }
    },
    async lookup({ sku, context }) {
      const hit = await amz._findExistingItem({ sku, ...context });
      if (hit?.live && hit.result?.listingId) {
        return { status: "found", listingId: String(hit.result.listingId), url: null };
      }
      return { status: "not_found" };
    },
    buildPayload({ sku, item, dbProduct, context }) {
      const title = String(item.title || "").trim();
      const price = Number(item.price);
      const qty = Math.max(0, Number(item.quantity) || 0);
      const photos = photosOf(item, null);
      if (!photos.length && dbProduct?.image_url) photos.push(String(dbProduct.image_url));
      if (!title) return { ok: false, reason: "no title on the eBay listing" };
      if (!photos.length) return { ok: false, reason: "no photo on the eBay listing" };
      if (!(price > 0) || qty < 1) return { ok: false, reason: "no price or quantity on eBay" };
      return {
        ok: true,
        payload: {
          sku,
          title: title.slice(0, 200),
          description: stripHtml(item.description || dbProduct?.description) || title,
          price,
          quantity: qty,
          imageUrl: photos[0],
          ...context,
        },
      };
    },
    async create({ payload }) {
      const out = await amz.createListing(payload, { dryRun: false });
      return { listingId: out?.listingId || out?.sku || null, url: null };
    },
  };
}

/**
 * Runs the new-item rule across every connected non-eBay/non-Whatnot stock channel.
 * Never throws; per-channel errors are returned in results[channelId].failed.
 */
async function syncNewItemsToConnectedChannels({
  tenantId,
  listings = [],
  products = [],
  getItem = null,
  blocked = null,
  digitalSkus = [],
  live = true,
  limit = Infinity,
  env = process.env,
  statePath = CHANNEL_STATE_FILE,
  channelState = null,
  saveState = null,
  logChange = () => {},
  adapters = null,
  now = new Date(),
}) {
  const state = channelState || loadChannelState(statePath);
  const persist = saveState || ((s) => saveChannelState(s, statePath));
  const list = adapters || [
    makeFacebookAdapter(),
    makeBonanzaAdapter(),
    makeEtsyAdapter(),
    makeTikTokShopAdapter(),
    makeWooCommerceAdapter(),
    makeAmazonAdapter(),
  ];

  const byChannel = {};
  for (const adapter of list) {
    try {
      const res = await syncNewItemsForChannel(adapter, {
        tenantId,
        listings,
        products,
        channelState: state,
        getItem,
        blocked,
        digitalSkus,
        live,
        limit,
        env,
        saveState: persist,
        logChange,
        now,
      });
      if (res) byChannel[adapter.id] = res;
    } catch (err) {
      byChannel[adapter.id] = {
        channel: adapter.id,
        label: adapter.label,
        ebayLive: listings.length,
        alreadyOnSite: 0,
        adopted: [],
        created: [],
        skipped: [],
        failed: [{ reason: `${adapter.label}: ${String(err?.message || err).slice(0, 200)}` }],
      };
    }
  }
  return byChannel;
}

/**
 * Buddy / Needs Josh alerts for any items skipped across other connected channels.
 */
function collectChannelSkipAlerts({ statePath = CHANNEL_STATE_FILE, fsImpl = fs } = {}) {
  try {
    if (!fsImpl.existsSync(statePath)) return [];
    const state = JSON.parse(fsImpl.readFileSync(statePath, "utf8"));
    const channels = state?.channels && typeof state.channels === "object" ? state.channels : {};
    const alerts = [];
    for (const [channelId, bucket] of Object.entries(channels)) {
      const skipped = Array.isArray(bucket?.skipped) ? bucket.skipped.filter((s) => s && !s.blocked && s.reason) : [];
      if (!skipped.length) continue;
      const lines = skipped.map((s) => `${s.sku}${s.title ? ` (${String(s.title).slice(0, 45)})` : ""}: ${s.reason}`);
      alerts.push({
        id: `channel-skipped-${channelId}`,
        kind: "setting",
        title: `${channelId}: ${skipped.length} eBay item${skipped.length === 1 ? "" : "s"} could not be created`,
        why: lines.join("; "),
        actionUrl: "/buddy-live",
        details: skipped,
      });
    }
    return alerts;
  } catch {
    return [];
  }
}

module.exports = {
  syncNewItemsForChannel,
  syncNewItemsToConnectedChannels,
  collectChannelSkipAlerts,
  loadChannelState,
  saveChannelState,
  makeFacebookAdapter,
  makeBonanzaAdapter,
  makeEtsyAdapter,
  makeTikTokShopAdapter,
  makeWooCommerceAdapter,
  makeAmazonAdapter,
  CHANNEL_STATE_FILE,
};
