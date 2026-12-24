"use strict";

// lib/ebayListingVideo.js
// Official eBay listing-video pipeline:
//   1. Pick a commercial made for the item or a validated private video upload (keeping original).
//   2. Enforce Base Set 2 Charizard 4/130 hard block + exact signed listing/video/tenant approval binding.
//   3. Validate magic bytes & convert wrong size/type with ffmpeg (keeping original untouched).
//   4. Read listing BEFORE from its owning official API (Inventory API or Trading API),
//      refuse missing offers, sold/ended/multi-variation/auction/unconfirmed-site listings.
//   5. Run idempotent Media API upload (createVideo -> uploadVideo -> getVideo until LIVE)
//      with synchronous + cross-process locks so double-sends or restarts never upload twice.
//   6. Attach ONLY the videoId via the SAME official API that created the listing.
//   7. Deep-compare listing BEFORE and AFTER (including unknown fields & soldQuantity) and
//      perform safe rollback if anything unexpected changed (never restoring a stale higher quantity).

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { EbayConnector } = require("./channels/apiConnectors");
const { listCommercials, COMMERCIALS_DIR } = require("./commercialFiles");
const { commercialFileName } = require("./commercialMaker");
const { resolveConfined, isInside } = require("./safePaths");
const { checkBlockedItem } = require("./blockedItems");
const {
  getDraft,
  getDraftsDir,
  isDraftApproved,
  extractDraftEbayListing,
  recordDraftEbayVideoState,
} = require("./videoDraft");
const {
  MAX_FILE_SIZE_BYTES,
  MAX_SOURCE_FILE_SIZE_BYTES,
  DEFAULT_OUTPUT_DIR,
  prepareVideoForEbay,
  probeVideo,
  evaluateVideoForEbay,
  sniffVideoSignature,
  sha256File,
} = require("./ebayVideoPrep");
const statusConfig = require("../config/ebay-video-status.json");

const SEND_VIDEO_CONFIRM = "SEND_VIDEO_TO_EBAY";
const ACTIVE_JOB_STATUSES = new Set(["preparing", "uploading", "checking", "attaching"]);
const TERMINAL_EBAY_FAILURE_STATUSES = new Set([
  "BLOCKED",
  "PROCESSING_FAILED",
  "FAILED",
  "UPLOAD_FAILED",
  "REJECTED",
  "DELETED",
  "EXPIRED",
  "CANCELLED",
]);
const CONFIRMED_MARKETPLACES = new Set(statusConfig.rules.supportedSites.value.confirmedMarketplaces || ["EBAY_US"]);
const DEFAULT_UPLOADS_DIR = path.join(process.cwd(), "data", "ebay-listing-video-uploads");
const DEFAULT_JOBS_FILE = path.join(process.cwd(), "data", "ebay-listing-video-jobs.json");
const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const APPROVAL_MAX_AGE_MS = 30 * 60 * 1000;
const LOCK_STALE_MS = 30 * 1000;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi|m4v)$/i;
const COMMERCIAL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}\.mp4$/;
const DRAFT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;

// eBay video policy patterns: no outside links, tracked links, emails, phones,
// social handles, or off-eBay contact/payment prompts inside listing videos.
const EBAY_URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/i;
const EBAY_TRACKED_PATH_RE = /\/api\/v\/v_[a-z0-9_-]+/i;
const EBAY_DOMAIN_RE =
  /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|io|dev|shop|store|co|biz|me|us|uk|ca|tv|gg|ly|link|site|online|app|pages\.dev)\b/i;
const EBAY_EMAIL_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;
const EBAY_PHONE_RE =
  /(?:\+?\d{1,2}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\b1[-.\s]?(?:800|888|877|866|855|844|833)[-.\s]?\d{3}[-.\s]?\d{4}\b/;
const EBAY_SOCIAL_HANDLE_RE = /(?:^|[\s(])@[a-z0-9][a-z0-9._-]{1,30}\b/i;
const EBAY_OFF_EBAY_CONTACT_RE =
  /\b(?:link\s+in\s+(?:my|our|the)?\s*bio|visit\s+(?:our|my)\s+(?:website|site|store)|shop\s+(?:at|on)\s+(?:our|my)\s+(?:website|site|store)|buy\s+(?:on|at)\s+(?:our|my)\s+(?:website|site)|(?:call|text|email|dm|message)\s+(?:us|me)\b|whatsapp|telegram|venmo|cash\s*app|zelle|paypal\.me)\b/i;

const ACTIVE_RUNS = new Set();
const EPHEMERAL_APPROVAL_SECRET = crypto.randomBytes(32).toString("hex");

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

function isOwnerTenant(tenantId, env = process.env) {
  const t = cleanStr(tenantId).toLowerCase();
  const owner = cleanStr(env?.PLATFORM_OWNER_TENANT_ID).toLowerCase();
  return Boolean(t && owner && t === owner);
}

function tenantFolderName(tenantId) {
  const clean = cleanStr(tenantId);
  if (!clean) {
    throw Object.assign(new Error("A signed-in account is required."), { code: "missing_tenant", statusCode: 401 });
  }
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(clean)) {
    return clean.toLowerCase();
  }
  return `t-${crypto.createHash("sha256").update(clean.toLowerCase()).digest("hex").slice(0, 20)}`;
}

function getTenantUploadsDir(tenantId, uploadsBaseDir = DEFAULT_UPLOADS_DIR) {
  return path.resolve(uploadsBaseDir, tenantFolderName(tenantId));
}

function getTenantReadyDir(tenantId, outputBaseDir = DEFAULT_OUTPUT_DIR) {
  if (!cleanStr(tenantId)) return path.resolve(outputBaseDir);
  return path.resolve(outputBaseDir, tenantFolderName(tenantId));
}

// ── Synchronous In-Process Lock (No TOCTOU Across Concurrent Tabs) ───────

function listingLockKeys(tenantId, listing = {}, extraKeys = []) {
  const t = cleanStr(tenantId);
  const keys = new Set();
  const lk = makeListingKey(listing);
  if (lk) keys.add(`${t}:key:${lk}`);
  const id = cleanStr(listing?.listingId);
  if (id) keys.add(`${t}:listing:${id}`);
  const sku = cleanStr(listing?.sku);
  if (sku && !/^ebay-\d+$/.test(sku)) keys.add(`${t}:sku:${sku}`);
  const offerId = cleanStr(listing?.offerId);
  if (offerId) keys.add(`${t}:offer:${offerId}`);
  for (const k of extraKeys) {
    if (k) keys.add(`${t}:extra:${k}`);
  }
  return [...keys];
}

function acquireInProcessLocks(keys) {
  for (const k of keys) {
    if (ACTIVE_RUNS.has(k)) return false;
  }
  for (const k of keys) {
    ACTIVE_RUNS.add(k);
  }
  return true;
}

function releaseInProcessLocks(keys) {
  for (const k of keys) {
    ACTIVE_RUNS.delete(k);
  }
}

// ── Commercial & Tenant-Scoped Video Discovery ───────────────────────────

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

function listUploadedVideos(uploadsDir, { usePrivateStreamRef = true } = {}) {
  if (!uploadsDir) return [];
  let names;
  try {
    names = fs.readdirSync(uploadsDir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!VIDEO_EXT_RE.test(name) || path.basename(name) !== name) continue;
    const full = path.join(uploadsDir, name);
    try {
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size <= 0) continue;
      const relativePath = usePrivateStreamRef ? `upload:${name}` : `/commercials/uploads/${name}`;
      const previewUrl = usePrivateStreamRef
        ? `/api/channels/ebay/listing-video?action=stream&videoPath=${encodeURIComponent(relativePath)}`
        : `/commercials/uploads/${encodeURIComponent(name)}`;
      out.push({
        name,
        source: "upload",
        relativePath,
        previewUrl,
        requiresAuthStream: usePrivateStreamRef,
        bytes: lstat.size,
        modified: lstat.mtime.toISOString(),
      });
    } catch {
      // skip unreadable
    }
  }
  return out.sort((a, b) => (a.modified < b.modified ? 1 : -1));
}

function listVideosForListing(
  listing = {},
  {
    tenantId,
    commercialsDir = COMMERCIALS_DIR,
    uploadsDir = null,
    uploadsBaseDir = DEFAULT_UPLOADS_DIR,
    isOwner,
    env = process.env,
  } = {}
) {
  const allowCommercials =
    isOwner === true ||
    (isOwner === undefined && (!tenantId || isOwnerTenant(tenantId, env) || commercialsDir !== COMMERCIALS_DIR));

  const commercials = allowCommercials
    ? listCommercials(commercialsDir).map((c) => ({
        name: c.name,
        source: "commercial",
        relativePath: `/commercials/${c.name}`,
        previewUrl: `/commercials/${encodeURIComponent(c.name)}`,
        requiresAuthStream: false,
        bytes: c.bytes,
        modified: c.modified,
        forThisItem: isCommercialForItem(c.name, listing),
      }))
    : [];

  const resolvedUploadsDir = uploadsDir || (tenantId ? getTenantUploadsDir(tenantId, uploadsBaseDir) : null);
  const uploads = resolvedUploadsDir
    ? listUploadedVideos(resolvedUploadsDir, { usePrivateStreamRef: !uploadsDir }).map((u) => ({
        ...u,
        forThisItem: isCommercialForItem(u.name, listing),
      }))
    : [];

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

function isRegularNonSymlinkVideo(filePath) {
  if (!filePath || !VIDEO_EXT_RE.test(filePath)) return false;
  try {
    const lstat = fs.lstatSync(filePath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return false;
    return true;
  } catch {
    return false;
  }
}

function resolveAllowedVideoPath(
  videoPath,
  {
    tenantId,
    allowedRoots = null,
    uploadsBaseDir = DEFAULT_UPLOADS_DIR,
    commercialsDir = COMMERCIALS_DIR,
    draftsDir = null,
    draft = null,
    isOwner,
    env = process.env,
  } = {}
) {
  if (typeof videoPath !== "string") return null;
  const trimmed = videoPath.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("?") || trimmed.includes("#")) return null;
  if (trimmed.startsWith("//") || trimmed.startsWith("\\\\")) return null;

  // Approved video draft file ("draft:<draftId>") confined strictly to the videoDrafts dir
  // (or owner commercials dir if the draft points at a local commercial).
  if (trimmed.startsWith("draft:")) {
    if (!cleanStr(tenantId)) return null;
    const draftId = trimmed.slice("draft:".length);
    if (!DRAFT_ID_RE.test(draftId)) return null;
    const resolvedDraftsDir = path.resolve(draftsDir || getDraftsDir());
    let draftObj = draft && String(draft.id || "") === draftId ? draft : null;
    if (!draftObj) {
      const jsonPath = path.resolve(resolvedDraftsDir, `${draftId}.json`);
      if (!isInside(jsonPath, resolvedDraftsDir)) return null;
      try {
        const lstat = fs.lstatSync(jsonPath);
        if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
        draftObj = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
      } catch {
        return null;
      }
    }
    if (!draftObj || cleanStr(draftObj.tenantId) !== cleanStr(tenantId)) return null;
    const rawFile = cleanStr(draftObj.videoFilePath);
    if (!rawFile || rawFile.includes("\0") || rawFile.includes("?") || rawFile.includes("#")) return null;
    if (rawFile.startsWith("/commercials/")) {
      return resolveAllowedVideoPath(rawFile, { tenantId, commercialsDir, isOwner, env });
    }
    const candidate = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(resolvedDraftsDir, rawFile);
    const allowedDraftRoots = Array.isArray(allowedRoots) && allowedRoots.length > 0
      ? [resolvedDraftsDir, ...allowedRoots.map((r) => path.resolve(r))]
      : [resolvedDraftsDir];
    const matchingRoot = allowedDraftRoots.find((root) => isInside(candidate, root));
    if (!matchingRoot) return null;
    if (!isRegularNonSymlinkVideo(candidate)) return null;
    try {
      const real = fs.realpathSync(candidate);
      const realRoot = fs.realpathSync(matchingRoot);
      if (!isInside(real, realRoot)) return null;
    } catch {
      return null;
    }
    return candidate;
  }

  // Reject URLs (http:, https:, file:, ftp:, data:, etc.) except our own "upload:<name>" token
  // or a Windows drive letter when explicit allowedRoots are passed (unit tests).
  if (trimmed.startsWith("upload:")) {
    if (!cleanStr(tenantId)) return null;
    const fileName = trimmed.slice("upload:".length);
    if (!fileName || fileName !== path.basename(fileName) || fileName.includes("..") || fileName.includes("/") || fileName.includes("\\")) {
      return null;
    }
    if (!VIDEO_EXT_RE.test(fileName)) return null;
    const tenantDir = getTenantUploadsDir(tenantId, uploadsBaseDir);
    const full = path.resolve(tenantDir, fileName);
    if (!isInside(full, tenantDir)) return null;
    if (!isRegularNonSymlinkVideo(full)) return null;
    try {
      const real = fs.realpathSync(full);
      const realRoot = fs.realpathSync(tenantDir);
      if (!isInside(real, realRoot)) return null;
    } catch {
      return null;
    }
    return full;
  }

  const isWinDrive = WINDOWS_DRIVE_RE.test(trimmed);
  if (URL_SCHEME_RE.test(trimmed) && !isWinDrive) {
    return null;
  }

  // Test/override mode with explicit allowedRoots: confine strictly inside those roots, reject symlinks/URLs.
  if (Array.isArray(allowedRoots) && allowedRoots.length > 0) {
    const resolved = resolveConfined(trimmed, allowedRoots);
    if (!resolved || !isRegularNonSymlinkVideo(resolved)) return null;
    return resolved;
  }

  // Production / tenant-scoped mode: NEVER accept arbitrary disk paths, NEVER accept /uploads/*,
  // NEVER accept /commercials/ebay-ready/* or /commercials/uploads/*, NEVER cross tenants.
  if (isWinDrive || path.isAbsolute(trimmed) && !trimmed.startsWith("/commercials/")) {
    return null;
  }

  // Direct owner commercial under /commercials/<filename.mp4> (depth 1 only, owner tenant only).
  if (trimmed.startsWith("/commercials/")) {
    const allowCommercials = isOwner === true || (isOwner === undefined && isOwnerTenant(tenantId, env));
    if (!allowCommercials) return null;
    const fileName = trimmed.slice("/commercials/".length);
    if (!COMMERCIAL_NAME_RE.test(fileName) || fileName !== path.basename(fileName)) return null;
    const full = path.resolve(commercialsDir, fileName);
    if (!isInside(full, commercialsDir)) return null;
    if (!isRegularNonSymlinkVideo(full)) return null;
    try {
      const real = fs.realpathSync(full);
      const realRoot = fs.realpathSync(commercialsDir);
      if (!isInside(real, realRoot)) return null;
    } catch {
      return null;
    }
    return full;
  }

  return null;
}

// ── Exact Signed Owner Approval Gate ─────────────────────────────────────

function getApprovalSecret(env = process.env) {
  return (
    cleanStr(env?.EBAY_VIDEO_APPROVAL_SECRET) ||
    cleanStr(env?.SUPABASE_SERVICE_ROLE_KEY) ||
    cleanStr(env?.EBAY_CLIENT_SECRET) ||
    EPHEMERAL_APPROVAL_SECRET
  );
}

function signApprovalPayload(payload, env = process.env) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getApprovalSecret(env)).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyApprovalToken(token, env = process.env) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = crypto.createHmac("sha256", getApprovalSecret(env)).update(encoded).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function verifyVideoApproval({
  approval,
  tenantId,
  listing = {},
  listingKey,
  sourceVideoSha256,
  nowMs = Date.now(),
  env = process.env,
}) {
  if (!approval || typeof approval !== "object") {
    return { ok: false, reason: "Approve this exact video for this exact listing before sending to eBay." };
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
  if (cleanStr(approval.approvedTenantId) && cleanStr(approval.approvedTenantId) !== cleanStr(tenantId)) {
    return { ok: false, reason: "This approval belongs to a different account." };
  }

  // Bind ALL provided listing identifiers so swapping SKU or offerId under the same listingId fails!
  const reqListingId = cleanStr(listing?.listingId);
  const reqSku = cleanStr(listing?.sku);
  const reqOfferId = cleanStr(listing?.offerId);

  if (approval.approvedListingId !== undefined && cleanStr(approval.approvedListingId) !== reqListingId) {
    return { ok: false, reason: "The listing ID changed after approval. Preview and approve again." };
  }
  if (approval.approvedSku !== undefined && cleanStr(approval.approvedSku) !== reqSku) {
    return { ok: false, reason: "The item SKU changed after approval. Preview and approve again." };
  }
  if (approval.approvedOfferId !== undefined && cleanStr(approval.approvedOfferId) !== reqOfferId) {
    return { ok: false, reason: "The offer ID changed after approval. Preview and approve again." };
  }

  if (approval.approvalToken) {
    const parsed = verifyApprovalToken(approval.approvalToken, env);
    if (!parsed) {
      return { ok: false, reason: "Approval token is invalid or tampered. Preview and approve again." };
    }
    const issuedMs = Number(parsed.issuedAt || 0);
    if (!Number.isFinite(issuedMs) || nowMs - issuedMs > APPROVAL_MAX_AGE_MS || issuedMs > nowMs + 5 * 60 * 1000) {
      return { ok: false, reason: "Approval token expired. Preview and approve again." };
    }
    if (
      cleanStr(parsed.tenantId) !== cleanStr(tenantId) ||
      cleanStr(parsed.listingKey) !== cleanStr(listingKey) ||
      cleanStr(parsed.listingId) !== reqListingId ||
      cleanStr(parsed.sku) !== reqSku ||
      cleanStr(parsed.offerId) !== reqOfferId ||
      cleanStr(parsed.sourceVideoSha256).toLowerCase() !== cleanStr(sourceVideoSha256).toLowerCase()
    ) {
      return { ok: false, reason: "This approval does not match this exact account, listing, and video." };
    }
    return { ok: true, approvalNonce: cleanStr(parsed.approvalNonce) || null };
  }

  return { ok: true, approvalNonce: cleanStr(approval.approvalNonce) || null };
}

// ── Listing Snapshots, Eligibility, & Deep Before/After Diff ─────────────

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
  const shipQty = shipAvail?.quantity != null && Number.isFinite(Number(shipAvail.quantity)) ? Number(shipAvail.quantity) : null;
  const offerAvailQty = offer?.availableQuantity != null && Number.isFinite(Number(offer.availableQuantity)) ? Number(offer.availableQuantity) : null;
  const soldQty = offer?.listing?.soldQuantity != null && Number.isFinite(Number(offer.listing.soldQuantity)) ? Number(offer.listing.soldQuantity) : null;
  const qty = offerAvailQty != null ? offerAvailQty : shipQty;

  return {
    api: "inventory",
    hasOffer: Boolean(offer),
    listingId: cleanStr(offer?.listing?.listingId || offer?.listingId) || null,
    sku: cleanStr(sku || inventoryItem?.sku || offer?.sku) || null,
    offerId: cleanStr(offer?.offerId) || null,
    marketplaceId: cleanStr(offer?.marketplaceId) || null,
    status: cleanStr(offer?.listing?.listingStatus || offer?.status || ""),
    offerStatus: cleanStr(offer?.status || ""),
    listingType: cleanStr(offer?.format || ""),
    hasVariations: hasGroup,
    title: normalizeTextForDiff(product.title),
    description: normalizeTextForDiff(offer?.listingDescription ?? product.description ?? ""),
    itemDescription: normalizeTextForDiff(product.description ?? ""),
    price: { value: priceVal, currency },
    quantity: qty,
    shipQuantity: shipQty,
    offerAvailableQuantity: offerAvailQty,
    quantitySold: soldQty,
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

  const siteRaw = cleanStr(item?.Site || "");
  const marketplaceId = !siteRaw
    ? null
    : siteRaw.toUpperCase() === "US" || siteRaw.toUpperCase() === "EBAY_US"
      ? "EBAY_US"
      : `EBAY_${siteRaw.toUpperCase()}`;

  return {
    api: "trading",
    hasOffer: false,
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
    shipQuantity: availableQty,
    offerAvailableQuantity: null,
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

function verifyListingIdentityMatch(requestedListing = {}, snapshot = {}) {
  const reqListingId = cleanStr(requestedListing?.listingId);
  const reqOfferId = cleanStr(requestedListing?.offerId);
  const reqSku = cleanStr(requestedListing?.sku);

  if (reqListingId && snapshot.listingId && reqListingId !== snapshot.listingId) {
    return {
      ok: false,
      code: "listing_identity_mismatch",
      reason: `eBay returned listing ${snapshot.listingId}, which does not match approved listing ${reqListingId}.`,
    };
  }
  if (reqOfferId && snapshot.offerId && reqOfferId !== snapshot.offerId) {
    return {
      ok: false,
      code: "listing_identity_mismatch",
      reason: `eBay returned offer ${snapshot.offerId}, which does not match approved offer ${reqOfferId}.`,
    };
  }
  if (snapshot.api === "inventory" && reqSku && !/^ebay-\d+$/.test(reqSku) && snapshot.sku && reqSku !== snapshot.sku) {
    return {
      ok: false,
      code: "listing_identity_mismatch",
      reason: `eBay returned SKU ${snapshot.sku}, which does not match approved SKU ${reqSku}.`,
    };
  }
  return { ok: true };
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

  const identityCheck = verifyListingIdentityMatch(callerMeta, snapshot);
  if (!identityCheck.ok) {
    return identityCheck;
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

  // Confirmed marketplace check (missing marketplace is also refused!).
  if (!snapshot.marketplaceId || !CONFIRMED_MARKETPLACES.has(snapshot.marketplaceId)) {
    return {
      ok: false,
      code: "unconfirmed_marketplace",
      reason: `Listing marketplace ${snapshot.marketplaceId || "unknown"} is not confirmed for eBay Media API videos. Only ${[...CONFIRMED_MARKETPLACES].join(", ")} is confirmed.`,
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

  // Sold / ended / out-of-stock refusal.
  const statusUpper = cleanStr(snapshot.status).toUpperCase();
  const offerStatusUpper = cleanStr(snapshot.offerStatus).toUpperCase();
  const endedStatuses = new Set(["COMPLETED", "ENDED", "SOLD", "OUT_OF_STOCK", "INACTIVE", "CUSTOM", "CUSTOMCODE"]);
  if (endedStatuses.has(statusUpper) || endedStatuses.has(offerStatusUpper)) {
    return {
      ok: false,
      code: "listing_sold_or_ended",
      reason: `This listing is ${snapshot.status || snapshot.offerStatus} and cannot be given a video. Sold or ended items are refused.`,
    };
  }
  if (
    (snapshot.quantity != null && snapshot.quantity <= 0) ||
    (snapshot.shipQuantity != null && snapshot.shipQuantity <= 0) ||
    (snapshot.offerAvailableQuantity != null && snapshot.offerAvailableQuantity <= 0)
  ) {
    return {
      ok: false,
      code: "listing_sold_or_ended",
      reason: "This listing has 0 available quantity (sold out or ended) and cannot be given a video.",
    };
  }

  // Listing format safety: only single-item fixed-price listings.
  if (snapshot.api === "inventory") {
    if (!listingState.rawOffer) {
      return {
        ok: false,
        code: "offer_not_found",
        reason: "Could not read the eBay offer for this SKU, so status, site, and quantity cannot be verified. Refusing to overwrite the item.",
      };
    }
    if (statusUpper !== "ACTIVE" && offerStatusUpper !== "PUBLISHED") {
      return {
        ok: false,
        code: "listing_sold_or_ended",
        reason: `Inventory listing status is "${snapshot.status || snapshot.offerStatus || "unknown"}" (not active/published).`,
      };
    }
    if (cleanStr(snapshot.listingType).toUpperCase() !== "FIXED_PRICE") {
      return {
        ok: false,
        code: "unsupported_listing_type",
        reason: `Inventory listing format "${snapshot.listingType || "unknown"}" cannot safely take a video. Only single fixed-price listings are supported.`,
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

function canonicalize(value) {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = canonicalize(value[key]);
  }
  return out;
}

function diffDeepObjects(beforeObj, afterObj, { ignorePaths = new Set(), prefix = "" } = {}, out = []) {
  if (beforeObj === afterObj) return out;
  const bIsObj = beforeObj !== null && typeof beforeObj === "object" && !Array.isArray(beforeObj);
  const aIsObj = afterObj !== null && typeof afterObj === "object" && !Array.isArray(afterObj);

  if (bIsObj && aIsObj) {
    const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);
    for (const key of [...keys].sort()) {
      const p = prefix ? `${prefix}.${key}` : key;
      if (ignorePaths.has(p)) continue;
      diffDeepObjects(beforeObj[key], afterObj[key], { ignorePaths, prefix: p }, out);
    }
    return out;
  }

  if (JSON.stringify(canonicalize(beforeObj)) !== JSON.stringify(canonicalize(afterObj))) {
    out.push({ field: prefix || "(root)", before: beforeObj ?? null, after: afterObj ?? null });
  }
  return out;
}

function compareListingSnapshots(before, after, expectedVideoId) {
  const unexpectedChanges = [];
  const check = (field, beforeVal, afterVal) => {
    if (JSON.stringify(canonicalize(beforeVal)) !== JSON.stringify(canonicalize(afterVal))) {
      unexpectedChanges.push({ field, before: beforeVal, after: afterVal });
    }
  };

  check("title", before.title, after.title);
  check("description", before.description, after.description);
  check("itemDescription", before.itemDescription, after.itemDescription);
  check("price", before.price, after.price);
  check("quantity", before.quantity, after.quantity);
  if (before.shipQuantity !== undefined && after.shipQuantity !== undefined) {
    check("shipQuantity", before.shipQuantity ?? null, after.shipQuantity ?? null);
  }
  if (before.quantitySold !== undefined && after.quantitySold !== undefined) {
    check("quantitySold", before.quantitySold ?? null, after.quantitySold ?? null);
  }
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

function compareListingStates(beforeState, afterState, expectedVideoId) {
  const base = compareListingSnapshots(beforeState.snapshot, afterState.snapshot, expectedVideoId);
  const seenFields = new Set(base.unexpectedChanges.map((c) => c.field));
  const extraChanges = [];

  if (beforeState.api === "inventory" && beforeState.rawInventoryItem && afterState.rawInventoryItem) {
    const rawDiff = diffDeepObjects(beforeState.rawInventoryItem, afterState.rawInventoryItem, {
      ignorePaths: new Set(["inventoryItem.product.videoIds"]),
      prefix: "inventoryItem",
    });
    for (const c of rawDiff) {
      if (!seenFields.has(c.field)) {
        seenFields.add(c.field);
        extraChanges.push(c);
      }
    }
    if (beforeState.rawOffer && afterState.rawOffer) {
      const offerDiff = diffDeepObjects(beforeState.rawOffer, afterState.rawOffer, {
        ignorePaths: new Set(),
        prefix: "offer",
      });
      for (const c of offerDiff) {
        if (!seenFields.has(c.field)) {
          seenFields.add(c.field);
          extraChanges.push(c);
        }
      }
    }
  } else if (beforeState.api === "trading" && beforeState.rawTradingItem && afterState.rawTradingItem) {
    const tradingDiff = diffDeepObjects(beforeState.rawTradingItem, afterState.rawTradingItem, {
      ignorePaths: new Set([
        "tradingItem.VideoDetails",
        "tradingItem.TimeLeft",
        "tradingItem.HitCount",
        "tradingItem.WatchCount",
      ]),
      prefix: "tradingItem",
    });
    for (const c of tradingDiff) {
      if (!seenFields.has(c.field)) {
        seenFields.add(c.field);
        extraChanges.push(c);
      }
    }
  }

  const unexpectedChanges = [...base.unexpectedChanges, ...extraChanges];
  return {
    ok: unexpectedChanges.length === 0 && base.videoAttached,
    videoAttached: base.videoAttached,
    unexpectedChanges,
  };
}

function detectSaleBetweenReads(beforeSnapshot, afterSnapshot) {
  const beforeSold = Number.isFinite(Number(beforeSnapshot?.quantitySold)) ? Number(beforeSnapshot.quantitySold) : null;
  const afterSold = Number.isFinite(Number(afterSnapshot?.quantitySold)) ? Number(afterSnapshot.quantitySold) : null;
  const soldDelta = beforeSold != null && afterSold != null && afterSold > beforeSold ? afterSold - beforeSold : 0;

  const beforeQty = Number.isFinite(Number(beforeSnapshot?.quantity)) ? Number(beforeSnapshot.quantity) : null;
  const afterQty = Number.isFinite(Number(afterSnapshot?.quantity)) ? Number(afterSnapshot.quantity) : null;
  const qtyDropped = beforeQty != null && afterQty != null && afterQty < beforeQty;

  const afterStatusUpper = cleanStr(afterSnapshot?.status).toUpperCase();
  const endedNow = new Set(["COMPLETED", "ENDED", "SOLD", "OUT_OF_STOCK", "INACTIVE"]).has(afterStatusUpper);

  return {
    saleOccurred: soldDelta > 0 || qtyDropped || endedNow,
    soldDelta,
    qtyDropped,
    endedNow,
  };
}

/**
 * Reads a listing using the exact official API that created it.
 * Checks Inventory API first (when a non-synthetic SKU or offerId is present);
 * falls back to Trading API GetItem when the listing does not exist in Inventory API.
 */
async function readListingState(listingRef, { connector, tenantId, fetchImpl = fetch, tradingUrl } = {}) {
  if (!cleanStr(tenantId)) {
    throw Object.assign(new Error("A signed-in account is required."), { code: "missing_tenant", statusCode: 401, retryable: false });
  }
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
        const offers = await connector.getOffersForSku(sku, { tenantId, fetchImpl });
        if (listingId) {
          offer = offers.find((o) => cleanStr(o?.listing?.listingId || o?.listingId) === listingId) || null;
        } else if (offerId) {
          offer = offers.find((o) => cleanStr(o?.offerId) === offerId) || null;
        } else {
          offer = offers.length === 1 ? offers[0] : offers.find((o) => cleanStr(o?.status).toUpperCase() === "PUBLISHED") || offers[0] || null;
        }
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

// ── Durable Job Store (Atomic JSON + Cross-Process Lockfile) ─────────────

function readJsonStore(filePath) {
  if (!fs.existsSync(filePath)) return { jobs: [] };
  const raw = fs.readFileSync(filePath, "utf8");
  if (!raw.trim()) return { jobs: [] };
  const parsed = JSON.parse(raw);
  return { jobs: Array.isArray(parsed?.jobs) ? parsed.jobs : [] };
}

function writeJsonStoreAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temp, filePath);
}

async function withFileLock(filePath, fn) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lockPath = `${filePath}.lock`;
  const deadline = Date.now() + 2500;
  let fd = null;

  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, `${process.pid}:${Date.now()}`, "utf8");
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        // lock released between checks
      }
      if (Date.now() > deadline) {
        throw Object.assign(new Error("Video job store is busy. Try again in a moment."), {
          code: "store_lock_timeout",
          statusCode: 409,
        });
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  try {
    return await fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

function jobsReferToSameListing(a, b) {
  if (a.listingKey && b.listingKey && a.listingKey === b.listingKey) return true;
  if (a.listingId && b.listingId && a.listingId === b.listingId) return true;
  if (a.offerId && b.offerId && a.offerId === b.offerId) return true;
  if (a.sku && b.sku && a.sku === b.sku && !/^ebay-\d+$/.test(a.sku)) return true;
  return false;
}

function createVideoJobStore({ filePath = DEFAULT_JOBS_FILE } = {}) {
  return {
    async getByIdempotencyKey(tenantId, idempotencyKey) {
      if (!cleanStr(tenantId)) return null;
      const state = readJsonStore(filePath);
      return state.jobs.find((j) => j.tenantId === tenantId && j.idempotencyKey === idempotencyKey) || null;
    },
    async findByApprovalNonce(approvalNonce) {
      const nonce = cleanStr(approvalNonce);
      if (!nonce) return null;
      const state = readJsonStore(filePath);
      return state.jobs.find((j) => j.approvalNonce === nonce) || null;
    },
    async getActiveForListing(tenantId, listingKey, listingRef = {}) {
      if (!cleanStr(tenantId)) return null;
      const state = readJsonStore(filePath);
      const probe = {
        listingKey,
        listingId: cleanStr(listingRef?.listingId) || null,
        sku: cleanStr(listingRef?.sku) || null,
        offerId: cleanStr(listingRef?.offerId) || null,
      };
      return (
        state.jobs.find(
          (j) => j.tenantId === tenantId && ACTIVE_JOB_STATUSES.has(j.status) && jobsReferToSameListing(j, probe)
        ) || null
      );
    },
    async getLatestForListing(tenantId, listingKey, listingRef = {}) {
      if (!cleanStr(tenantId)) return null;
      const state = readJsonStore(filePath);
      const probe = {
        listingKey,
        listingId: cleanStr(listingRef?.listingId) || null,
        sku: cleanStr(listingRef?.sku) || null,
        offerId: cleanStr(listingRef?.offerId) || null,
      };
      const matching = state.jobs
        .filter((j) => j.tenantId === tenantId && jobsReferToSameListing(j, probe))
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
      return matching[0] || null;
    },
    async saveJob(job, { nowMs = Date.now() } = {}) {
      return await withFileLock(filePath, async () => {
        const state = readJsonStore(filePath);
        const nowIso = new Date(nowMs).toISOString();
        const record = { ...job, updatedAt: nowIso, createdAt: job.createdAt || nowIso };

        // Enforce single active job per listing (across all identifiers AND across runners on the same idempotencyKey).
        if (ACTIVE_JOB_STATUSES.has(record.status)) {
          const conflict = state.jobs.find((j) => {
            if (j.tenantId !== record.tenantId || !ACTIVE_JOB_STATUSES.has(j.status)) return false;
            if (!jobsReferToSameListing(j, record)) return false;
            if (j.idempotencyKey !== record.idempotencyKey) return true;
            // Same idempotencyKey: conflict if another live runner still holds an unexpired lease.
            return Boolean(
              j.runnerId &&
                record.runnerId &&
                j.runnerId !== record.runnerId &&
                j.leaseExpiresAt &&
                Date.parse(j.leaseExpiresAt) > nowMs
            );
          });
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
      });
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
      label: job.convertedWithFfmpeg ? "Preparing & uploading" : "Uploading",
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
      label: "On your listing",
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
    rollback: job.rollback || null,
    leaseActive: Boolean(job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) > Date.now()),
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
  uploadsBaseDir = DEFAULT_UPLOADS_DIR,
  commercialsDir = COMMERCIALS_DIR,
  draftsDir = null,
  draft = null,
  isOwner,
  execFileImpl,
  probeImpl,
  env = process.env,
  nowMs = () => Date.now(),
}) {
  if (!cleanStr(tenantId)) {
    return { ok: false, code: "missing_tenant", error: "A signed-in account is required." };
  }
  const listingKey = makeListingKey(listing);
  if (!listingKey) {
    return { ok: false, code: "missing_listing", error: "Choose an eBay listing first." };
  }
  const blocked = checkBlockedItem(listing);
  if (blocked.blocked) {
    return { ok: false, code: "blocked_item", error: blocked.reason };
  }
  const resolved = resolveAllowedVideoPath(videoPath, {
    tenantId,
    allowedRoots,
    uploadsBaseDir,
    commercialsDir,
    draftsDir,
    draft,
    isOwner,
    env,
  });
  if (!resolved || !fs.existsSync(resolved)) {
    return { ok: false, code: "video_not_found", error: "Choose an existing video or upload a video file first." };
  }

  // Magic-byte & size validation BEFORE running ffprobe or hashing huge/fake files.
  const sig = sniffVideoSignature(resolved, { maxSourceBytes: MAX_SOURCE_FILE_SIZE_BYTES });
  if (!sig.ok) {
    return { ok: false, code: sig.code, error: sig.error };
  }

  const sha256 = await sha256File(resolved);
  let probe = null;
  let evaluation = null;
  try {
    probe = probeImpl ? await probeImpl(resolved) : await probeVideo(resolved, { execFileImpl, env });
    evaluation = evaluateVideoForEbay(probe);
  } catch (err) {
    return {
      ok: false,
      code: err.code || "probe_failed",
      error: err.message,
      video: { name: path.basename(resolved), bytes: sig.bytes, sha256 },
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

  const approvalNonce = crypto.randomBytes(16).toString("hex");
  const tokenPayload = {
    tenantId: cleanStr(tenantId),
    listingKey,
    listingId: cleanStr(listing?.listingId),
    sku: cleanStr(listing?.sku),
    offerId: cleanStr(listing?.offerId),
    sourceVideoSha256: sha256,
    approvalNonce,
    issuedAt: nowMs(),
  };
  const approvalToken = signApprovalPayload(tokenPayload, env);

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
      approvedTenantId: cleanStr(tenantId),
      approvedListingKey: listingKey,
      approvedListingId: cleanStr(listing?.listingId),
      approvedSku: cleanStr(listing?.sku),
      approvedOfferId: cleanStr(listing?.offerId),
      approvedVideoSha256: sha256,
      approvalNonce,
      approvalToken,
    },
    rulesStatus: statusConfig,
  };
}

// ── Safe Rollback & Live Attachment Helpers ──────────────────────────────

async function rollbackInventoryItemSafely({
  beforeState,
  afterState,
  saleInfo,
  connector,
  tenantId,
  fetchImpl,
}) {
  if (!beforeState?.rawInventoryItem || !beforeState?.snapshot?.sku) {
    return { attempted: false, ok: false, reason: "missing_before_inventory_item" };
  }
  const restore = JSON.parse(JSON.stringify(beforeState.rawInventoryItem));

  // Restore exact pre-write videoIds (or remove videoIds if it did not exist before).
  if (beforeState.rawInventoryItem.product && Object.prototype.hasOwnProperty.call(beforeState.rawInventoryItem.product, "videoIds")) {
    restore.product = { ...(restore.product || {}), videoIds: [...beforeState.rawInventoryItem.product.videoIds] };
  } else if (restore.product) {
    delete restore.product.videoIds;
  }

  // CRITICAL QUANTITY SAFETY: NEVER restore a stale higher quantity!
  const beforeShipQty = beforeState.snapshot.shipQuantity;
  const afterShipQty = afterState?.snapshot?.shipQuantity;
  let safeQuantity = null;
  if (beforeShipQty != null || afterShipQty != null) {
    const candidates = [];
    if (beforeShipQty != null) candidates.push(beforeShipQty);
    if (afterShipQty != null) candidates.push(afterShipQty);
    if (saleInfo.soldDelta > 0 && beforeShipQty != null) {
      candidates.push(Math.max(0, beforeShipQty - saleInfo.soldDelta));
    }
    safeQuantity = Math.min(...candidates);
    restore.availability = {
      ...(restore.availability || {}),
      shipToLocationAvailability: {
        ...(restore.availability?.shipToLocationAvailability || {}),
        quantity: safeQuantity,
      },
    };
  }

  try {
    await connector.createOrReplaceInventoryItem(beforeState.snapshot.sku, restore, { tenantId, fetchImpl });
    const postRollback = await readListingState(
      {
        listingId: beforeState.snapshot.listingId,
        sku: beforeState.snapshot.sku,
        offerId: beforeState.snapshot.offerId,
        listedOnEbay: false,
      },
      { connector, tenantId, fetchImpl }
    );
    const expectedVideoIds = beforeState.snapshot.videoIds || [];
    const videosRestored =
      JSON.stringify(postRollback?.snapshot?.videoIds || []) === JSON.stringify(expectedVideoIds);
    const qtySafe = safeQuantity == null || (postRollback?.snapshot?.shipQuantity != null && postRollback.snapshot.shipQuantity <= safeQuantity);
    return {
      attempted: true,
      ok: Boolean(postRollback && videosRestored && qtySafe),
      verified: Boolean(postRollback && videosRestored && qtySafe),
      scope: "inventory_item_safe_quantity",
      safeQuantity,
      restoredVideoIds: expectedVideoIds,
      error: null,
    };
  } catch (err) {
    return {
      attempted: true,
      ok: false,
      verified: false,
      scope: "inventory_item_safe_quantity",
      safeQuantity,
      error: err.message,
    };
  }
}

async function rollbackTradingVideoSafely({
  beforeState,
  afterState,
  connector,
  tenantId,
  fetchImpl,
  tradingUrl,
}) {
  const afterStatusUpper = cleanStr(afterState?.snapshot?.status).toUpperCase();
  if (afterStatusUpper !== "ACTIVE") {
    return {
      attempted: false,
      ok: false,
      verified: false,
      scope: "video_only",
      reason: "listing_no_longer_active",
      error: null,
    };
  }
  const listingId = beforeState.snapshot.listingId;
  const prevVideos = beforeState.snapshot.videoIds || [];
  try {
    if (prevVideos.length > 0) {
      await connector.reviseTradingItemVideo(listingId, prevVideos[0], { tenantId, fetchImpl, tradingUrl });
    } else {
      await connector.deleteTradingItemVideo(listingId, { tenantId, fetchImpl, tradingUrl });
    }
    const postRollback = await readListingState(
      { listingId, sku: beforeState.snapshot.sku, listedOnEbay: true },
      { connector, tenantId, fetchImpl, tradingUrl }
    );
    const videosRestored = JSON.stringify(postRollback?.snapshot?.videoIds || []) === JSON.stringify(prevVideos);
    return {
      attempted: true,
      ok: Boolean(postRollback && videosRestored),
      verified: Boolean(postRollback && videosRestored),
      scope: "video_only",
      restoredVideoIds: prevVideos,
      error: null,
    };
  } catch (err) {
    return {
      attempted: true,
      ok: false,
      verified: false,
      scope: "video_only",
      error: err.message,
    };
  }
}

async function attachLiveVideoAndVerify({
  job,
  listingRef,
  connector,
  tenantId,
  fetchImpl,
  tradingUrl,
  store,
  nowMs = () => Date.now(),
}) {
  // Read live listing right now.
  const currentState = await readListingState(listingRef, { connector, tenantId, fetchImpl, tradingUrl });
  const targetVideoId = String(job.ebayVideoId);

  // Crash-recovery check: if the server crashed AFTER writing to eBay and BEFORE saving status="live",
  // the video is already on the listing. Do NOT write a second time, and verify against the ORIGINAL
  // pre-attach beforeSnapshot so we never hide damage that happened before the crash!
  const alreadyAttachedBeforeCrash =
    job.status === "attaching" &&
    job.beforeSnapshot &&
    currentState &&
    Array.isArray(currentState.snapshot?.videoIds) &&
    currentState.snapshot.videoIds.length === 1 &&
    currentState.snapshot.videoIds[0] === targetVideoId;

  let beforeState;
  let afterState;

  if (alreadyAttachedBeforeCrash) {
    beforeState = {
      api: job.listingApi || currentState.api,
      snapshot: job.beforeSnapshot,
      rawInventoryItem: job.beforeRawInventoryItem || null,
      rawOffer: job.beforeRawOffer || null,
      rawTradingItem: job.beforeRawTradingItem || null,
    };
    afterState = currentState;
  } else {
    beforeState = currentState;
    const eligibility = validateListingEligibleForVideo(beforeState, listingRef);
    if (!eligibility.ok) {
      const failedJob = await store.saveJob(
        {
          ...job,
          status: "failed",
          retryable: false,
          errorMessage: eligibility.reason,
          leaseExpiresAt: null,
        },
        { nowMs: nowMs() }
      );
      return { ok: false, code: eligibility.code, error: eligibility.reason, job: presentJob(failedJob) };
    }

    // Save ORIGINAL pre-attach snapshot & raw state BEFORE sending write to eBay.
    job = await store.saveJob(
      {
        ...job,
        status: "attaching",
        listingApi: beforeState.api,
        listingId: beforeState.snapshot.listingId || job.listingId,
        sku: beforeState.snapshot.sku || job.sku,
        offerId: beforeState.snapshot.offerId || job.offerId,
        beforeSnapshot: beforeState.snapshot,
        beforeRawInventoryItem: beforeState.rawInventoryItem || null,
        beforeRawOffer: beforeState.rawOffer || null,
        beforeRawTradingItem: beforeState.rawTradingItem || null,
      },
      { nowMs: nowMs() }
    );

    if (beforeState.api === "inventory") {
      // Deep-clone the ENTIRE rawInventoryItem so every unknown field is preserved verbatim.
      const cloned = JSON.parse(JSON.stringify(beforeState.rawInventoryItem));
      cloned.product = { ...(cloned.product || {}), videoIds: [targetVideoId] };
      await connector.createOrReplaceInventoryItem(beforeState.snapshot.sku, cloned, { tenantId, fetchImpl });
    } else if (beforeState.api === "trading") {
      await connector.reviseTradingItemVideo(beforeState.snapshot.listingId, targetVideoId, {
        tenantId,
        fetchImpl,
        tradingUrl,
      });
    } else {
      throw Object.assign(new Error("Unsupported listing API."), { code: "unsupported_listing_api", retryable: false });
    }

    // Re-read the listing AFTER writing and verify ONLY the video changed.
    afterState = await readListingState(
      {
        listingId: beforeState.snapshot.listingId,
        sku: beforeState.snapshot.sku,
        offerId: beforeState.snapshot.offerId,
        listedOnEbay: beforeState.api === "trading",
      },
      { connector, tenantId, fetchImpl, tradingUrl }
    );
  }

  if (!afterState) {
    const failedJob = await store.saveJob(
      {
        ...job,
        status: "failed",
        retryable: false,
        diffVerified: false,
        errorMessage: "Video was sent to eBay, but the listing could not be re-read afterward to verify that nothing else changed.",
        leaseExpiresAt: null,
      },
      { nowMs: nowMs() }
    );
    return { ok: false, code: "post_read_failed", error: failedJob.errorMessage, job: presentJob(failedJob) };
  }

  const diff = compareListingStates(beforeState, afterState, targetVideoId);
  if (!diff.ok) {
    const saleInfo = detectSaleBetweenReads(beforeState.snapshot, afterState.snapshot);
    const rollback =
      beforeState.api === "inventory"
        ? await rollbackInventoryItemSafely({ beforeState, afterState, saleInfo, connector, tenantId, fetchImpl })
        : beforeState.api === "trading"
          ? await rollbackTradingVideoSafely({ beforeState, afterState, connector, tenantId, fetchImpl, tradingUrl })
          : { attempted: false, ok: false, reason: "unsupported_api" };

    const changedFields = diff.unexpectedChanges.map((c) => c.field).join(", ");
    const code = saleInfo.saleOccurred ? "sale_during_write" : "listing_diff_mismatch";
    const rollbackNote = rollback.attempted
      ? rollback.ok
        ? " We safely rolled back the change without restoring any old quantity."
        : ` Automatic rollback could not be confirmed (${rollback.error || "check eBay right away"}).`
      : "";
    const baseMsg = saleInfo.saleOccurred
      ? `A sale or stock change happened while sending this video (${changedFields}).${rollbackNote} Check this listing on eBay.`
      : `After-check found unexpected changes in ${changedFields}.${rollbackNote} Check this listing on eBay.`;

    const failedJob = await store.saveJob(
      {
        ...job,
        status: "failed",
        retryable: false,
        afterSnapshot: afterState.snapshot,
        diffVerified: false,
        unexpectedChanges: diff.unexpectedChanges,
        rollback,
        errorMessage: baseMsg,
        leaseExpiresAt: null,
      },
      { nowMs: nowMs() }
    );
    return {
      ok: false,
      code,
      error: failedJob.errorMessage,
      unexpectedChanges: diff.unexpectedChanges,
      rollback,
      job: presentJob(failedJob),
    };
  }

  const liveJob = await store.saveJob(
    {
      ...job,
      status: "live",
      ebayVideoStatus: "LIVE",
      afterSnapshot: afterState.snapshot,
      diffVerified: true,
      unexpectedChanges: [],
      rollback: null,
      attachedAt: new Date(nowMs()).toISOString(),
      errorMessage: null,
      leaseExpiresAt: null,
    },
    { nowMs: nowMs() }
  );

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
        (err.statusCode === 403 && /permission|scope|denied|authorized/i.test(String(err.message || ""))))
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
  uploadsBaseDir = DEFAULT_UPLOADS_DIR,
  commercialsDir = COMMERCIALS_DIR,
  draftsDir = null,
  draft = null,
  isOwner,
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

  // 2. Acquire synchronous in-process lock BEFORE the very first `await` so two tabs
  //    pressing Send at the exact same tick can NEVER both pass this gate!
  const lockKeys = listingLockKeys(tenantId, listing);
  if (!acquireInProcessLocks(lockKeys)) {
    const existing = await store.getActiveForListing(tenantId, listingKey, listing);
    return {
      ok: false,
      code: "job_already_running",
      error: "A video upload is already running for this listing. Wait for it to finish.",
      job: presentJob(existing),
    };
  }

  try {
    // 3. Confine, validate magic bytes, and hash the exact video file before approval verification.
    const resolvedVideo = resolveAllowedVideoPath(videoPath, {
      tenantId,
      allowedRoots,
      uploadsBaseDir,
      commercialsDir,
      draftsDir,
      draft,
      isOwner,
      env,
    });
    if (!resolvedVideo || !fs.existsSync(resolvedVideo)) {
      return { ok: false, code: "video_not_found", error: "The selected video file was not found." };
    }
    const sig = sniffVideoSignature(resolvedVideo, { maxSourceBytes: MAX_SOURCE_FILE_SIZE_BYTES });
    if (!sig.ok) {
      return { ok: false, code: sig.code, error: sig.error };
    }
    const sourceVideoSha256 = await sha256File(resolvedVideo);

    // 4. Verify explicit yes bound to THIS EXACT account, video SHA-256, and listing identity.
    const approvalCheck = verifyVideoApproval({
      approval,
      tenantId,
      listing,
      listingKey,
      sourceVideoSha256,
      nowMs: nowMs(),
      env,
    });
    if (!approvalCheck.ok) {
      return { ok: false, code: "approval_required", error: approvalCheck.reason };
    }

    const idempotencyKey = makeIdempotencyKey({ tenantId, listingKey, sourceVideoSha256 });

    // Prevent reusing an approval nonce on a different listing or video.
    if (approvalCheck.approvalNonce && typeof store.findByApprovalNonce === "function") {
      const priorNonceJob = await store.findByApprovalNonce(approvalCheck.approvalNonce);
      if (priorNonceJob && (priorNonceJob.tenantId !== tenantId || priorNonceJob.idempotencyKey !== idempotencyKey)) {
        return {
          ok: false,
          code: "approval_required",
          error: "This approval was already used for another video or listing. Preview and approve again.",
        };
      }
    }

    // 5. Check persistent job store for idempotency / active conflict / terminal rejection / permission failure.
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
      if (existingSame.status === "failed_permission" || (existingSame.retryable === false && existingSame.missingPermission)) {
        return {
          ok: false,
          code: "missing_permission",
          retryable: false,
          missingPermission: existingSame.missingPermission,
          error: existingSame.errorMessage || `Account is missing permission ${existingSame.missingPermission}. Do not retry until eBay is reconnected.`,
          job: presentJob(existingSame),
        };
      }
      if (
        existingSame.status === "failed" &&
        existingSame.retryable === false &&
        TERMINAL_EBAY_FAILURE_STATUSES.has(cleanStr(existingSame.ebayVideoStatus).toUpperCase())
      ) {
        return {
          ok: false,
          code: "ebay_video_rejected",
          retryable: false,
          error: existingSame.ebayStatusMessage || existingSame.errorMessage || `eBay rejected this video (${existingSame.ebayVideoStatus}).`,
          job: presentJob(existingSame),
        };
      }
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
      const activeOther = await store.getActiveForListing(tenantId, listingKey, listing);
      if (activeOther) {
        return {
          ok: false,
          code: "job_already_running",
          error: `Another video (${activeOther.sourceVideoName}) is already in progress for this listing.`,
          job: presentJob(activeOther),
        };
      }
    }

    let job = existingSame;
    try {
      // 6. Read listing BEFORE any upload (unless already mid-attaching from a crash!).
      const isResumingMidAttach = Boolean(job && job.status === "attaching" && job.ebayVideoId && job.beforeSnapshot);
      if (isResumingMidAttach) {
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
      }

      const beforeState = await readListingState(listing, { connector, tenantId, fetchImpl, tradingUrl });
      const eligibility = validateListingEligibleForVideo(beforeState, listing);
      if (!eligibility.ok) {
        return { ok: false, code: eligibility.code, error: eligibility.reason };
      }

      // 7. Prepare video with ffmpeg if wrong size or type (original file is kept untouched).
      const resolvedOutputDir = outputDir || getTenantReadyDir(tenantId, DEFAULT_OUTPUT_DIR);
      const prep = await prepareVideoForEbay(resolvedVideo, { outputDir: resolvedOutputDir, execFileImpl, probeImpl, env });
      if (!prep.ok) {
        return { ok: false, code: prep.code || "video_prep_failed", error: prep.error };
      }

      const leaseExpiresAt = new Date(nowMs() + leaseMs).toISOString();
      job = await store.saveJob(
        {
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
          approvalNonce: approvalCheck.approvalNonce || job?.approvalNonce || null,
          beforeSnapshot: beforeState.snapshot,
          runnerId,
          leaseExpiresAt,
        },
        { nowMs: nowMs() }
      );

      // 8. Media API createVideo & uploadVideo — idempotent across timeouts/restarts!
      let needsUpload = true;
      if (job.ebayVideoId) {
        const remote = await connector.getVideo(job.ebayVideoId, { tenantId, fetchImpl });
        const remoteStatus = cleanStr(remote.status).toUpperCase();
        job = await store.saveJob(
          {
            ...job,
            ebayVideoStatus: remoteStatus,
            ebayStatusMessage: remote.statusMessage || null,
            leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
          },
          { nowMs: nowMs() }
        );
        if (remoteStatus === "LIVE" || remoteStatus === "PROCESSING") {
          needsUpload = false;
          if (!job.uploadedAt) {
            job = await store.saveJob(
              { ...job, uploadedAt: new Date(nowMs()).toISOString(), status: "checking" },
              { nowMs: nowMs() }
            );
          }
        } else if (TERMINAL_EBAY_FAILURE_STATUSES.has(remoteStatus) || (remoteStatus !== "PENDING_UPLOAD")) {
          const reason = remote.statusMessage || `eBay rejected this video (${remote.status}).`;
          const failedJob = await store.saveJob(
            {
              ...job,
              status: "failed",
              retryable: false,
              errorMessage: reason,
              leaseExpiresAt: null,
            },
            { nowMs: nowMs() }
          );
          return { ok: false, code: "ebay_video_rejected", retryable: false, error: reason, job: presentJob(failedJob) };
        } else if (job.uploadedAt) {
          needsUpload = false;
        }
      } else {
        const videoTitle = cleanStr(
          beforeState.snapshot.title || listing.title || path.basename(resolvedVideo, path.extname(resolvedVideo))
        ).slice(0, 100);
        // Never send social descriptions, pinned comments, or tracked links to eBay.
        const created = await connector.createVideo(
          { title: videoTitle, description: "", size: prep.preparedBytes, classification: "ITEM" },
          { tenantId, fetchImpl }
        );
        // Save ebayVideoId IMMEDIATELY before uploading so a crash/timeout never calls createVideo twice.
        job = await store.saveJob(
          {
            ...job,
            ebayVideoId: created.videoId,
            ebayVideoStatus: "PENDING_UPLOAD",
            status: "uploading",
            leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
          },
          { nowMs: nowMs() }
        );
      }

      if (needsUpload) {
        const prepStat = fs.lstatSync(prep.preparedPath);
        if (prepStat.isSymbolicLink() || !prepStat.isFile() || prepStat.size <= 0 || prepStat.size > MAX_FILE_SIZE_BYTES) {
          throw Object.assign(
            new Error(`Prepared video file size (${prepStat.size} bytes) is outside eBay's 150 MB limit.`),
            { code: "invalid_prepared_video", statusCode: 400, retryable: false }
          );
        }
        const videoBuffer = fs.readFileSync(prep.preparedPath);
        await connector.uploadVideo(job.ebayVideoId, videoBuffer, {
          tenantId,
          fetchImpl,
          expectedSize: prep.preparedBytes,
        });
        job = await store.saveJob(
          {
            ...job,
            uploadedAt: new Date(nowMs()).toISOString(),
            ebayVideoStatus: "PROCESSING",
            status: "checking",
            leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
          },
          { nowMs: nowMs() }
        );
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
      if (err && err.code === "job_already_running") {
        return {
          ok: false,
          code: "job_already_running",
          error: err.message,
          job: presentJob(err.activeJob || job),
        };
      }
      if (job) {
        if (isPermissionError(err)) {
          const missingPerm = err.missingPermission || statusConfig.rules.oauthScopes.value.mediaApi;
          const failedJob = await store.saveJob(
            {
              ...job,
              status: "failed_permission",
              retryable: false,
              missingPermission: missingPerm,
              errorMessage: err.message,
              leaseExpiresAt: null,
            },
            { nowMs: nowMs() }
          );
          return {
            ok: false,
            code: "missing_permission",
            retryable: false,
            missingPermission: missingPerm,
            error: failedJob.errorMessage,
            job: presentJob(failedJob),
          };
        }
        // Non-retryable eBay 4xx rejection unlocks the listing immediately by setting status="failed".
        // Transient network/timeout errors keep ebayVideoId & checkpoint so resume never double-uploads!
        const nonRetryable = err.retryable === false;
        const updated = await store.saveJob(
          {
            ...job,
            errorMessage: err.message,
            ebayStatusMessage: nonRetryable ? err.message : job.ebayStatusMessage || null,
            leaseExpiresAt: null,
            ...(nonRetryable ? { status: "failed", retryable: false, ebayVideoStatus: job.ebayVideoStatus === "PENDING_UPLOAD" ? "UPLOAD_FAILED" : job.ebayVideoStatus } : {}),
          },
          { nowMs: nowMs() }
        );
        return {
          ok: false,
          code: err.code || "ebay_video_error",
          retryable: !nonRetryable,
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
  } finally {
    releaseInProcessLocks(lockKeys);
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
    const statusUpper = cleanStr(latest.status).toUpperCase();

    if (statusUpper === "LIVE") {
      // Preserve existing status="attaching" & beforeSnapshot if resuming after a mid-attach crash!
      if (job.status !== "attaching") {
        job = await store.saveJob(
          {
            ...job,
            ebayVideoStatus: "LIVE",
            ebayStatusMessage: latest.statusMessage || null,
            leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
          },
          { nowMs: nowMs() }
        );
      }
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
        nowMs,
      });
    }

    if (statusUpper === "PENDING_UPLOAD") {
      const msg = "Upload stopped before eBay received the video. Press Send to finish uploading.";
      const interruptedJob = await store.saveJob(
        {
          ...job,
          ebayVideoStatus: "PENDING_UPLOAD",
          ebayStatusMessage: latest.statusMessage || null,
          status: "failed",
          retryable: true,
          errorMessage: msg,
          leaseExpiresAt: null,
        },
        { nowMs: nowMs() }
      );
      return {
        ok: false,
        code: "upload_interrupted",
        retryable: true,
        error: msg,
        job: presentJob(interruptedJob),
      };
    }

    if (TERMINAL_EBAY_FAILURE_STATUSES.has(statusUpper) || statusUpper !== "PROCESSING") {
      const reason = latest.statusMessage || `eBay rejected this video (${latest.status || "UNKNOWN"}).`;
      const failedJob = await store.saveJob(
        {
          ...job,
          ebayVideoStatus: statusUpper || "UNKNOWN",
          ebayStatusMessage: latest.statusMessage || null,
          status: "failed",
          retryable: false,
          errorMessage: reason,
          leaseExpiresAt: null,
        },
        { nowMs: nowMs() }
      );
      return { ok: false, code: "ebay_video_rejected", retryable: false, error: reason, job: presentJob(failedJob) };
    }

    job = await store.saveJob(
      {
        ...job,
        ebayVideoStatus: "PROCESSING",
        ebayStatusMessage: latest.statusMessage || null,
        status: "checking",
        leaseExpiresAt: new Date(nowMs() + leaseMs).toISOString(),
      },
      { nowMs: nowMs() }
    );

    if (i < attempts - 1 && pollDelayMs > 0) {
      await new Promise((r) => setTimeout(r, pollDelayMs));
    }
  }

  // Still processing on eBay — release lease so poll requests can check next.
  const waitingJob = await store.saveJob(
    {
      ...job,
      status: "checking",
      leaseExpiresAt: null,
    },
    { nowMs: nowMs() }
  );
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
  runnerId = `poll-${process.pid}-${crypto.randomBytes(4).toString("hex")}`,
  nowMs = () => Date.now(),
}) {
  if (!cleanStr(tenantId)) {
    return { ok: false, code: "missing_tenant", error: "A signed-in account is required." };
  }
  const listingKey = makeListingKey(listing);

  // Acquire synchronous lock BEFORE any await so concurrent polls cannot double-attach!
  const initialLockKeys = listingLockKeys(tenantId, listing, idempotencyKey ? [`idem:${idempotencyKey}`] : []);
  if (initialLockKeys.length > 0 && !acquireInProcessLocks(initialLockKeys)) {
    return { ok: true, status: "checking", inProgress: true };
  }

  let extraLocks = [];
  try {
    const job = idempotencyKey
      ? await store.getByIdempotencyKey(tenantId, idempotencyKey)
      : listingKey
        ? await store.getLatestForListing(tenantId, listingKey, listing)
        : null;

    if (!job || job.tenantId !== tenantId) {
      return { ok: false, code: "job_not_found", error: "No video job found for this listing." };
    }
    if (listingKey && job.listingKey && job.listingKey !== listingKey) {
      return { ok: false, code: "job_not_found", error: "No video job found for this listing." };
    }
    if (job.status === "live") {
      return { ok: true, status: "live", verified: Boolean(job.diffVerified), videoId: job.ebayVideoId, job: presentJob(job) };
    }
    if (job.status === "failed_permission" || (job.retryable === false && job.missingPermission)) {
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
      return { ok: false, code: "job_failed", retryable: job.retryable !== false, error: job.errorMessage, job: presentJob(job) };
    }
    if (!job.ebayVideoId) {
      return { ok: false, code: "no_ebay_video_id", error: "This job did not reach eBay yet.", job: presentJob(job) };
    }

    // Respect unexpired lease held by another active runner.
    if (
      job.runnerId &&
      job.runnerId !== runnerId &&
      job.leaseExpiresAt &&
      Date.parse(job.leaseExpiresAt) > nowMs()
    ) {
      return { ok: true, status: job.status, inProgress: true, job: presentJob(job) };
    }

    const jobLockKeys = listingLockKeys(tenantId, { listingId: job.listingId, sku: job.sku, offerId: job.offerId })
      .filter((k) => !initialLockKeys.includes(k));
    if (jobLockKeys.length > 0) {
      if (!acquireInProcessLocks(jobLockKeys)) {
        return { ok: true, status: job.status, inProgress: true, job: presentJob(job) };
      }
      extraLocks = jobLockKeys;
    }

    try {
      return await checkAndMaybeAttach({
        job: { ...job, runnerId },
        listingRef: { listingId: job.listingId, sku: job.sku, offerId: job.offerId, listedOnEbay: job.listingApi === "trading" },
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
        const failedJob = await store.saveJob(
          {
            ...job,
            status: "failed_permission",
            retryable: false,
            missingPermission: missingPerm,
            errorMessage: err.message,
            leaseExpiresAt: null,
          },
          { nowMs: nowMs() }
        );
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
  } finally {
    releaseInProcessLocks(extraLocks);
    releaseInProcessLocks(initialLockKeys);
  }
}

// ── Approved Video Draft -> eBay Listing Video Helpers ───────────────────

function readConfinedStockProps(draft, draftsDir = null) {
  const propsPath = cleanStr(draft?.stockCommercial?.propsPath);
  if (!propsPath) return null;
  const resolvedDraftsDir = path.resolve(draftsDir || getDraftsDir());
  const candidate = path.resolve(propsPath);
  if (!isInside(candidate, resolvedDraftsDir)) return null;
  try {
    const lstat = fs.lstatSync(candidate);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
    const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
    return parsed?.commercial && typeof parsed.commercial === "object" ? parsed.commercial : parsed;
  } catch {
    return null;
  }
}

function scanInVideoTextForEbayRules(text, where, trackedMarkers = []) {
  const value = cleanStr(text);
  if (!value) return [];
  const lower = value.toLowerCase();
  const violations = [];

  const hasTrackedLeak =
    EBAY_TRACKED_PATH_RE.test(value) ||
    trackedMarkers.some((marker) => marker && lower.includes(marker.toLowerCase()));
  if (hasTrackedLeak) {
    violations.push({
      rule: "tracked_link_in_video",
      where,
      reason: `Tracked links stay on social posts only and cannot appear inside an eBay listing video (found in ${where}).`,
    });
  } else if (EBAY_URL_RE.test(value) || EBAY_DOMAIN_RE.test(value)) {
    violations.push({
      rule: "no_outside_links",
      where,
      reason: `eBay does not allow outside website links in listing videos (found in ${where}). Remove the link before uploading to eBay.`,
    });
  }

  if (EBAY_EMAIL_RE.test(value)) {
    violations.push({
      rule: "no_contact_info",
      where,
      reason: `eBay does not allow email addresses or contact info in listing videos (found in ${where}).`,
    });
  }

  if (EBAY_PHONE_RE.test(value)) {
    violations.push({
      rule: "no_contact_info",
      where,
      reason: `eBay does not allow phone numbers or contact info in listing videos (found in ${where}).`,
    });
  }

  // Strip emails before checking for standalone @handles so an email isn't double-reported.
  const withoutEmails = value.replace(new RegExp(EBAY_EMAIL_RE.source, "gi"), " ");
  if (EBAY_SOCIAL_HANDLE_RE.test(withoutEmails) || EBAY_OFF_EBAY_CONTACT_RE.test(withoutEmails)) {
    violations.push({
      rule: "no_contact_info",
      where,
      reason: `eBay does not allow outside contact info, social handles, or off-eBay redirects in listing videos (found in ${where}).`,
    });
  }

  return violations;
}

/**
 * Checks eBay's content rules (no outside links, tracked links, or contact info
 * inside the video itself). Deliberately ignores social-only caption fields
 * (draft.description, draft.pinnedComment, draft.trackedLink, draft.siteVariants)
 * because tracked links stay on social posts only and are never sent to eBay.
 */
function checkEbayVideoContentRules({ draft = null, listing = null, videoTitle = null, stockProps = null, draftsDir = null } = {}) {
  const violations = [];
  const props = stockProps || (draft ? readConfinedStockProps(draft, draftsDir) : null);

  const trackedMarkers = [
    cleanStr(draft?.trackedLink?.shortUrl),
    cleanStr(draft?.trackedLink?.trackedUrl),
  ].filter(Boolean);

  const titleText = cleanStr(videoTitle || listing?.title || draft?.title);
  violations.push(...scanInVideoTextForEbayRules(titleText, "video title", trackedMarkers));

  const draftBanner = draft?.stockCommercial?.banner || null;
  const propsBanner = props?.banner || null;
  if (draftBanner?.hasContactLine === true || cleanStr(draftBanner?.contactLine) || cleanStr(propsBanner?.contactLine)) {
    violations.push({
      rule: "no_contact_info",
      where: "stock commercial buy banner",
      reason:
        "This stock commercial includes contact info in its buy banner. eBay does not allow outside links or contact info in listing videos — make a copy with the buy banner turned off.",
    });
  }
  const bannerText = cleanStr(draftBanner?.text || propsBanner?.text);
  if (bannerText) {
    violations.push(...scanInVideoTextForEbayRules(bannerText, "stock commercial buy banner", trackedMarkers));
  }

  const introText = cleanStr(draft?.stockCommercial?.introText || props?.introText);
  if (introText) {
    violations.push(...scanInVideoTextForEbayRules(introText, "on-screen intro text", trackedMarkers));
  }
  const outroText = cleanStr(draft?.stockCommercial?.outroText || props?.outroText);
  if (outroText) {
    violations.push(...scanInVideoTextForEbayRules(outroText, "on-screen outro text", trackedMarkers));
  }

  if (draft && draft.captionsEnabled !== false) {
    const cues = Array.isArray(draft?.captions?.cues)
      ? draft.captions.cues
      : Array.isArray(props?.captions?.cues)
        ? props.captions.cues
        : [];
    const captionText = cues
      .map((c) => (Array.isArray(c?.lines) ? c.lines.join(" ") : cleanStr(c?.text)))
      .filter(Boolean)
      .join(" ");
    if (captionText) {
      violations.push(...scanInVideoTextForEbayRules(captionText, "burned-in captions", trackedMarkers));
    }
  }

  if (draft && draft.voiceoverEnabled !== false) {
    const spokenText = cleanStr(draft?.spokenScript?.spokenText);
    if (spokenText) {
      violations.push(...scanInVideoTextForEbayRules(spokenText, "voiceover script", trackedMarkers));
    }
  }

  // Deduplicate identical messages while preserving order.
  const seen = new Set();
  const unique = [];
  for (const v of violations) {
    const key = `${v.rule}:${v.where}:${v.reason}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(v);
    }
  }

  return {
    ok: unique.length === 0,
    violations: unique,
    error: unique.length ? unique.map((v) => v.reason).join(" ") : null,
  };
}

function mergeDraftListing(draft, listingOverride = null) {
  const fromDraft = extractDraftEbayListing(draft);
  if (!listingOverride || typeof listingOverride !== "object") return fromDraft;
  const merged = {
    listingId: cleanStr(listingOverride.listingId || fromDraft?.listingId) || null,
    sku: cleanStr(listingOverride.sku || fromDraft?.sku) || null,
    offerId: cleanStr(listingOverride.offerId || fromDraft?.offerId) || null,
    title: cleanStr(listingOverride.title || fromDraft?.title || draft?.title) || null,
    slug: cleanStr(listingOverride.slug || fromDraft?.slug) || null,
    listedOnEbay: Boolean(
      listingOverride.listedOnEbay ||
        fromDraft?.listedOnEbay ||
        listingOverride.listingId ||
        listingOverride.offerId
    ),
  };
  if (!merged.listedOnEbay || (!merged.listingId && !merged.offerId && !merged.sku)) return null;
  return merged;
}

function evaluateVideoDraftForEbay({ draft, tenantId, listingOverride = null, stockProps = null, draftsDir = null } = {}) {
  if (!cleanStr(tenantId)) {
    return { ok: false, code: "missing_tenant", error: "A signed-in account is required." };
  }
  if (!draft || typeof draft !== "object") {
    return { ok: false, code: "draft_not_found", error: "Video draft not found." };
  }
  if (cleanStr(draft.tenantId) !== cleanStr(tenantId)) {
    return { ok: false, code: "forbidden_draft", error: "This video draft belongs to another account." };
  }

  const blocked = checkBlockedItem({ draft, items: draft.items, listing: listingOverride, title: draft.title });
  if (blocked.blocked) {
    return { ok: false, code: "blocked_item", error: blocked.reason };
  }

  if (!isDraftApproved(draft)) {
    return {
      ok: false,
      code: "draft_not_approved",
      error: "Approve this video draft first before putting it on an eBay listing.",
    };
  }

  if (draft.stockCommercial?.mode === "roundup" || (Array.isArray(draft.items) && draft.items.length > 1)) {
    return {
      ok: false,
      code: "roundup_not_allowed",
      error: "Roundup videos show multiple items and cannot be attached to one eBay listing. Use a single-item video draft.",
    };
  }

  const listing = mergeDraftListing(draft, listingOverride);
  if (!listing) {
    return {
      ok: false,
      code: "not_ebay_item",
      error: "This video draft does not belong to a listed eBay item yet.",
    };
  }

  const listingBlocked = checkBlockedItem(listing);
  if (listingBlocked.blocked) {
    return { ok: false, code: "blocked_item", error: listingBlocked.reason };
  }

  const contentCheck = checkEbayVideoContentRules({
    draft,
    listing,
    videoTitle: listing.title || draft.title,
    stockProps,
    draftsDir,
  });
  if (!contentCheck.ok) {
    return {
      ok: false,
      code: "video_content_not_eligible",
      error: contentCheck.error,
      violations: contentCheck.violations,
      listing,
    };
  }

  return { ok: true, listing, contentCheck };
}

async function previewVideoDraftForEbay({
  draftId,
  draft: providedDraft = null,
  tenantId,
  listingOverride = null,
  stockProps = null,
  draftsDir = null,
  commercialsDir = COMMERCIALS_DIR,
  allowedRoots = null,
  isOwner,
  execFileImpl,
  probeImpl,
  env = process.env,
  nowMs = () => Date.now(),
} = {}) {
  const draft = providedDraft || (draftId ? await getDraft(String(draftId)) : null);
  const evalRes = evaluateVideoDraftForEbay({ draft, tenantId, listingOverride, stockProps, draftsDir });
  if (!evalRes.ok) return evalRes;

  const videoPath = `draft:${draft.id}`;
  const resolved = resolveAllowedVideoPath(videoPath, {
    tenantId,
    draft,
    draftsDir,
    commercialsDir,
    allowedRoots,
    isOwner,
    env,
  });
  if (!resolved || !fs.existsSync(resolved)) {
    return {
      ok: false,
      code: "video_file_missing",
      error: "This approved video draft does not have a rendered MP4 video file yet. Render the video file first before putting it on eBay.",
      draftId: draft.id,
      listing: evalRes.listing,
    };
  }

  const preview = await previewListingVideo({
    listing: evalRes.listing,
    videoPath,
    tenantId,
    draft,
    draftsDir,
    commercialsDir,
    allowedRoots,
    isOwner,
    execFileImpl,
    probeImpl,
    env,
    nowMs,
  });
  if (!preview.ok) {
    return { ...preview, draftId: draft.id, listing: evalRes.listing };
  }

  return {
    ...preview,
    draftId: draft.id,
    videoPath,
    listing: evalRes.listing,
    rulesCheck: {
      lengthOk: true,
      sizeOk: true,
      formatOk: true,
      contentOk: true,
      trackedLinksSocialOnly: true,
    },
  };
}

function summarizeDraftEbayState(result, listing) {
  const job = result?.job || null;
  return {
    status: result?.status || job?.status || (result?.ok ? "checking" : "failed"),
    videoId: result?.videoId || job?.ebayVideoId || null,
    idempotencyKey: job?.idempotencyKey || null,
    listingKey: job?.listingKey || makeListingKey(listing) || null,
    listingId: job?.listingId || listing?.listingId || null,
    sku: job?.sku || listing?.sku || null,
    offerId: job?.offerId || listing?.offerId || null,
    listingApi: result?.listingApi || job?.listingApi || null,
    ebayVideoStatus: job?.ebayVideoStatus || null,
    ebayStatusMessage: job?.ebayStatusMessage || null,
    errorMessage: result?.ok ? null : result?.error || job?.errorMessage || null,
    verified: Boolean(result?.verified || job?.diffVerified),
    attachedAt: job?.attachedAt || null,
    steps: job?.steps || [],
  };
}

async function sendVideoDraftToEbay({
  draftId,
  draft: providedDraft = null,
  tenantId,
  listingOverride = null,
  approval,
  stockProps = null,
  draftsDir = null,
  persistDraftState = true,
  connector = new EbayConnector(),
  fetchImpl = fetch,
  tradingUrl,
  store = createVideoJobStore(),
  allowedRoots = null,
  commercialsDir = COMMERCIALS_DIR,
  isOwner,
  outputDir,
  execFileImpl,
  probeImpl,
  env = process.env,
  runnerId,
  leaseMs = DEFAULT_LEASE_MS,
  maxPollAttempts = 3,
  pollDelayMs = 0,
  nowMs = () => Date.now(),
} = {}) {
  const draft = providedDraft || (draftId ? await getDraft(String(draftId)) : null);
  const evalRes = evaluateVideoDraftForEbay({ draft, tenantId, listingOverride, stockProps, draftsDir });
  if (!evalRes.ok) return evalRes;

  const videoPath = `draft:${draft.id}`;
  const resolved = resolveAllowedVideoPath(videoPath, {
    tenantId,
    draft,
    draftsDir,
    commercialsDir,
    allowedRoots,
    isOwner,
    env,
  });
  if (!resolved || !fs.existsSync(resolved)) {
    return {
      ok: false,
      code: "video_file_missing",
      error: "This approved video draft does not have a rendered MP4 video file yet. Render the video file first before putting it on eBay.",
      draftId: draft.id,
      listing: evalRes.listing,
    };
  }

  const result = await sendVideoToEbayListing({
    tenantId,
    listing: evalRes.listing,
    videoPath,
    draft,
    draftsDir,
    approval,
    connector,
    fetchImpl,
    tradingUrl,
    store,
    allowedRoots,
    commercialsDir,
    isOwner,
    outputDir,
    execFileImpl,
    probeImpl,
    env,
    runnerId,
    leaseMs,
    maxPollAttempts,
    pollDelayMs,
    nowMs,
  });

  if (persistDraftState && draft.id && result.job) {
    await recordDraftEbayVideoState(draft.id, summarizeDraftEbayState(result, evalRes.listing)).catch(() => {});
  }

  return { ...result, draftId: draft.id, listing: evalRes.listing };
}

async function pollVideoDraftEbayStatus({
  draftId,
  draft: providedDraft = null,
  tenantId,
  listingOverride = null,
  idempotencyKey = undefined,
  persistDraftState = true,
  connector = new EbayConnector(),
  fetchImpl = fetch,
  tradingUrl,
  store = createVideoJobStore(),
  runnerId,
  nowMs = () => Date.now(),
} = {}) {
  if (!cleanStr(tenantId)) {
    return { ok: false, code: "missing_tenant", error: "A signed-in account is required." };
  }
  const draft = providedDraft || (draftId ? await getDraft(String(draftId)) : null);
  if (!draft) {
    return { ok: false, code: "draft_not_found", error: "Video draft not found." };
  }
  if (cleanStr(draft.tenantId) !== cleanStr(tenantId)) {
    return { ok: false, code: "forbidden_draft", error: "This video draft belongs to another account." };
  }
  const listing =
    mergeDraftListing(draft, listingOverride) ||
    (draft.ebayListingVideo
      ? {
          listingId: draft.ebayListingVideo.listingId || null,
          sku: draft.ebayListingVideo.sku || null,
          offerId: draft.ebayListingVideo.offerId || null,
          listedOnEbay: true,
        }
      : null);

  const result = await pollEbayListingVideoJob({
    tenantId,
    listing: listing || {},
    idempotencyKey: idempotencyKey || draft.ebayListingVideo?.idempotencyKey || undefined,
    connector,
    fetchImpl,
    tradingUrl,
    store,
    runnerId,
    nowMs,
  });

  if (persistDraftState && draft.id && result.job) {
    await recordDraftEbayVideoState(draft.id, summarizeDraftEbayState(result, listing || {})).catch(() => {});
  }

  return { ...result, draftId: draft.id, listing };
}

module.exports = {
  SEND_VIDEO_CONFIRM,
  ACTIVE_JOB_STATUSES,
  TERMINAL_EBAY_FAILURE_STATUSES,
  CONFIRMED_MARKETPLACES,
  DEFAULT_UPLOADS_DIR,
  DEFAULT_JOBS_FILE,
  isOwnerTenant,
  tenantFolderName,
  getTenantUploadsDir,
  getTenantReadyDir,
  makeListingKey,
  makeIdempotencyKey,
  isCommercialForItem,
  listVideosForListing,
  resolveAllowedVideoPath,
  verifyVideoApproval,
  verifyListingIdentityMatch,
  snapshotInventoryListing,
  snapshotTradingListing,
  validateListingEligibleForVideo,
  compareListingSnapshots,
  compareListingStates,
  readListingState,
  createVideoJobStore,
  buildStepView,
  presentJob,
  previewListingVideo,
  sendVideoToEbayListing,
  pollEbayListingVideoJob,
  checkEbayVideoContentRules,
  evaluateVideoDraftForEbay,
  previewVideoDraftForEbay,
  sendVideoDraftToEbay,
  pollVideoDraftEbayStatus,
};
