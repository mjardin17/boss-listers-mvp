// lib/postChecker/checks.js
// Read-only checks of posted listings, one call per store, through that store's
// own API. Nothing here writes to a store.
//
// Each adapter takes a context with an injectable fetch and a token source, so
// the tests never touch a real store. Classifiers are pure and exported for tests.
//
// States a store can end up in:
//   landed        live on the store and found there
//   draft         saved on the store but not published
//   missing       we recorded a post, but the store no longer has it
//   failed        the store rejected the post (or rejected it later)
//   unverified    the check itself could not get an answer; nothing is assumed
//   not_checkable the store has no read path wired (see reason); nothing is assumed
//   not_sent      this product was never sent to this store

const { withRetry, isTransientError } = require("../retry");
const { TikTokShopConnector, ShopifyConnector } = require("../channels/apiConnectors");
const { getPinterestApiBase } = require("../socialMediaPosters");

const STATES = Object.freeze({
  LANDED: "landed",
  DRAFT: "draft",
  MISSING: "missing",
  FAILED: "failed",
  UNVERIFIED: "unverified",
  NOT_CHECKABLE: "not_checkable",
  NOT_SENT: "not_sent",
});

const VIDEO_STATES = Object.freeze({
  ATTACHED: "attached",
  NOT_ATTACHED: "not_attached",
  NOT_VERIFIABLE: "not_verifiable",
  NONE_SENT: "none_sent",
});

// The eight stores the post checker covers. `platform` is the poster id used by
// MultiPlatformPoster and the marketplace_listings.marketplace value.
const STORES = Object.freeze([
  { id: "ebay", label: "eBay", platform: "ebay", checkable: true },
  { id: "etsy", label: "Etsy", platform: "etsy", checkable: true },
  { id: "amazon", label: "Amazon", platform: "amazon", checkable: true },
  { id: "tiktok", label: "TikTok Shop", platform: "tiktok", checkable: true },
  { id: "facebook", label: "Facebook (Page)", platform: "facebook", checkable: true },
  { id: "instagram", label: "Instagram", platform: "instagram", checkable: true },
  { id: "bonanza", label: "Bonanza", platform: "bonanza", checkable: true },
  { id: "pinterest", label: "Pinterest", platform: "pinterest", checkable: true },
]);
const FOLLOWER_STORES = Object.freeze([
  { id: "ebay", label: "eBay", platform: "ebay", checkable: true },
  { id: "etsy", label: "Etsy", platform: "etsy", checkable: true },
  { id: "amazon", label: "Amazon", platform: "amazon", checkable: true },
  { id: "tiktok", label: "TikTok Shop", platform: "tiktok", checkable: true },
  { id: "bonanza", label: "Bonanza", platform: "bonanza", checkable: true },
  { id: "shopify", label: "Shopify", platform: "shopify", checkable: true },
  { id: "whatnot", label: "Whatnot", platform: "whatnot", checkable: true },
]);

// Shown on every report. It has no API, so it is never checked automatically.
const FACEBOOK_MARKETPLACE = Object.freeze({
  id: "facebook_marketplace",
  label: "Facebook Marketplace",
  reason: "Facebook Marketplace has no API, so it cannot be checked automatically. Check it by hand.",
});

const STORE_BY_PLATFORM = Object.freeze(Object.fromEntries([...STORES, ...FOLLOWER_STORES].map((s) => [s.platform, s])));

const EBAY_API_BASE = "https://api.ebay.com";
const ETSY_API_BASE = "https://openapi.etsy.com/v3/application";
const FB_GRAPH_BASE = "https://graph.facebook.com/v25.0";
const IG_GRAPH_BASE = "https://graph.instagram.com/v25.0";
const AMAZON_SP_API_BASE = "https://sellingpartnerapi-na.amazon.com";
const AMAZON_US_MARKETPLACE = "ATVPDKIKX0DER";
const TIKTOK_API_BASE = "https://open-api.tiktokglobalshop.com";
const BONANZA_API_URL = "https://api.bonanza.com/api_requests/secure_request";

function enc(value) {
  return encodeURIComponent(String(value));
}

// ---------------------------------------------------------------------------
// Pure classifiers
// ---------------------------------------------------------------------------

function numericPrice(value) {
  const price = typeof value === "object" && value ? value.value ?? value.amount : value;
  const n = Number(price);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function integerQuantity(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}
function classifyEbayOffers(body) {
  const offers = Array.isArray(body && body.offers) ? body.offers : [];
  if (offers.length === 0) {
    return { state: STATES.MISSING, detail: "No eBay offer exists for this SKU any more." };
  }
  const offer = offers[0];
  if (offer.status === "PUBLISHED") {
    return {
      state: STATES.LANDED,
      detail: "Live on eBay.",
      listingId: (offer.listing && offer.listing.listingId) || null,
      actualPrice: numericPrice(offer.pricingSummary?.price || offer.pricingSummary?.originalRetailPrice),
      actualQuantity: integerQuantity(offer.availableQuantity ?? offer.listing?.availableQuantity),
    };
  }
  if (offer.status === "UNPUBLISHED") {
    return { state: STATES.DRAFT, detail: "Saved on eBay but not published." };
  }
  return { state: STATES.MISSING, detail: `eBay reports this offer as ${offer.status || "unknown"}.` };
}

function classifyEtsyListing(body) {
  const listingState = body && body.state;
  if (listingState === "active" || listingState === "sold_out") {
    return { state: STATES.LANDED, detail: "Live on Etsy.", actualPrice: numericPrice(body.price), actualQuantity: integerQuantity(body.quantity), url: body.url || null };
  }
  if (listingState === "draft" || listingState === "edit") {
    return { state: STATES.DRAFT, detail: "Saved on Etsy but not live." };
  }
  if (listingState) {
    return { state: STATES.MISSING, detail: `Etsy reports this listing as ${listingState}.` };
  }
  return { state: STATES.UNVERIFIED, detail: "Etsy did not return a listing state." };
}

/** Amazon Listings Items: BUYABLE means live for sale; DISCOVERABLE alone means saved but not buyable. */
function classifyAmazonItem(body) {
  const summary = Array.isArray(body && body.summaries) ? body.summaries[0] : null;
  if (!summary) return { state: STATES.UNVERIFIED, detail: "Amazon did not return the listing summary." };
  const statuses = Array.isArray(summary.status) ? summary.status : [];
  if (statuses.includes("BUYABLE")) {
    const offer = Array.isArray(body.offers) ? body.offers[0] : null;
    const availability = Array.isArray(body.fulfillmentAvailability) ? body.fulfillmentAvailability : [];
    const actualQuantity = availability.length ? availability.reduce((sum, row) => sum + (integerQuantity(row.quantity) ?? 0), 0) : null;
    return { state: STATES.LANDED, detail: "Live on Amazon.", actualPrice: numericPrice(offer?.price || offer?.listingPrice), actualQuantity };
  }
  if (statuses.includes("DISCOVERABLE")) return { state: STATES.DRAFT, detail: "On Amazon but not buyable yet." };
  return { state: STATES.UNVERIFIED, detail: "Amazon reported this listing without a live status." };
}

/** TikTok Shop product status (202309). ACTIVATE is live; DRAFT is saved only. */
function classifyTikTokProduct(data) {
  const status = data && data.status;
  if (status === "ACTIVATE") return { state: STATES.LANDED, detail: "Live on TikTok Shop." };
  if (status === "DRAFT") return { state: STATES.DRAFT, detail: "Saved on TikTok Shop but not live." };
  if (status === "FAILED") return { state: STATES.FAILED, detail: "TikTok Shop rejected this product." };
  if (status === "SELLER_DEACTIVATED" || status === "PLATFORM_DEACTIVATED" || status === "FREEZED") {
    return { state: STATES.FAILED, detail: "TikTok Shop has deactivated this product." };
  }
  return { state: STATES.UNVERIFIED, detail: `TikTok Shop reported this product as ${status || "unknown"}.` };
}

/**
 * Bonanza getSingleItem (public read, needs only the dev name header). An item that
 * has ended or sold is treated as no longer live (missing).
 */
function classifyBonanzaItem(data) {
  if (!data) return { state: STATES.UNVERIFIED, detail: "Bonanza did not answer the check." };
  if (data.errorMessage) {
    if (/not found|does not exist|invalid item/i.test(data.errorMessage)) {
      return { state: STATES.MISSING, detail: "Bonanza no longer has this item." };
    }
    return { state: STATES.UNVERIFIED, detail: "Bonanza returned an error for this item." };
  }
  const item = data.item;
  if (!item) return { state: STATES.UNVERIFIED, detail: "Bonanza did not return the item." };
  const status = String(item.status || item.sellingState || "").toLowerCase();
  if (/ended|sold|removed|deleted/.test(status)) {
    return { state: STATES.MISSING, detail: "Bonanza shows this item as ended." };
  }
  return { state: STATES.LANDED, detail: "Live on Bonanza." };
}

function classifyFacebookItem(body) {
  if (!body || !body.id) {
    return { state: STATES.UNVERIFIED, detail: "Facebook did not return the catalog item." };
  }
  if (body.review_status === "rejected") {
    return { state: STATES.FAILED, detail: "Facebook rejected this catalog item in review." };
  }
  if (body.visibility === "published") {
    return { state: STATES.LANDED, detail: "Live on Facebook (Page)." };
  }
  if (body.visibility === "staging") {
    return { state: STATES.DRAFT, detail: "Saved on Facebook but not published." };
  }
  return { state: STATES.UNVERIFIED, detail: "Facebook did not report whether this item is published." };
}

function classifyInstagramMedia(body) {
  if (!body || !body.id) {
    return { state: STATES.UNVERIFIED, detail: "Instagram did not return the post." };
  }
  return { state: STATES.LANDED, detail: "Live on Instagram.", mediaType: body.media_type || null };
}

/**
 * Video verdict for one store. `expectedUrl` is the commercial video the poster
 * sent for that store (null when none was made). Only stores whose API exposes
 * the attached media get a real answer; the rest say so instead of guessing.
 */
function videoVerdict(storeId, expectedUrl, facts = {}) {
  if (!expectedUrl) return VIDEO_STATES.NONE_SENT;
  if (storeId === "instagram") {
    return facts.mediaType === "VIDEO" ? VIDEO_STATES.ATTACHED : VIDEO_STATES.NOT_ATTACHED;
  }
  if (storeId === "etsy") {
    if (typeof facts.videoCount !== "number") return VIDEO_STATES.NOT_VERIFIABLE;
    return facts.videoCount > 0 ? VIDEO_STATES.ATTACHED : VIDEO_STATES.NOT_ATTACHED;
  }
  return VIDEO_STATES.NOT_VERIFIABLE;
}

/** Which commercial video the poster sends to each store (mirrors collectMedia). */
function expectedVideoFor(platform, media) {
  if (!media) return null;
  const byPlatform = {
    tiktok: media.commercialTikTokUrl,
    facebook: media.commercialFacebookUrl,
    instagram: media.commercialInstagramUrl,
  };
  return byPlatform[platform] || media.videoUrl || null;
}

// ---------------------------------------------------------------------------
// Network helper
// ---------------------------------------------------------------------------

class StoreCheckError extends Error {
  constructor(message, httpStatus, userMessage) {
    super(message);
    this.httpStatus = httpStatus;
    this.userMessage = userMessage || null;
  }
}

/** GET JSON. Returns { notFound: true } for a listing the store no longer has. */
async function getJson(fetchImpl, url, headers) {
  const res = await fetchImpl(url, { method: "GET", headers: { Accept: "application/json", ...headers } });
  if (res.status === 404) return { notFound: true };
  if (res.status === 400) {
    // Graph returns 400 "does not exist" for a deleted object.
    const text = await res.text();
    if (/does not exist|Unsupported get request/i.test(text)) return { notFound: true };
    throw new StoreCheckError("Store rejected the check request", 400);
  }
  if (!res.ok) throw new StoreCheckError("Store rejected the check request", res.status);
  return { body: await res.json() };
}

// ---------------------------------------------------------------------------
// Adapters: one per checkable store. Each returns { state, detail, videoState, listingId? }
// ---------------------------------------------------------------------------

const ADAPTERS = {
  async ebay(record, ctx) {
    const token = await ctx.token("ebay", ctx.tenantId);
    const url = `${EBAY_API_BASE}/sell/inventory/v1/offer?sku=${enc(record.sku)}&marketplace_id=EBAY_US`;
    const got = await getJson(ctx.fetch, url, { Authorization: `Bearer ${token}` });
    const verdict = got.notFound ? { state: STATES.MISSING, detail: "eBay no longer has an offer for this SKU." } : classifyEbayOffers(got.body);
    return { ...verdict, videoState: videoVerdict("ebay", record.video_url) };
  },

  async etsy(record, ctx) {
    if (!record.listing_id) {
      return { state: STATES.UNVERIFIED, detail: "No Etsy listing ID was saved for this post.", videoState: VIDEO_STATES.NOT_VERIFIABLE };
    }
    const token = await ctx.token("etsy", ctx.tenantId);
    const keystring = ctx.env.ETSY_KEYSTRING;
    const secret = ctx.env.ETSY_SHARED_SECRET;
    if (!keystring || !secret) throw new StoreCheckError("Etsy keys missing", null, "Etsy is not configured on this server, so the check cannot run.");
    const headers = { Authorization: `Bearer ${token}`, "x-api-key": `${keystring}:${secret}` };
    const listing = await getJson(ctx.fetch, `${ETSY_API_BASE}/listings/${enc(record.listing_id)}`, headers);
    if (listing.notFound) {
      return { state: STATES.MISSING, detail: "Etsy no longer has this listing.", videoState: videoVerdict("etsy", record.video_url) };
    }
    const verdict = classifyEtsyListing(listing.body);
    let videoCount;
    if (record.video_url) {
      const videos = await getJson(ctx.fetch, `${ETSY_API_BASE}/listings/${enc(record.listing_id)}/videos`, headers);
      if (!videos.notFound && videos.body) {
        videoCount = typeof videos.body.count === "number" ? videos.body.count : (videos.body.results || []).length;
      }
    }
    return { ...verdict, videoState: videoVerdict("etsy", record.video_url, { videoCount }) };
  },

  async facebook(record, ctx) {
    const token = ctx.env.FB_ACCESS_TOKEN;
    if (!token) throw new StoreCheckError("Facebook token missing", null, "Facebook is not configured on this server, so the check cannot run.");
    const got = await getJson(ctx.fetch, `${FB_GRAPH_BASE}/${enc(record.listing_id)}?fields=id,visibility,review_status`, {
      Authorization: `Bearer ${token}`,
    });
    const verdict = got.notFound ? { state: STATES.MISSING, detail: "Facebook no longer has this item." } : classifyFacebookItem(got.body);
    return { ...verdict, videoState: videoVerdict("facebook", record.video_url) };
  },

  async amazon(record, ctx) {
    const meta = await ctx.connection("amazon", ctx.tenantId);
    const sellerId = meta && (meta.sellerId || meta.seller_id);
    if (!sellerId) {
      throw new StoreCheckError("Amazon seller ID missing", null, "Amazon's seller ID is not on record for this connection. Reconnect Amazon to save it, then check again.");
    }
    const token = await ctx.token("amazon", ctx.tenantId);
    const marketplace = ctx.env.AMAZON_MARKETPLACE_ID || AMAZON_US_MARKETPLACE;
    const url = `${AMAZON_SP_API_BASE}/listings/2021-08-01/items/${enc(sellerId)}/${enc(record.sku)}?marketplaceIds=${enc(marketplace)}&includedData=summaries,offers,fulfillmentAvailability`;
    const got = await getJson(ctx.fetch, url, { "x-amz-access-token": token });
    const verdict = got.notFound ? { state: STATES.MISSING, detail: "Amazon no longer has this listing." } : classifyAmazonItem(got.body);
    return { ...verdict, videoState: videoVerdict("amazon", record.video_url) };
  },

  async tiktok(record, ctx) {
    const meta = await ctx.connection("tiktok", ctx.tenantId);
    const cipher = meta && meta.shopCipher;
    if (!cipher) {
      throw new StoreCheckError("TikTok shop cipher missing", null, "TikTok Shop's shop details are not on record for this connection. Reconnect TikTok Shop, then check again.");
    }
    if (!record.listing_id) {
      return { state: STATES.UNVERIFIED, detail: "No TikTok Shop product ID was saved for this post.", videoState: VIDEO_STATES.NOT_VERIFIABLE };
    }
    const token = await ctx.token("tiktok", ctx.tenantId);
    const pathname = `/product/202309/products/${enc(record.listing_id)}`;
    const query = TikTokShopConnector._signedQuery(pathname, { shop_cipher: cipher });
    const got = await getJson(ctx.fetch, `${TIKTOK_API_BASE}${pathname}?${query.toString()}`, { "x-tts-access-token": token });
    if (got.notFound) {
      return { state: STATES.MISSING, detail: "TikTok Shop no longer has this product.", videoState: videoVerdict("tiktok", record.video_url) };
    }
    if (!got.body || got.body.code !== 0) {
      throw new StoreCheckError("TikTok Shop refused the check", 200, `TikTok Shop did not return this product${got.body && got.body.message ? ` (${got.body.message})` : ""}.`);
    }
    const data = got.body.data;
    const verdict = classifyTikTokProduct(data);
    const skus = Array.isArray(data?.skus) ? data.skus : [];
    const skuRow = skus.find((row) => String(row.seller_sku || row.sku || "") === String(record.sku)) || skus[0];
    const inventory = Array.isArray(skuRow?.inventory) ? skuRow.inventory : [];
    const quantity = inventory.length ? inventory.reduce((sum, row) => sum + (integerQuantity(row.quantity) ?? 0), 0) : integerQuantity(skuRow?.quantity);
    const price = numericPrice(skuRow?.price?.sale_price || skuRow?.price?.amount || skuRow?.price);
    return { ...verdict, actualPrice: price, actualQuantity: quantity, videoState: videoVerdict("tiktok", record.video_url) };
  },

  async bonanza(record, ctx) {
    if (!record.listing_id) {
      return { state: STATES.UNVERIFIED, detail: "No Bonanza item ID was saved for this post.", videoState: VIDEO_STATES.NOT_VERIFIABLE };
    }
    if (!ctx.env.BONANZA_DEV_ID) {
      throw new StoreCheckError("Bonanza dev id missing", null, "Bonanza is not configured on this server, so the check cannot run.");
    }
    const got = await postJson(
      ctx.fetch,
      BONANZA_API_URL,
      { "X-BONANZLE-API-DEV-NAME": ctx.env.BONANZA_DEV_ID },
      { getSingleItemRequest: { itemId: String(record.listing_id) } },
    );
    const data = got.body && got.body.getSingleItemResponse;
    return { ...classifyBonanzaItem(data), actualPrice: numericPrice(data?.item?.price), actualQuantity: integerQuantity(data?.item?.quantity), videoState: videoVerdict("bonanza", record.video_url) };
  },

  async shopify(record, ctx) {
    if (!record.listing_id) return { state: STATES.UNVERIFIED, detail: "No Shopify product ID was saved for this post.", videoState: VIDEO_STATES.NOT_VERIFIABLE };
    const connector = new ShopifyConnector();
    const access = await connector._getAccessToken(ctx.tenantId);
    const token = access?.token;
    let origin = access?.accountIdentifier;
    if (!origin && ctx.env.SHOPIFY_STORE_URL) origin = ctx.env.SHOPIFY_STORE_URL;
    if (!token || !origin) throw new StoreCheckError("Shopify connection missing", null, "Shopify has no usable tenant token or store URL.");
    origin = ShopifyConnector.normalizeStoreOrigin(origin);
    const got = await getJson(ctx.fetch, `${origin}/admin/api/2024-10/products/${enc(record.listing_id)}.json?fields=id,status,handle,variants`, { "X-Shopify-Access-Token": token });
    if (got.notFound) return { state: STATES.MISSING, detail: "Shopify no longer has this product.", videoState: videoVerdict("shopify", record.video_url) };
    const product = got.body?.product;
    if (!product || product.status !== "active") return { state: product ? STATES.DRAFT : STATES.UNVERIFIED, detail: product ? `Shopify product is ${product.status || "not active"}.` : "Shopify returned no product.", videoState: videoVerdict("shopify", record.video_url) };
    const variant = (product.variants || []).find((row) => String(row.sku || "") === String(record.sku));
    if (!variant) return { state: STATES.FAILED, detail: "Shopify product is live but has no variant matching the recorded SKU.", videoState: videoVerdict("shopify", record.video_url) };
    return { state: STATES.LANDED, detail: "Live on Shopify.", actualPrice: numericPrice(variant.price), actualQuantity: integerQuantity(variant.inventory_quantity), url: product.online_store_url || null, videoState: videoVerdict("shopify", record.video_url) };
  },

  async whatnot(record) {
    return { state: STATES.UNVERIFIED, detail: "Whatnot's configured connector has no read-only listing endpoint, so live price and stock cannot be verified. No status is assumed.", videoState: VIDEO_STATES.NOT_VERIFIABLE };
  },

  async instagram(record, ctx) {
    const token = ctx.env.IG_ACCESS_TOKEN;
    if (!token) throw new StoreCheckError("Instagram token missing", null, "Instagram is not configured on this server, so the check cannot run.");
    const got = await getJson(ctx.fetch, `${IG_GRAPH_BASE}/${enc(record.listing_id)}?fields=id,media_type,permalink`, {
      Authorization: `Bearer ${token}`,
    });
    if (got.notFound) {
      return { state: STATES.MISSING, detail: "Instagram no longer has this post.", videoState: videoVerdict("instagram", record.video_url) };
    }
    const verdict = classifyInstagramMedia(got.body);
    return { ...verdict, videoState: videoVerdict("instagram", record.video_url, { mediaType: verdict.mediaType }) };
  },

  async pinterest(record, ctx) {
    if (!record.listing_id) return { state: STATES.UNVERIFIED, detail: "No Pinterest Pin ID was saved for this item.", videoState: VIDEO_STATES.NOT_VERIFIABLE };
    const token = await ctx.token("pinterest", ctx.tenantId);
    const got = await getJson(ctx.fetch, `${getPinterestApiBase(ctx.env.PINTEREST_API_ENV)}/pins/${enc(record.listing_id)}?pin_fields=id,board_id,link,title,alt_text`, {
      Authorization: `Bearer ${token}`,
    });
    if (got.notFound) return { state: STATES.MISSING, detail: "Pinterest no longer has this Pin.", videoState: VIDEO_STATES.NONE_SENT };
    if (!got.body?.id || String(got.body.id) !== String(record.listing_id)) {
      return { state: STATES.UNVERIFIED, detail: "Pinterest did not return the recorded Pin ID.", videoState: VIDEO_STATES.NOT_VERIFIABLE };
    }
    return {
      state: STATES.LANDED,
      detail: "Pin found on Pinterest.",
      url: `https://www.pinterest.com/pin/${got.body.id}/`,
      boardId: got.body.board_id ? String(got.body.board_id) : null,
      storeLink: got.body.link || null,
      videoState: VIDEO_STATES.NONE_SENT,
    };
  },
};

/** POST JSON for a store read. Returns { body, status }. */
async function postJson(fetchImpl, url, headers, payload) {
  const res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload) });
  if (!res.ok) throw new StoreCheckError("Store rejected the check request", res.status);
  return { body: await res.json().catch(() => null) };
}

/**
 * Checks one post record against its store. Never throws: any failure to get
 * an answer comes back as `unverified`, so nothing is ever assumed live.
 */
async function checkRecord(record, ctx) {
  const store = STORE_BY_PLATFORM[record.marketplace];
  if (!store) {
    return { state: STATES.NOT_CHECKABLE, detail: "Unknown store.", videoState: VIDEO_STATES.NOT_VERIFIABLE };
  }
  if (!store.checkable) {
    return { state: STATES.NOT_CHECKABLE, detail: store.reason, videoState: VIDEO_STATES.NOT_VERIFIABLE };
  }
  let attempts = 0;
  try {
    // Transient store errors (5xx, timeouts) are retried with backoff. Reads
    // only, so a retry can never create a second listing.
    const verdict = await withRetry(
      () => {
        attempts += 1;
        return ADAPTERS[store.id](record, ctx);
      },
      // A StoreCheckError with no HTTP status is a setup or missing-data problem
      // (no key, no seller ID), so retrying cannot help. Network errors still retry.
      { sleep: ctx.sleep, shouldRetry: (err) => (err instanceof StoreCheckError && !err.httpStatus ? false : isTransientError(err)) }
    );
    return { ...verdict, attempts };
  } catch (err) {
    const status = err.httpStatus ? ` (HTTP ${err.httpStatus})` : "";
    const refused = err.httpStatus === 401 || err.httpStatus === 403;
    const tries = attempts > 1 ? ` Tried ${attempts} times.` : "";
    return {
      state: STATES.UNVERIFIED,
      detail: refused
        ? `${store.label} refused the saved login${status}. Reconnect the store.`
        : (err.userMessage || `Could not check ${store.label}${status}. Nothing was changed; try again.`) + tries,
      videoState: VIDEO_STATES.NOT_VERIFIABLE,
      attempts,
      connectionIssue: refused ? "needs_reconnect" : null,
    };
  }
}

module.exports = {
  STATES,
  VIDEO_STATES,
  STORES,
  FACEBOOK_MARKETPLACE,
  STORE_BY_PLATFORM,
  StoreCheckError,
  classifyEbayOffers,
  classifyEtsyListing,
  classifyFacebookItem,
  classifyInstagramMedia,
  classifyAmazonItem,
  classifyTikTokProduct,
  classifyBonanzaItem,
  videoVerdict,
  expectedVideoFor,
  checkRecord,
};
