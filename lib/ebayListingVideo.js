"use strict";

// lib/ebayListingVideo.js
// Official eBay listing-video pipeline:
//   1. Pick a commercial made for the item or Josh's own video file (keeping original).
//   2. Enforce Base Set 2 Charizard 4/130 hard block + exact listing/video approval binding.
//   3. Convert wrong size/type with ffmpeg (keeping original untouched).
//   4. Read listing BEFORE from its owning official API (Inventory API or Trading API),
//      refuse sold/ended/multi-variation/auction/unconfirmed-site listings.
//   5. Run idempotent Media API upload (createVideo -> uploadVideo -> getVideo until LIVE)
//      so timeouts or restarts never upload twice or leave two jobs running.
//   6. Attach ONLY the videoId via the SAME official API that created the listing.
//   7. Read listing AFTER and compare title, price, quantity, photos, description, policies.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { EbayConnector } = require("./channels/apiConnectors");
const { listCommercials, COMMERCIALS_DIR } = require("./commercialFiles");
const { commercialFileName } = require("./commercialMaker");
const { resolveConfined, publicRoots } = require("./safePaths");
const { checkBlockedItem } = require("./blockedItems");
const { prepareVideoForEbay, probeVideo, evaluateVideoForEbay, sha256File } = require("./ebayVideoPrep");
const statusConfig = require("../config/ebay-video-status.json");

const SEND_VIDEO_CONFIRM = "SEND_VIDEO_TO_EBAY";
const ACTIVE_JOB_STATUSES = new Set(["preparing", "uploading", "checking", "attaching"]);
const CONFIRMED_MARKETPLACES = new Set(statusConfig.rules.supportedSites.value.confirmedMarketplaces || ["EBAY_US"]);
const DEFAULT_UPLOADS_DIR = path.join(COMMERCIALS_DIR, "uploads");
const DEFAULT_JOBS_FILE = path.join(process.cwd(), "data", "ebay-listing-video-jobs.json");
const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const APPROVAL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi|m4v)$/i;

const ACTIVE_RUNS = new Map();

function cleanStr(v) {
  return typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
}

function makeListingKey({ listingId, sku, offerId } = {}) {
  const id = cleanStr(listingId);
  if (id) return `listing:${id}`;
  const off = cleanStr(offerId);
  if (off) return `offer:${off}`;
  const s = cleanStr(sku);
  if (s) return `sku:${s}`;
  return "";
}

function makeIdempotencyKey({ tenantId, listingKey, sourceVideoSha256 }) {
  return crypto
    .createHash("sha256")
    .update(`${cleanStr(tenantId)}|${cleanStr(listingKey)}|${cleanStr(sourceVideoSha256)}`)
    .digest("hex");
}

function normalizeMoneyValue(value) {
  if (value == null || value === "") return null;
  const raw = typeof value === "object" ? value["#text"] ?? value.value : value;
  const n = Number(raw);
  return Number.isFinite(n) ? (Math.round(n * 100) / 100).toFixed(2) : null;
}

function normalizeTextForDiff(value) {
  return String(value ?? "").replace(/\r\n/g, "\n").trim();
}

function toArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

// ── Commercial & Local Video Discovery ───────────────────────────────────

function slugifyToken(value) {
  return cleanStr(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isCommercialForItem(fileName, listing = {}) {
  const lower = String(fileName || "").toLowerCase();
  const expected = commercialFileName({
    slug: listing.slug || "",
    sku: listing.sku || "",
  }).toLowerCase();
  if (expected && expected !== "item_reel_9_16.mp4" && lower === expected) return true;

  const tokens = [
    slugifyToken(listing.sku),
    slugifyToken(listing.slug),
    cleanStr(listing.listingId).toLowerCase(),
  ].filter((t) => t && t.length >= 3);

  const stem = slugifyToken(path.basename(fileName, path.extname(fileName)));
  return tokens.some((token) => stem === token || stem.startsWith(`${token}-`) || stem.includes(`-${token}-`) || stem.endsWith(`-${token}`));
}

function listUploadedVideos(uploadsDir = DEFAULT_UPLOADS_DIR) {
  let names;
  try {
    names = fs.readdirSync(uploadsDir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!VIDEO_EXT_RE.test(name)) continue;
    const full = path.join(uploadsDir, name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size <= 0) continue;
      out.push({
        name,
        source: "upload",
        relativePath: `/commercials/uploads/${name}`,
        previewUrl: `/commercials/uploads/${encodeURIComponent(name)}`,
        bytes: stat.size,
        modified: stat.mtime.toISOString(),
      });
    } catch {
      // skip unreadable
    }
  }
  return out.sort((a, b) => (a.modified < b.modified ? 1 : -1));
}

function listVideosForListing(listing = {}, { commercialsDir = COMMERCIALS_DIR, uploadsDir = DEFAULT_UPLOADS_DIR } = {}) {
  const commercials = listCommercials(commercialsDir).map((c) => ({
    name: c.name,
    source: "commercial",
    relativePath: `/commercials/${c.name}`,
    previewUrl: `/commercials/${encodeURIComponent(c.name)}`,
    bytes: c.bytes,
    modified: c.modified,
    forThisItem: isCommercialForItem(c.name, listing),
  }));
  const uploads = listUploadedVideos(uploadsDir).map((u) => ({
    ...u,
    forThisItem: isCommercialForItem(u.name, listing),
  }));
  const all = [...commercials, ...uploads];
  all.sort((a, b) => {
    if (a.forThisItem !== b.forThisItem) return a.forThisItem ? -1 : 1;
    return a.modified < b.modified ? 1 : -1;
  });
  return {
    forThisItem: all.filter((v) => v.forThisItem),
    otherVideos: all.filter((v) => !v.forThisItem),
    all,
  };
}

function resolveAllowedVideoPath(videoPath, { allowedRoots } = {}) {
  if (typeof videoPath !== "string" || !videoPath.trim()) return null;
  const roots = allowedRoots || publicRoots("commercials", "uploads");
  const resolved = resolveConfined(videoPath.trim(), roots);
  if (!resolved || !VIDEO_EXT_RE.test(resolved)) return null;
  return resolved;
}

// ── Exact Owner Approval Gate ────────────────────────────────────────────

function verifyVideoApproval({ approval, listingKey, sourceVideoSha256, nowMs = Date.now() }) {
  if (!approval || typeof approval !== "object") {
    return { ok: false, reason: "Josh must approve this exact video for this exact listing before anything goes to eBay." };
  }
  if (approval.approved !== true) {
    return { ok: false, reason: "Check the yes box confirming this exact video and listing before sending." };
  }
  if (approval.confirm !== SEND_VIDEO_CONFIRM) {
    return { ok: false, reason: `Explicit send confirmation (${SEND_VIDEO_CONFIRM}) is required before calling eBay.` };
  }
  if (!cleanStr(approval.approvedBy)) {
    return { ok: false, reason: "Owner identity is required on the approval." };
  }
  const approvedAtMs = Date.parse(cleanStr(approval.approvedAt));
  if (!Number.isFinite(approvedAtMs) || approvedAtMs > nowMs + 5 * 60 * 1000 || nowMs - approvedAtMs > APPROVAL_MAX_AGE_MS) {
    return { ok: false, reason: "Approval timestamp is missing or expired. Preview and approve again." };
  }
  if (cleanStr(approval.approvedListingKey) !== cleanStr(listingKey)) {
    return { ok: false, reason: "The listing changed after approval. Review and approve this exact listing before sending." };
  }
  if (cleanStr(approval.approvedVideoSha256).toLowerCase() !== cleanStr(sourceVideoSha256).toLowerCase()) {
    return { ok: false, reason: "The video file changed after approval. Watch and approve this exact video before sending." };
  }
  return { ok: true };
}

// ── Listing Snapshots, Eligibility, & Before/After Diff ──────────────────

function snapshotInventoryListing(sku, inventoryItem, offer = null) {
  const product = inventoryItem?.product || {};
  const shipAvail = inventoryItem?.availability?.shipToLocationAvailability || {};
  const policies = offer?.listingPolicies || {};
  const rawVideoIds = Array.isArray(product.videoIds) ? product.videoIds.map(String) : [];
  const rawImages = Array.isArray(product.imageUrls) ? product.imageUrls.map(String) : [];
  const hasGroup =
    (Array.isArray(inventoryItem?.groupIds) && inventoryItem.groupIds.length > 0) ||
    Boolean(inventoryItem?.inventoryItemGroupKey) ||
    Boolean(offer?.inventoryItemGroupKey);
  const priceVal = normalizeMoneyValue(offer?.pricingSummary?.price?.value);
  const currency = cleanStr(offer?.pricingSummary?.price?.currency) || null;
  const qty = offer?.availableQuantity != null ? Number(offer.availableQuantity) : shipAvail?.quantity != null ? Number(shipAvail.quantity) : null;

  return {
    api: "inventory",
    listingId: cleanStr(offer?.listing?.listingId || offer?.listingId) || null,
    sku: cleanStr(sku || inventoryItem?.sku || offer?.sku) || null,
    offerId: cleanStr(offer?.offerId) || null,
    marketplaceId: cleanStr(offer?.marketplaceId) || "EBAY_US",
    status: cleanStr(offer?.listing?.listingStatus || offer?.status || "ACTIVE"),
    offerStatus: cleanStr(offer?.status || ""),
    listingType: cleanStr(offer?.format || "FIXED_PRICE"),
    hasVariations: hasGroup,
    title: normalizeTextForDiff(product.title),
    description: normalizeTextForDiff(offer?.listingDescription ?? product.description ?? ""),
    itemDescription: normalizeTextForDiff(product.description ?? ""),
    price: { value: priceVal, currency },
    quantity: Number.isFinite(qty) ? qty : null,
    photos: rawImages,
    condition: cleanStr(inventoryItem?.condition || ""),
    policies: {
      fulfillmentPolicyId: cleanStr(policies.fulfillmentPolicyId) || null,
      paymentPolicyId: cleanStr(policies.paymentPolicyId) || null,
      returnPolicyId: cleanStr(policies.returnPolicyId) || null,
      merchantLocationKey: cleanStr(offer?.merchantLocationKey) || null,
    },
    videoIds: rawVideoIds,
  };
}

function snapshotTradingListing(item) {
  const listingId = cleanStr(item?.ItemID) || null;
  const sku = cleanStr(item?.SKU) || null;
  const sellingStatus = item?.SellingStatus || {};
  const listingStatus = cleanStr(sellingStatus.ListingStatus || "");
  const totalQty = item?.Quantity != null ? Number(item.Quantity) : null;
  const soldQty = sellingStatus.QuantitySold != null ? Number(sellingStatus.QuantitySold) : 0;
  const availableQty = totalQty != null && Number.isFinite(totalQty) ? Math.max(0, totalQty - (Number.isFinite(soldQty) ? soldQty : 0)) : null;

  const rawPrice = item?.StartPrice ?? sellingStatus.CurrentPrice;
  const priceValue = normalizeMoneyValue(rawPrice);
  const currency = cleanStr(
    (rawPrice && typeof rawPrice === "object" ? rawPrice["@_currencyID"] : null) ||
      item?.Currency ||
      "USD"
  ) || null;

  const picUrls = toArray(item?.PictureDetails?.PictureURL).map((u) => cleanStr(u)).filter(Boolean);
  const gallery = cleanStr(item?.PictureDetails?.GalleryURL);
  const photos = picUrls.length ? picUrls : gallery ? [gallery] : [];

  const sellerProfiles = item?.SellerProfiles || {};
  const videoIds = toArray(item?.VideoDetails?.VideoID).map((v) => cleanStr(v)).filter(Boolean);

  const hasVariations = Boolean(
    item?.Variations &&
      (toArray(item.Variations.Variation).length > 0 || item.Variations.VariationSpecificsSet)
  );

  const siteRaw = cleanStr(item?.Site || "US");
  const marketplaceId = siteRaw.toUpperCase() === "US" || siteRaw.toUpperCase() === "EBAY_US" ? "EBAY_US" : `EBAY_${siteRaw.toUpperCase()}`;

  return {
    api: "trading",
    listingId,
    sku,
    offerId: null,
    marketplaceId,
    status: listingStatus || "UNKNOWN",
    offerStatus: "",
    listingType: cleanStr(item?.ListingType || ""),
    hasVariations,
    title: normalizeTextForDiff(item?.Title),
    description: normalizeTextForDiff(item?.Description),
    itemDescription: normalizeTextForDiff(item?.Description),
    price: { value: priceValue, currency },
    quantity: availableQty,
    totalQuantity: totalQty,
    quantitySold: Number.isFinite(soldQty) ? soldQty : 0,
    photos,
    condition: cleanStr(item?.ConditionID ?? item?.ConditionDisplayName ?? ""),
    policies: {
      fulfillmentPolicyId: cleanStr(sellerProfiles?.SellerShippingProfile?.ShippingProfileID) || null,
      paymentPolicyId: cleanStr(sellerProfiles?.SellerPaymentProfile?.PaymentProfileID) || null,
      returnPolicyId: cleanStr(sellerProfiles?.SellerReturnProfile?.ReturnProfileID) || null,
      merchantLocationKey: cleanStr(item?.PostalCode || item?.Location) || null,
    },
    videoIds,
  };
}

function validateListingEligibleForVideo(listingState, callerMeta = {}) {
  const snapshot = listingState?.snapshot;
  if (!snapshot) {
    return {
      ok: false,
      code: "listing_not_found",
      reason: "Could not read this listing from eBay's official Inventory API or Trading API.",
    };
  }

  // Hard block: Base Set 2 Charizard 4/130 is never listed, changed, or given a video.
  const blocked = checkBlockedItem({
    callerMeta,
    snapshot,
    rawInventoryItem: listingState.rawInventoryItem,
    rawOffer: listingState.rawOffer,
    rawTradingItem: listingState.rawTradingItem,
  });
  if (blocked.blocked) {
    return { ok: false, code: "blocked_item", reason: blocked.reason };
  }

  // Confirmed marketplace check.
  if (snapshot.marketplaceId && !CONFIRMED_MARKETPLACES.has(snapshot.marketplaceId)) {
    return {
      ok: false,
      code: "unconfirmed_marketplace",
      reason: `Listing marketplace ${snapshot.marketplaceId} is not confirmed for eBay Media API videos. Only ${[...CONFIRMED_MARKETPLACES].join(", ")} is confirmed.`,
    };
  }

  // Sold / ended / out-of-stock refusal.
  const statusUpper = cleanStr(snapshot.status).toUpperCase();
  const offerStatusUpper = cleanStr(snapshot.offerStatus).toUpperCase();
  const endedStatuses = new Set(["COMPLETED", "ENDED", "SOLD", "OUT_OF_STOCK", "INACTIVE", "CUSTOM", "CUSTOMCODE"]);
  if (endedStatuses.has(statusUpper) || endedStatuses.has(offerStatusUpper)) {
    return {
      ok: false,
      code: "listing_sold_or_ended",
      reason: `This listing is ${snapshot.status} and cannot be given a video. Sold or ended items are refused.`,
    };
  }
  if (snapshot.quantity != null && snapshot.quantity <= 0) {
    return {
      ok: false,
      code: "listing_sold_or_ended",
      reason: "This listing has 0 available quantity (sold out or ended) and cannot be given a video.",
    };
  }

  // Multi-variation refusal (confirmed by eBay docs: multi-variation does not support videos).
  if (snapshot.hasVariations) {
    return {
      ok: false,
      code: "unsupported_listing_type",
      reason: "Multi-variation listings do not support eBay listing videos. Refusing to change this listing.",
    };
  }

  // Listing format safety: only single-item fixed-price listings.
  if (snapshot.api === "inventory") {
    if (snapshot.listingType && snapshot.listingType.toUpperCase() !== "FIXED_PRICE") {
      return {
        ok: false,
        code: "unsupported_listing_type",
        reason: `Inventory listing format "${snapshot.listingType}" cannot safely take a video. Only single fixed-price listings are supported.`,
      };
    }
    if (!listingState.rawInventoryItem?.product?.title) {
      return {
        ok: false,
        code: "incomplete_inventory_item",
        reason: "Could not read the complete Inventory API product details; refusing to replace the item so nothing can be lost.",
      };
    }
  } else if (snapshot.api === "trading") {
    if (statusUpper !== "ACTIVE") {
      return {
        ok: false,
        code: "listing_sold_or_ended",
        reason: `Trading API listing status is "${snapshot.status}" (not Active). Sold or ended items are refused.`,
      };
    }
    const allowedTradingTypes = new Set(["FIXEDPRICEITEM", "STORESFIXEDPRICE"]);
    if (!allowedTradingTypes.has(cleanStr(snapshot.listingType).toUpperCase())) {
      return {
        ok: false,
        code: "unsupported_listing_type",
        reason: `Listing type "${snapshot.listingType || "unknown"}" (such as an auction or classified) cannot safely take a video revision. Only single fixed-price listings are supported.`,
      };
    }
  } else {
    return {
      ok: false,
      code: "unsupported_listing_api",
      reason: "Could not determine which official eBay API owns this listing.",
    };
  }

  return { ok: true };
}

function compareListingSnapshots(before, after, expectedVideoId) {
  const unexpectedChanges = [];
  const check = (field, beforeVal, afterVal) => {
    if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
      unexpectedChanges.push({ field, before: beforeVal, after: afterVal });
    }
  };

  check("title", before.title, after.title);
  check("description", before.description, after.description);
  check("itemDescription", before.itemDescription, after.itemDescription);
  check("price", before.price, after.price);
  check("quantity", before.quantity, after.quantity);
  check("photos", before.photos, after.photos);
  check("condition", before.condition, after.condition);
  check("policies", before.policies, after.policies);

  const afterVideos = Array.isArray(after.videoIds) ? after.videoIds : [];
  const videoAttached = afterVideos.length === 1 && afterVideos[0] === String(expectedVideoId);
  if (!videoAttached) {
    unexpectedChanges.push({
      field: "videoIds",
      before: [String(expectedVideoId)],
      after: afterVideos,
    });
  }

  return {
    ok: unexpectedChanges.length === 0 && videoAttached,
    videoAttached,
    unexpectedChanges,
  };
}

/**
 * Reads a listing using the exact official API that created it.
 * Checks Inventory API first (when a non-synthetic SKU or offerId is present);
 * falls back to Trading API GetItem when the listing does not exist in Inventory API.
 */
async function readListingState(listingRef, { connector, tenantId, fetchImpl = fetch, tradingUrl } = {}) {
  const sku = cleanStr(listingRef?.sku);
  const offerId = cleanStr(listingRef?.offerId);
  const listingId = cleanStr(listingRef?.listingId);
  const forceTrading = listingRef?.listedOnEbay === true && !offerId && /^ebay-\d+$/.test(sku);

  if (sku && !forceTrading) {
    const invItem = await connector.getInventoryItem(sku, { tenantId, fetchImpl });
    if (invItem) {
      let offer = null;
      if (offerId) {
        offer = await connector.getOffer(offerId, { tenantId, fetchImpl });
      }
      if (!offer) {
        const offers = await connector.getOffersForSku(sku, { tenantId, fetchImpl }).catch((err) => {
          if (err?.missingPermission || err?.statusCode === 401 || err?.statusCode === 403) throw err;
          return [];
        });
        offer =
          (listingId && offers.find((o) => cleanStr(o?.listing?.listingId || o?.listingId) === listingId)) ||
          (offerId && offers.find((o) => cleanStr(o?.offerId) === offerId)) ||
          offers[0] ||
          null;
      }
      return {
        api: "inventory",
        rawInventoryItem: invItem,
        rawOffer: offer,
        rawTradingItem: null,
        snapshot: snapshotInventoryListing(sku, invItem, offer),
      };
    }
  }

  if (listingId) {
    const item = await connector.getTradingItem(listingId, { tenantId, fetchImpl, tradingUrl });
    if (item) {
      return {
        api: "trading",
        rawInventoryItem: null,
        rawOffer: null,
        rawTradingItem: item,
        snapshot: snapshotTradingListing(item),
      };
    }
  }

  return null;
}

// ── Durable Job Store (Local Atomic JSON + Optional Supabase Table) ──────

function readJsonStore(filePath) {
  try {
    if (!fs.existsSync(filePath)) return { jobs: [] };
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return { jobs: Array.isArray(parsed?.jobs) ? parsed.jobs : [] };
  } catch {
    return { jobs: [] };
  }
}

function writeJsonStoreAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temp, filePath);
}

function createVideoJobStore({ filePath = DEFAULT_JOBS_FILE } = {}) {
  return {
    async getByIdempotencyKey(tenantId, idempotencyKey) {
      const state = readJsonStore(filePath);
      return state.jobs.find((j) => j.tenantId === tenantId && j.idempotencyKey === idempotencyKey) || null;
    },
    async getActiveForListing(tenantId, listingKey) {
      const state = readJsonStore(filePath);
      return (
        state.jobs.find(
          (j) => j.tenantId === tenantId && j.listingKey === listingKey && ACTIVE_JOB_STATUSES.has(j.status)
        ) || null
      );
    },
    async getLatestForListing(tenantId, listingKey) {
      const state = readJsonStore(filePath);
      const matching = state.jobs
        .filter((j) => j.tenantId === tenantId && j.listingKey === listingKey)
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
      return matching[0] || null;
    },
    async saveJob(job) {
      const state = readJsonStore(filePath);
      const nowIso = new Date().toISOString();
      const record = { ...job, updatedAt: nowIso, createdAt: job.createdAt || nowIso };

      // Enforce single active job per (tenantId, listingKey) at persistence layer.
      if (ACTIVE_JOB_STATUSES.has(record.status)) {
        const conflict = state.jobs.find(
          (j) =>
            j.tenantId === record.tenantId &&
            j.listingKey === record.listingKey &&
            j.idempotencyKey !== record.idempotencyKey &&
            ACTIVE_JOB_STATUSES.has(j.status)
        );
        if (conflict) {
          throw Object.assign(
            new Error(`Another video job (${conflict.sourceVideoName}) is already running for this listing.`),
            { code: "job_already_running", statusCode: 409, activeJob: conflict }
          );
        }
      }

      const idx = state.jobs.findIndex(
        (j) => j.tenantId === record.tenantId && j.idempotencyKey === record.idempotencyKey
      );
      if (idx >= 0) state.jobs[idx] = record;
      else state.jobs.push(record);

      writeJsonStoreAtomic(filePath, state);
      return record;
    },
  };
}

// ── Step Summary Helper for UI ───────────────────────────────────────────

function buildStepView(job) {
  if (!job) return [];
  const status = job.status;
  const failed = status === "failed" || status === "failed_permission";
  const hasUpload = Boolean(job.uploadedAt);
  const isChecking = status === "checking" || Boolean(job.ebayVideoStatus === "PROCESSING");
  const isLive = status === "live";

  return [
    {
      key: "uploading",
      label: job.convertedWithFfmpeg ? "Converted with ffmpeg & uploading" : "Uploading",
      state: hasUpload || isChecking || status === "attaching" || isLive
        ? "done"
        : status === "preparing" || status === "uploading"
          ? "active"
          : failed && !hasUpload
            ? "failed"
            : "pending",
    },
    {
      key: "checking",
      label: "eBay is checking it",
      state: status === "attaching" || isLive
        ? "done"
        : status === "checking"
          ? "active"
          : failed && hasUpload && !job.attachedAt
            ? "failed"
            : "pending",
    },
    {
      key: "live",
      label: "Live on listing",
      state: isLive ? "done" : status === "attaching" ? "active" : failed && job.ebayVideoStatus === "LIVE" ? "failed" : "pending",
    },
  ];
}

function presentJob(job) {
  if (!job) return null;
  return {
    idempotencyKey: job.idempotencyKey,
    listingKey: job.listingKey,
    listingId: job.listingId || null,
    sku: job.sku || null,
    offerId: job.offerId || null,
    listingApi: job.listingApi || null,
    sourceVideoName: job.sourceVideoName,
    sourceVideoSha256: job.sourceVideoSha256,
    convertedWithFfmpeg: Boolean(job.convertedWithFfmpeg),
    conversionReasons: job.conversionReasons || [],
    preparedVideoBytes: job.preparedVideoBytes || null,
    ebayVideoId: job.ebayVideoId || null,
    ebayVideoStatus: job.ebayVideoStatus || null,
    ebayStatusMessage: job.ebayStatusMessage || null,
    status: job.status,
    retryable: job.retryable !== false,
    missingPermission: job.missingPermission || null,
    errorMessage: job.errorMessage || null,
    diffVerified: job.diffVerified ?? null,
    unexpectedChanges: job.unexpectedChanges || [],
    approvedBy: job.approvedBy || null,
    approvedAt: job.approvedAt || null,
    uploadedAt: job.uploadedAt || null,
    attachedAt: job.attachedAt || null,
    updatedAt: job.updatedAt || null,
    steps: buildStepView(job),
  };
}

// ── Preview (Dry Run — Zero eBay Writes) ─────────────────────────────────

async function previewListingVideo({
  listing,
  videoPath,
  tenantId,
  allowedRoots,
  execFileImpl,
  probeImpl,
  env = process.env,
}) {
  const listingKey = makeListingKey(listing);
  if (!listingKey) {
    return { ok: false, code: "missing_listing", error: "Choose an eBay listing first." };
  }
  const blocked = checkBlockedItem(listing);
  if (blocked.blocked) {
    return { ok: false, code: "blocked_item", error: blocked.reason };
  }
  const resolved = resolveAllowedVideoPath(videoPath, { allowedRoots });
  if (!resolved || !fs.existsSync(resolved)) {
    return { ok: false, code: "video_not_found", error: "Choose an existing commercial or upload a video file first." };
  }
  const sha256 = await sha256File(resolved);
  let probe = null;
  let evaluation = null;
  try {
    probe = probeImpl ? await probeImpl(resolved) : await probeVideo(resolved, { execFileImpl, env });
    evaluation = evaluateVideoForEbay(probe);
  } catch (err) {
    const stat = fs.statSync(resolved);
    return {
      ok: false,
      code: err.code || "probe_failed",
      error: err.message,
      video: { name: path.basename(resolved), bytes: stat.size, sha256 },
    };
  }
  if (!evaluation.eligible) {
    return {
      ok: false,
      code: "video_not_eligible",
      error: evaluation.blocker,
      video: { name: path.basename(resolved), bytes: probe.bytes, sha256, probe },
    };
  }
  return {
    ok: true,
    dryRun: true,
    listingKey,
    confirmPhrase: SEND_VIDEO_CONFIRM,
    video: {
      name: path.basename(resolved),
      bytes: probe.bytes,
      sha256,
      probe,
      needsConversion: evaluation.needsConversion,
      conversionReasons: evaluation.reasons,
      keepsOriginal: true,
    },
    approvalBinding: {
      approvedListingKey: listingKey,
      approvedVideoSha256: sha256,
    },
    rulesStatus: statusConfig,
  };
}

// ── Live Attachment Helpers ──────────────────────────────────────────────

async function attachLiveVideoAndVerify({
  job,
  listingRef,
  connector,
  tenantId,
  fetchImpl,
  tradingUrl,
  store,
}) {
  // Always read the listing fresh right before writing so before/after comparison is exact.
  const beforeState = await readListingState(listingRef, { connector, tenantId, fetchImpl, tradingUrl });
  const eligibility = validateListingEligibleForVideo(beforeState, listingRef);
  if (!eligibility.ok) {
    const failedJob = await store.saveJob({
      ...job,
      status: "failed",
      retryable: false,
      errorMessage: eligibility.reason,
      leaseExpiresAt: null,
    });
    return { ok: false, code: eligibility.code, error: eligibility.reason, job: presentJob(failedJob) };
  }

  job = await store.saveJob({
    ...job,
    status: "attaching",
    listingApi: beforeState.api,
    listingId: beforeState.snapshot.listingId || job.listingId,
    sku: beforeState.snapshot.sku || job.sku,
    offerId: beforeState.snapshot.offerId || job.offerId,
    beforeSnapshot: beforeState.snapshot,
  });

  if (beforeState.api === "inventory") {
    const cloned = JSON.parse(JSON.stringify(beforeState.rawInventoryItem));
    cloned.product = { ...(cloned.product || {}), videoIds: [String(job.ebayVideoId)] };
    await connector.createOrReplaceInventoryItem(beforeState.snapshot.sku, cloned, { tenantId, fetchImpl });
  } else if (beforeState.api === "trading") {
    await connector.reviseTradingItemVideo(beforeState.snapshot.listingId, String(job.ebayVideoId), {
      tenantId,
      fetchImpl,
      tradingUrl,
    });
  } else {
    throw Object.assign(new Error("Unsupported listing API."), { code: "unsupported_listing_api", retryable: false });
  }

  // Re-read the listing AFTER writing and verify ONLY the video changed.
  const afterState = await readListingState(
    {
      listingId: beforeState.snapshot.listingId,
      sku: beforeState.snapshot.sku,
      offerId: beforeState.snapshot.offerId,
      listedOnEbay: beforeState.api === "trading",
    },
    { connector, tenantId, fetchImpl, tradingUrl }
  );

  if (!afterState) {
    const failedJob = await store.saveJob({
      ...job,
      status: "failed",
      diffVerified: false,
      errorMessage: "Video was sent to eBay, but the listing could not be re-read afterward to verify that nothing else changed.",
      leaseExpiresAt: null,
    });
    return { ok: false, code: "post_read_failed", error: failedJob.errorMessage, job: presentJob(failedJob) };
  }

  const diff = compareListingSnapshots(beforeState.snapshot, afterState.snapshot, job.ebayVideoId);
  if (!diff.ok) {
    const changedFields = diff.unexpectedChanges.map((c) => c.field).join(", ");
    const failedJob = await store.saveJob({
      ...job,
      status: "failed",
      afterSnapshot: afterState.snapshot,
      diffVerified: false,
      unexpectedChanges: diff.unexpectedChanges,
      errorMessage: `Verification failed after attaching video: unexpected differences in ${changedFields}. Check this listing on eBay right away.`,
      leaseExpiresAt: null,
    });
    return {
      ok: false,
      code: "listing_diff_mismatch",
      error: failedJob.errorMessage,
      unexpectedChanges: diff.unexpectedChanges,
      job: presentJob(failedJob),
    };
  }

  const liveJob = await store.saveJob({
    ...job,
    status: "live",
    ebayVideoStatus: "LIVE",
    afterSnapshot: afterState.snapshot,
    diffVerified: true,
    unexpectedChanges: [],
    attachedAt: new Date().toISOString(),
    errorMessage: null,
    leaseExpiresAt: null,
  });

  return {
    ok: true,
    status: "live",
    verified: true,
    listingApi: beforeState.api,
    videoId: liveJob.ebayVideoId,
    job: presentJob(liveJob),
  };
}

function isPermissionError(err) {
  return Boolean(
    err &&
      (err.code === "missing_permission" ||
        err.missingPermission ||
        err.statusCode === 401 ||
        err.statusCode === 403 && /permission|scope|denied|authorized/i.test(String(err.message || "")))
  );
}

// ── Main Entry Point: Send Video To Listing (Idempotent & Crash-Safe) ────

async function sendVideoToEbayListing({
  tenantId,
  listing,
  videoPath,
  approval,
  connector = new EbayConnector(),
  fetchImpl = fetch,
  tradingUrl,
  store = createVideoJobStore(),
  allowedRoots,
  outputDir,
  execFileImpl,
  probeImpl,
  env = process.env,
  runnerId = `runner-${process.pid}-${crypto.randomBytes(4).toString("hex")}`,
  leaseMs = DEFAULT_LEASE_MS,
  maxPollAttempts = 3,
  pollDelayMs = 0,
  nowMs = () => Date.now(),
}) {
  if (!cleanStr(tenantId)) {
    return { ok: false, code: "missing_tenant", error: "A signed-in account is required." };
  }
  const listingKey = makeListingKey(listing);
  if (!listingKey) {
    return { ok: false, code: "missing_listing", error: "Choose an eBay listing first." };
  }

  // 1. Hard block check BEFORE reading or calling anything on eBay.
  const localBlocked = checkBlockedItem(listing);
  if (localBlocked.blocked) {
    return { ok: false, code: "blocked_item", error: localBlocked.reason };
  }

  // 2. Confine and hash the exact video file before approval verification.
  const resolvedVideo = resolveAllowedVideoPath(videoPath, { allowedRoots });
  if (!resolvedVideo || !fs.existsSync(resolvedVideo)) {
    return { ok: false, code: "video_not_found", error: "The selected video file was not found." };
  }
  const sourceVideoSha256 = await sha256File(resolvedVideo);

  // 3. Verify Josh's explicit yes on THIS EXACT video and THIS EXACT listing.
  const approvalCheck = verifyVideoApproval({
    approval,
    listingKey,
    sourceVideoSha256,
    nowMs: nowMs(),
  });
  if (!approvalCheck.ok) {
    return { ok: false, code: "approval_required", error: approvalCheck.reason };
  }

  const idempotencyKey = makeIdempotencyKey({ tenantId, listingKey, sourceVideoSha256 });
  const runLockKey = `${tenantId}:${listingKey}`;

  // 4. Prevent two concurrent jobs in this process for the same listing.
  if (ACTIVE_RUNS.has(runLockKey)) {
    const existing = await store.getActiveForListing(tenantId, listingKey);
    return {
      ok: false,
      code: "job_already_running",
      error: "A video upload is already running for this listing. Wait for it to finish.",
      job: presentJob(existing),
    };
  }

  // 5. Check persistent job store for idempotency / active conflict / non-retryable permission failure.
  const existingSame = await store.getByIdempotencyKey(tenantId, idempotencyKey);
  if (existingSame) {
    if (existingSame.status === "live") {
      return {
        ok: true,
        reused: true,
        status: "live",
        verified: Boolean(existingSame.diffVerified),
        listingApi: existingSame.listingApi,
        videoId: existingSame.ebayVideoId,
        job: presentJob(existingSame),
      };
    }
    if (existingSame.status === "failed_permission" || existingSame.retryable === false && existingSame.missingPermission) {
      return {
        ok: false,
        code: "missing_permission",
        retryable: false,
        missingPermission: existingSame.missingPermission,
        error: existingSame.errorMessage || `Account is missing permission ${existingSame.missingPermission}. Do not retry until eBay is reconnected.`,
        job: presentJob(existingSame),
      };
    }
    // If another live runner still holds an unexpired lease, do not start a duplicate run.
    if (
      ACTIVE_JOB_STATUSES.has(existingSame.status) &&
      existingSame.runnerId &&
      existingSame.runnerId !== runnerId &&
      existingSame.leaseExpiresAt &&
      Date.parse(existingSame.leaseExpiresAt) > nowMs()
    ) {
      return {
        ok: false,
        code: "job_already_running",
        error: "This video upload is already being processed. Check its status instead of uploading again.",
        job: presentJob(existingSame),
      };
    }
  } else {
    const activeOther = await store.getActiveForListing(tenantId, listingKey);
    if (activeOther) {
      return {
        ok: false,
        code: "job_already_running",
        error: `Another video (${activeOther.sourceVideoName}) is already in progress for this listing.`,
        job: presentJob(activeOther),
      };
    }
  }

  const runPromise = (async () => {
    let job = existingSame;
    try {
      // 6. Read listing BEFORE any upload (unless resuming an already-created videoId, in which case we still verify before attaching).
      const beforeState = await readListingState(listing, { connector, tenantId, fetchImpl, tradingUrl });
      const eligibility = validateListingEligibleForVideo(beforeState, listing);
      if (!eligibility.ok) {
        return { ok: false, code: eligibility.code, error: eligibility.reason };
      }

      // 7. Prepare video with ffmpeg if wrong size or type (original file is kept untouched).
      const prep = await prepareVideoForEbay(resolvedVideo, { outputDir, execFileImpl, probeImpl, env });
      if (!prep.ok) {
        return { ok: false, code: prep.code || "video_prep_failed", error: prep.error };
      }

      const leaseExpiresAt = new Date(nowMs() + leaseMs).toISOString();
      job = await store.saveJob({
        ...(job || {}),
        tenantId,
        listingKey,
        listingId: beforeState.snapshot.listingId || cleanStr(listing.listingId) || null,
        sku: beforeState.snapshot.sku || cleanStr(listing.sku) || null,
        offerId: beforeState.snapshot.offerId || cleanStr(listing.offerId) || null,
        listingApi: beforeState.api,
        idempotencyKey,
        sourceVideoName: path.basename(resolvedVideo),
        sourceVideoPath: resolvedVideo,
        sourceVideoSha256,
        preparedVideoPath: prep.preparedPath,
        preparedVideoBytes: prep.preparedBytes,
        convertedWithFfmpeg: Boolean(prep.converted),
        conversionReasons: prep.reasons || [],
        status: job?.ebayVideoId ? (job.uploadedAt ? "checking" : "uploading") : "preparing",
        retryable: true,
        missingPermission: null,
        errorMessage: null,
        approvedBy: cleanStr(approval.approvedBy),
        approvedAt: new Date(approval.approvedAt).toISOString(),
        approvedListingKey: listingKey,
        approvedVideoSha256: sourceVideoSha256,
        beforeSnapshot: beforeState.snapshot,
        runnerId,
        leaseExpiresAt,
      });

      // 8. Media API createVideo & uploadVideo — idempotent across timeouts/restarts!
      let needsUpload = true;
      if (job.ebayVideoId) {
        // Already created on eBay before a timeout/restart: check eBay's actual status first!
        const remote = await connector.getVideo(job.ebayVideoId, { tenantId, fetchImpl });
        job = await store.saveJob({
          ...job,
          ebayVideoStatus: remote.status,
          ebayStatusMessage: remote.statusMessage || null,
          leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
        });
        if (remote.status === "LIVE" || remote.status === "PROCESSING") {
          needsUpload = false;
          if (!job.uploadedAt) {
            job = await store.saveJob({ ...job, uploadedAt: new Date().toISOString(), status: "checking" });
          }
        } else if (remote.status === "BLOCKED" || remote.status === "PROCESSING_FAILED") {
          const reason = remote.statusMessage || `eBay rejected this video (${remote.status}).`;
          const failedJob = await store.saveJob({
            ...job,
            status: "failed",
            retryable: false,
            errorMessage: reason,
            leaseExpiresAt: null,
          });
          return { ok: false, code: "ebay_video_rejected", error: reason, job: presentJob(failedJob) };
        } else if (job.uploadedAt) {
          // Upload already finished once; never upload bytes twice.
          needsUpload = false;
        }
      } else {
        const videoTitle = cleanStr(beforeState.snapshot.title || listing.title || path.basename(resolvedVideo, path.extname(resolvedVideo))).slice(0, 100);
        const created = await connector.createVideo(
          { title: videoTitle, size: prep.preparedBytes, classification: "ITEM" },
          { tenantId, fetchImpl }
        );
        // Save ebayVideoId IMMEDIATELY before uploading so a crash/timeout never calls createVideo twice.
        job = await store.saveJob({
          ...job,
          ebayVideoId: created.videoId,
          ebayVideoStatus: "PENDING_UPLOAD",
          status: "uploading",
          leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
        });
      }

      if (needsUpload) {
        const videoBuffer = fs.readFileSync(prep.preparedPath);
        await connector.uploadVideo(job.ebayVideoId, videoBuffer, {
          tenantId,
          fetchImpl,
          expectedSize: prep.preparedBytes,
        });
        job = await store.saveJob({
          ...job,
          uploadedAt: new Date().toISOString(),
          ebayVideoStatus: "PROCESSING",
          status: "checking",
          leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
        });
      }

      // 9. Poll getVideo until LIVE, terminal failure, or still PROCESSING.
      return await checkAndMaybeAttach({
        job,
        listingRef: listing,
        connector,
        tenantId,
        fetchImpl,
        tradingUrl,
        store,
        maxPollAttempts,
        pollDelayMs,
        leaseMs,
        nowMs,
      });
    } catch (err) {
      if (job) {
        if (isPermissionError(err)) {
          const missingPerm = err.missingPermission || statusConfig.rules.oauthScopes.value.mediaApi;
          const failedJob = await store.saveJob({
            ...job,
            status: "failed_permission",
            retryable: false,
            missingPermission: missingPerm,
            errorMessage: err.message,
            leaseExpiresAt: null,
          });
          return {
            ok: false,
            code: "missing_permission",
            retryable: false,
            missingPermission: missingPerm,
            error: failedJob.errorMessage,
            job: presentJob(failedJob),
          };
        }
        // Keep ebayVideoId & checkpoint on transient/timeout error so resume does not double-upload!
        const updated = await store.saveJob({
          ...job,
          errorMessage: err.message,
          leaseExpiresAt: null,
          ...(err.retryable === false ? { status: "failed", retryable: false } : {}),
        });
        return {
          ok: false,
          code: err.code || "ebay_video_error",
          retryable: err.retryable !== false,
          error: err.message,
          job: presentJob(updated),
        };
      }
      if (isPermissionError(err)) {
        return {
          ok: false,
          code: "missing_permission",
          retryable: false,
          missingPermission: err.missingPermission || statusConfig.rules.oauthScopes.value.mediaApi,
          error: err.message,
        };
      }
      return { ok: false, code: err.code || "ebay_video_error", retryable: err.retryable !== false, error: err.message };
    }
  })();

  ACTIVE_RUNS.set(runLockKey, runPromise);
  try {
    return await runPromise;
  } finally {
    ACTIVE_RUNS.delete(runLockKey);
  }
}

async function checkAndMaybeAttach({
  job,
  listingRef,
  connector,
  tenantId,
  fetchImpl,
  tradingUrl,
  store,
  maxPollAttempts = 1,
  pollDelayMs = 0,
  leaseMs = DEFAULT_LEASE_MS,
  nowMs = () => Date.now(),
}) {
  let latest = null;
  const attempts = Math.max(1, Number(maxPollAttempts) || 1);
  for (let i = 0; i < attempts; i++) {
    latest = await connector.getVideo(job.ebayVideoId, { tenantId, fetchImpl });
    job = await store.saveJob({
      ...job,
      ebayVideoStatus: latest.status,
      ebayStatusMessage: latest.statusMessage || null,
      status: latest.status === "LIVE" ? "attaching" : "checking",
      leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
    });
    if (latest.status === "LIVE") {
      return await attachLiveVideoAndVerify({
        job,
        listingRef: {
          listingId: job.listingId || listingRef?.listingId,
          sku: job.sku || listingRef?.sku,
          offerId: job.offerId || listingRef?.offerId,
          listedOnEbay: job.listingApi === "trading" || listingRef?.listedOnEbay,
        },
        connector,
        tenantId,
        fetchImpl,
        tradingUrl,
        store,
      });
    }
    if (latest.status === "BLOCKED" || latest.status === "PROCESSING_FAILED") {
      const reason = latest.statusMessage || `eBay rejected this video (${latest.status}).`;
      const failedJob = await store.saveJob({
        ...job,
        status: "failed",
        retryable: false,
        errorMessage: reason,
        leaseExpiresAt: null,
      });
      return { ok: false, code: "ebay_video_rejected", error: reason, job: presentJob(failedJob) };
    }
    if (i < attempts - 1 && pollDelayMs > 0) {
      await new Promise((r) => setTimeout(r, pollDelayMs));
    }
  }

  // Still processing on eBay — release lease so poll requests can check next.
  const waitingJob = await store.saveJob({
    ...job,
    status: "checking",
    leaseExpiresAt: null,
  });
  return {
    ok: true,
    status: "checking",
    videoId: waitingJob.ebayVideoId,
    message: "Video uploaded. eBay is checking it before it can be placed on the listing.",
    job: presentJob(waitingJob),
  };
}

/**
 * Polls an existing job in `checking` (or interrupted `uploading`/`attaching`) state.
 * Never re-uploads bytes once eBay has received them; attaches automatically once LIVE.
 */
async function pollEbayListingVideoJob({
  tenantId,
  listing,
  idempotencyKey,
  connector = new EbayConnector(),
  fetchImpl = fetch,
  tradingUrl,
  store = createVideoJobStore(),
  nowMs = () => Date.now(),
}) {
  const listingKey = makeListingKey(listing);
  const job = idempotencyKey
    ? await store.getByIdempotencyKey(tenantId, idempotencyKey)
    : listingKey
      ? await store.getLatestForListing(tenantId, listingKey)
      : null;

  if (!job) {
    return { ok: false, code: "job_not_found", error: "No video job found for this listing." };
  }
  if (job.status === "live") {
    return { ok: true, status: "live", verified: Boolean(job.diffVerified), videoId: job.ebayVideoId, job: presentJob(job) };
  }
  if (job.status === "failed_permission" || job.retryable === false && job.missingPermission) {
    return {
      ok: false,
      code: "missing_permission",
      retryable: false,
      missingPermission: job.missingPermission,
      error: job.errorMessage,
      job: presentJob(job),
    };
  }
  if (job.status === "failed") {
    return { ok: false, code: "job_failed", error: job.errorMessage, job: presentJob(job) };
  }
  if (!job.ebayVideoId) {
    return { ok: false, code: "no_ebay_video_id", error: "This job did not reach eBay yet.", job: presentJob(job) };
  }

  const runLockKey = `${tenantId}:${job.listingKey}`;
  if (ACTIVE_RUNS.has(runLockKey)) {
    return { ok: true, status: job.status, inProgress: true, job: presentJob(job) };
  }

  const runPromise = (async () => {
    try {
      return await checkAndMaybeAttach({
        job,
        listingRef: listing || { listingId: job.listingId, sku: job.sku, offerId: job.offerId },
        connector,
        tenantId,
        fetchImpl,
        tradingUrl,
        store,
        maxPollAttempts: 1,
        nowMs,
      });
    } catch (err) {
      if (isPermissionError(err)) {
        const missingPerm = err.missingPermission || statusConfig.rules.oauthScopes.value.mediaApi;
        const failedJob = await store.saveJob({
          ...job,
          status: "failed_permission",
          retryable: false,
          missingPermission: missingPerm,
          errorMessage: err.message,
          leaseExpiresAt: null,
        });
        return {
          ok: false,
          code: "missing_permission",
          retryable: false,
          missingPermission: missingPerm,
          error: failedJob.errorMessage,
          job: presentJob(failedJob),
        };
      }
      return { ok: false, code: err.code || "poll_failed", error: err.message, job: presentJob(job) };
    }
  })();

  ACTIVE_RUNS.set(runLockKey, runPromise);
  try {
    return await runPromise;
  } finally {
    ACTIVE_RUNS.delete(runLockKey);
  }
}

module.exports = {
  SEND_VIDEO_CONFIRM,
  ACTIVE_JOB_STATUSES,
  CONFIRMED_MARKETPLACES,
  DEFAULT_UPLOADS_DIR,
  DEFAULT_JOBS_FILE,
  makeListingKey,
  makeIdempotencyKey,
  isCommercialForItem,
  listVideosForListing,
  resolveAllowedVideoPath,
  verifyVideoApproval,
  snapshotInventoryListing,
  snapshotTradingListing,
  validateListingEligibleForVideo,
  compareListingSnapshots,
  readListingState,
  createVideoJobStore,
  buildStepView,
  presentJob,
  previewListingVideo,
  sendVideoToEbayListing,
  pollEbayListingVideoJob,
};
