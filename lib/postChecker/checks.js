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

const { withRetry } = require("../retry");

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

// The seven stores the post checker covers. `platform` is the poster id used by
// MultiPlatformPoster and the marketplace_listings.marketplace value.
const STORES = Object.freeze([
  { id: "ebay", label: "eBay", platform: "ebay", checkable: true },
  { id: "etsy", label: "Etsy", platform: "etsy", checkable: true },
  {
    id: "amazon",
    label: "Amazon",
    platform: "amazon",
    checkable: false,
    reason: "The Amazon listing read needs the seller ID, which is not stored with the connection yet.",
  },
  {
    id: "tiktok",
    label: "TikTok Shop",
    platform: "tiktok",
    checkable: false,
    reason: "The TikTok Shop product read needs the shop cipher, which is not stored with the connection yet.",
  },
  { id: "facebook", label: "Facebook (Page)", platform: "facebook", checkable: true },
  { id: "instagram", label: "Instagram", platform: "instagram", checkable: true },
  {
    id: "bonanza",
    label: "Bonanza",
    platform: "bonanza",
    checkable: false,
    reason: "No read call for Bonanza is wired yet.",
  },
]);

// Shown on every report. It has no API, so it is never checked automatically.
const FACEBOOK_MARKETPLACE = Object.freeze({
  id: "facebook_marketplace",
  label: "Facebook Marketplace",
  reason: "Facebook Marketplace has no API, so it cannot be checked automatically. Check it by hand.",
});

const STORE_BY_PLATFORM = Object.freeze(Object.fromEntries(STORES.map((s) => [s.platform, s])));

const EBAY_API_BASE = "https://api.ebay.com";
const ETSY_API_BASE = "https://openapi.etsy.com/v3/application";
const FB_GRAPH_BASE = "https://graph.facebook.com/v25.0";
const IG_GRAPH_BASE = "https://graph.instagram.com/v25.0";

function enc(value) {
  return encodeURIComponent(String(value));
}

// ---------------------------------------------------------------------------
// Pure classifiers
// ---------------------------------------------------------------------------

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
    return { state: STATES.LANDED, detail: "Live on Etsy." };
  }
  if (listingState === "draft" || listingState === "edit") {
    return { state: STATES.DRAFT, detail: "Saved on Etsy but not live." };
  }
  if (listingState) {
    return { state: STATES.MISSING, detail: `Etsy reports this listing as ${listingState}.` };
  }
  return { state: STATES.UNVERIFIED, detail: "Etsy did not return a listing state." };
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
};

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
      { sleep: ctx.sleep }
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
  videoVerdict,
  expectedVideoFor,
  checkRecord,
};
