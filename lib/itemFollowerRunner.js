const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { checkRecord, expectedVideoFor } = require("./postChecker/checks");
const { buildDeps: buildPostCheckDeps } = require("./postChecker/wiring");
const { withRetry } = require("./retry");
const { MultiPlatformPoster } = require("./multiPlatformPoster");
const { assertListable } = require("./listingGuards");
const { postToSocialMedia } = require("./socialMediaPosters");
const { buildCaption } = require("./channels/socialMediaConnector");
const credentials = require("./supabaseCredentials");
const inventory = require("./supabaseInventory");
const pinterestTenant = require("./pinterestTenant");
const { uploadPublicImage } = require("./supabaseStorage");

const execFileAsync = promisify(execFile);
const FEED_URL = "https://jardinsoutpost.pages.dev/feed.csv";
const STORE_TO_SOCIAL_VIDEO = Object.freeze({
  facebook: "facebook", instagram: "instagram", youtube: "tiktok", tiktok: "tiktok",
  pinterest: "tiktok", twitter: "tiktok",
});
const FEED_TENANT = () => process.env.SHOPPING_FEED_TENANT_ID || process.env.PLATFORM_OWNER_TENANT_ID;

function parseMediaDescription(description = "") {
  const match = String(description).match(/<!-- STYLEFRAME_MEDIA:\s*(\{.*?\})\s*-->/s);
  if (!match) return {};
  try { return JSON.parse(match[1]); } catch { return {}; }
}
function mergeMediaDescription(description = "", media) {
  const current = parseMediaDescription(description);
  const marker = `<!-- STYLEFRAME_MEDIA: ${JSON.stringify({ ...current, ...media })} -->`;
  return /<!-- STYLEFRAME_MEDIA:\s*\{.*?\}\s*-->/s.test(description)
    ? String(description).replace(/<!-- STYLEFRAME_MEDIA:\s*\{.*?\}\s*-->/s, marker)
    : `${description}\n\n${marker}`;
}
function csvRows(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted && char === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(cell); cell = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [headers, ...data] = rows;
  return data.map((values) => Object.fromEntries((headers || []).map((name, i) => [name, values[i] || ""])));
}
function priceAndQuantityMatch(actualPrice, actualQuantity, expectedPrice, expectedQuantity) {
  const price = Number(actualPrice);
  const quantity = Number(actualQuantity);
  return Number.isFinite(price) && Math.abs(price - Number(expectedPrice)) < 0.005 && Number.isInteger(quantity) && quantity === Number(expectedQuantity);
}
function socialPlatform(platform) {
  return platform === "twitter" ? "twitter" : platform;
}
function captionWithLink(caption, link, maxLength) {
  const suffix = `\n${link}`;
  if (suffix.length >= maxLength) throw new Error("The product link is too long for this social platform's caption limit.");
  return `${String(caption || "").slice(0, maxLength - suffix.length).trimEnd()}${suffix}`;
}
function fileExtension(contentType) {
  if (/image\/png/i.test(contentType)) return ".png";
  if (/image\/webp/i.test(contentType)) return ".webp";
  return ".jpg";
}

async function obtainProductPhoto(product) {
  const source = String(product.image_url || "");
  if (!source) throw new Error("No real product photo is saved; commercial generation was not attempted with placeholder imagery.");
  if (source.startsWith("/")) {
    const filePath = path.resolve(process.cwd(), "public", source.replace(/^\/+/, ""));
    const root = path.resolve(process.cwd(), "public") + path.sep;
    if (!filePath.startsWith(root)) throw new Error("The saved product photo path is outside the public media directory.");
    const bytes = await fs.readFile(filePath);
    return { path: filePath, cleanup: async () => {}, bytes };
  }
  const url = new URL(source);
  const trustedOrigin = process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).origin : null;
  if (url.protocol !== "https:" || url.origin !== trustedOrigin || !url.pathname.includes("/storage/v1/object/public/")) {
    throw new Error("Commercial generation only downloads the item's own public Supabase Storage photo.");
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Product photo download failed (HTTP ${response.status}).`);
  const contentType = response.headers.get("content-type") || "";
  if (!/^image\/(jpeg|png|webp)$/i.test(contentType)) throw new Error("The saved product photo is not a supported JPEG, PNG, or WebP image.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 15 * 1024 * 1024) throw new Error("The product photo is empty or larger than 15 MB.");
  const filePath = path.join(os.tmpdir(), `follower-${crypto.randomUUID()}${fileExtension(contentType)}`);
  await fs.writeFile(filePath, bytes, { mode: 0o600 });
  return { path: filePath, cleanup: () => fs.rm(filePath, { force: true }), bytes };
}

async function getPinterestImageUrl(product) {
  const photo = await obtainProductPhoto(product);
  try {
    if (/^https:\/\//i.test(String(product.image_url || ""))) return product.image_url;
    const ext = path.extname(photo.path).toLowerCase();
    const contentType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    const filename = `${String(product.sku || "item").replace(/[^a-z0-9_-]/gi, "-")}-pinterest${ext || ".jpg"}`;
    return await uploadPublicImage(photo.bytes, filename, contentType);
  } finally { await photo.cleanup(); }
}

async function generateCommercials(product, { storeLink, repo = inventory } = {}) {
  const media = parseMediaDescription(product.description);
  if (media.commercial_url && /^https:\/\//i.test(media.commercial_url)) {
    const saved = await repo.getItemCommercialAsset(product.tenant_id, product.sku);
    if (saved?.status === "completed" && saved.video_url === media.commercial_url) return { media, asset: saved, generated: false };
  }
  let photo;
  let outputDir;
  try {
    photo = await obtainProductPhoto(product);
    const script = path.join(process.cwd(), "scripts", "commercial_cutter.py");
    const safeSlug = String(product.sku || "item").toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 60);
    outputDir = path.join(os.tmpdir(), `commercial-${crypto.randomUUID()}`);
    await fs.mkdir(outputDir, { recursive: true, mode: 0o700 });
    const payload = {
      title: product.title,
      sku: product.sku,
      brand: product.brand || "",
      price: Number(product.price),
      store_link: storeLink,
      stills: [photo.path],
    };
    if (!(payload.price > 0)) throw new Error("A real positive product price is required to render the commercial.");
    let result;
    try {
      const { stdout, stderr } = await execFileAsync(process.env.CARD_BRAIN_PYTHON || "python3", [script, "--follower", "--output-dir", outputDir, "--json", JSON.stringify(payload)], {
        cwd: process.cwd(), env: process.env, timeout: 8 * 60 * 1000, maxBuffer: 8 * 1024 * 1024,
      });
      const match = stdout.match(/SUMMARY_JSON:\s*([\s\S]*?)\s*$/);
      if (!match) throw new Error((stderr || "Commercial cutter returned no result summary.").trim().slice(0, 700));
      result = JSON.parse(match[1]);
    } catch (error) {
      await repo.saveItemCommercialAsset(product.tenant_id, product.sku, {
        status: "failed", store_url: storeLink, error_message: String(error?.message || error).slice(0, 1500),
      });
      throw error;
    }
    if (!result?.passed || !result.path) throw new Error("Commercial render failed verification: no verified MP4 was produced.");
    const expectedRoot = path.resolve(outputDir) + path.sep;
    const videoPath = path.resolve(result.path);
    if (!videoPath.startsWith(expectedRoot)) throw new Error("Commercial output escaped its temporary media directory.");
    const video = await fs.readFile(videoPath);
    const videoUrl = await require("./supabaseStorage").uploadPublicVideo(video, `${safeSlug}-follower-9-16.mp4`);
    const updated = { commercial_url: videoUrl, commercial_license: result.music?.license };
    const description = mergeMediaDescription(product.description, updated);
    await repo.saveProductDescription(product.tenant_id, product.sku, description);
    const asset = {
      status: "completed", video_url: videoUrl, store_url: storeLink,
      duration_seconds: result.durationSeconds, width: result.width, height: result.height,
      fps: result.fps, source_photo_count: result.sourcePhotoCount,
      music_license: result.music?.license, music_provenance: result.music || {},
      verification: result.checks || {}, narration: result.narration || {},
    };
    await repo.saveItemCommercialAsset(product.tenant_id, product.sku, asset);
    return { media: { ...media, ...updated }, asset, generated: true };
  } finally {
    if (photo && photo.cleanup) await photo.cleanup();
    if (outputDir) await fs.rm(outputDir, { recursive: true, force: true });
  }
}

async function socialToken(userId, platform) {
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    SECRET_KEY: process.env.SECRET_KEY,
  };
  const fresh = await credentials.refreshCredentialsIfNeeded(env, userId, platform);
  return fresh?.accessToken || null;
}

async function downloadCommercial(url) {
  const parsed = new URL(url);
  const expected = process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).origin : null;
  if (parsed.protocol !== "https:" || parsed.origin !== expected || !parsed.pathname.includes("/storage/v1/object/public/")) {
    throw new Error("The commercial video is not hosted in the configured public media bucket.");
  }
  const response = await fetch(parsed, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Commercial download failed (HTTP ${response.status}).`);
  const type = response.headers.get("content-type") || "";
  if (!/^video\/mp4/i.test(type)) throw new Error("The stored commercial is not an MP4 video.");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 250 * 1024 * 1024) throw new Error("The commercial file is empty or exceeds the social upload limit.");
  return bytes;
}

function buildStepProcessor({ repo = inventory, poster = new MultiPlatformPoster(), fetchImpl = fetch } = {}) {
  return async function processStep({ follower, product, records, step: current }) {
    if (current.key === "commercial") {
      const liveStoreUrl = records.find((record) => ["posted", "active"].includes(record.status) && record.listing_url && /^https:\/\//i.test(record.listing_url))?.listing_url;
      const storeLink = liveStoreUrl || product.store_link;
      if (!storeLink) throw new Error("No real HTTPS live store listing URL is available for the Shop now end card.");
      try {
        const result = await generateCommercials({ ...product, tenant_id: follower.tenant_id, sku: follower.sku }, { storeLink, repo });
        product.description = mergeMediaDescription(product.description || "", result.media);
        return { status: "done", detail: result.generated ? "Verified 1080×1920, 18-second real-photo commercial was stored with the item and licensed music provenance." : "Verified item commercial already exists in the product media bucket.", url: result.media.commercial_url };
      } catch (error) {
        await repo.saveItemCommercialAsset(follower.tenant_id, follower.sku, { status: "failed", store_url: storeLink, error_message: String(error?.message || error).slice(0, 1500) }).catch(() => {});
        throw error;
      }
    }
    if (current.key === "shopping_feed") {
      const tenant = FEED_TENANT();
      if (!tenant || String(tenant) !== String(follower.tenant_id)) throw new Error("The public Google Shopping feed is not configured for this item's tenant.");
      const response = await fetchImpl(FEED_URL, { signal: AbortSignal.timeout(15_000), headers: { Accept: "text/csv" } });
      if (!response.ok) { const error = new Error(`Google Shopping feed returned HTTP ${response.status}.`); error.statusCode = response.status; throw error; }
      const items = csvRows(await response.text());
      const row = items.find((entry) => entry.id === follower.sku);
      if (!row) throw new Error(`The published feed has no row for SKU ${follower.sku}.`);
      if (row.price !== `${Number(follower.expected_price).toFixed(2)} USD`) throw new Error(`Feed price mismatch for SKU ${follower.sku}: expected ${Number(follower.expected_price).toFixed(2)} USD, received ${row.price || "blank"}.`);
      if (!row.link || !row.image_link) throw new Error(`Feed row for SKU ${follower.sku} is missing its real product/listing link or image.`);
      return { status: "done", detail: `Verified in ${FEED_URL} at ${row.price}.`, url: FEED_URL };
    }
    if (current.key.startsWith("store:")) {
      const platform = current.key.slice(6);
      const connectionAliases = platform === "tiktok" ? new Set(["tiktok", "tiktok-shop"]) : new Set([platform]);
      const connection = (await repo.listChannelAccounts(follower.tenant_id)).some((entry) => connectionAliases.has(entry.marketplace) && entry.status === "connected");
      if (!connection) return { status: "not_connected", detail: `${current.label} is not connected for this workspace.` };
      if (platform === "whatnot" && String(follower.tenant_id) !== String(process.env.PLATFORM_OWNER_TENANT_ID || "")) return { status: "not_connected", detail: "Whatnot uses an owner-level credential and is not connected to this tenant." };
      const existing = records.find((record) => record.marketplace === platform);
      if (existing && existing.status !== "error") {
        const deps = buildPostCheckDeps();
        const verdict = await checkRecord(existing, { tenantId: follower.tenant_id, fetch: fetchImpl, token: deps.token, connection: deps.connection, env: process.env });
        if (verdict.state === "landed") {
          if (priceAndQuantityMatch(verdict.actualPrice, verdict.actualQuantity, follower.expected_price, follower.expected_quantity)) return { status: "done", detail: `${current.label} is live at the approved price and stock.`, url: existing.listing_url || verdict.url || null };
          throw new Error(`${current.label} is live, but its API did not confirm the expected price and stock. Expected $${Number(follower.expected_price).toFixed(2)} / ${follower.expected_quantity}; received ${verdict.actualPrice ?? "unavailable"} / ${verdict.actualQuantity ?? "unavailable"}. No duplicate listing was attempted.`);
        }
        if (verdict.state !== "missing" && verdict.state !== "failed") throw new Error(`${current.label} could not confirm whether a listing exists: ${verdict.detail} No duplicate listing was attempted.`);
      }
      assertListable({ ...product, sku: follower.sku });
      if (!(Number(product.price) > 0) || Number(product.price) !== Number(follower.expected_price) || Number(product.quantity) !== Number(follower.expected_quantity)) throw new Error("The product price or stock changed after owner approval. No listing was attempted.");
      const result = (await poster.postToAllPlatforms(follower.tenant_id, { ...product, sku: follower.sku }, [platform], { live: true }))[platform];
      if (!result?.success) { const error = new Error(result?.error || result?.note || `${current.label} rejected the approved listing.`); error.statusCode = result?.statusCode; throw error; }
      await repo.recordPostOutcome({ tenantId: follower.tenant_id, sku: follower.sku, marketplace: platform, result, videoUrl: expectedVideoFor(platform, poster.collectMedia({ ...product, sku: follower.sku })) });
      await repo.setProductPublished(follower.tenant_id, follower.sku, true);
      const savedRecords = await repo.listPostRecords(follower.tenant_id, { sku: follower.sku });
      const saved = savedRecords.find((record) => record.marketplace === platform);
      if (!saved) throw new Error(`${current.label} accepted the listing but its result was not saved for verification.`);
      const deps = buildPostCheckDeps();
      const verdict = await checkRecord(saved, { tenantId: follower.tenant_id, fetch: fetchImpl, token: deps.token, connection: deps.connection, env: process.env });
      if (verdict.state !== "landed" || !priceAndQuantityMatch(verdict.actualPrice, verdict.actualQuantity, follower.expected_price, follower.expected_quantity)) {
        throw new Error(`${current.label} accepted the listing, but live price/stock verification failed: ${verdict.detail}; actual ${verdict.actualPrice ?? "unavailable"} / ${verdict.actualQuantity ?? "unavailable"}.`);
      }
      return { status: "done", detail: `${current.label} is live at the approved price and stock.`, url: result.url || saved.listing_url || null };
    }
    if (current.key.startsWith("social:")) {
      const platform = socialPlatform(current.key.slice(7));
      const connected = platform === "pinterest"
        ? Boolean(await pinterestTenant.getPinterestCredentials(follower.tenant_id).catch(() => null))
        : (await credentials.listConnectedPlatforms({ SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY }, follower.approved_by)).some((entry) => entry.platform === platform);
      if (!connected) return { status: "not_connected", detail: `${current.label} is not connected for this workspace.` };
      const savedStep = (follower.steps || []).find((entry) => entry.key === current.key);
      if (savedStep?.remoteId && savedStep?.url) return { status: "done", detail: `The approved ${current.label} post is recorded.`, remoteId: savedStep.remoteId, url: savedStep.url };
      assertListable({ ...product, sku: follower.sku });
      const productLink = records.find((record) => ["posted", "active"].includes(record.status) && record.listing_url && /^https:\/\//i.test(record.listing_url))?.listing_url;
      if (!productLink) throw new Error(`No real live listing URL exists for ${follower.sku}; the social post was not attempted.`);
      if (platform === "pinterest") {
        const boardId = String(savedStep?.boardId || current.boardId || "");
        if (!boardId) throw new Error("Choose a Pinterest board before publishing this approved item Pin.");
        const pinterestCredentials = await pinterestTenant.refreshPinterestCredentialsIfNeeded(follower.tenant_id);
        if (!pinterestCredentials?.accessToken) return { status: "not_connected", detail: "Pinterest has no usable tenant access token; reconnect Pinterest before pinning." };
        const imageUrl = await getPinterestImageUrl(product);
        const title = String(product.title || follower.sku).slice(0, 100);
        const cleanDescription = String(product.description || "").replace(/<!-- STYLEFRAME_MEDIA:\s*\{.*?\}\s*-->/s, "").trim();
        const pinDescription = `${cleanDescription}${cleanDescription ? "\n\n" : ""}$${Number(product.price).toFixed(2)}`.slice(0, 800);
        const pin = {
          product: { ...product, sku: follower.sku }, imageUrl, boardId,
          title, description: pinDescription, link: productLink,
          altText: `Product photo of ${title}${product.condition ? `, ${product.condition}` : ""}`.slice(0, 500),
        };
        const result = await postToSocialMedia("pinterest", null, pinDescription, pinterestCredentials.accessToken, { confirm: "PUBLISH_LIVE", pin, ownerApproved: true });
        if (!result?.url || result.success === false || !result.pinId) throw new Error(result?.error || "Pinterest returned no Pin URL or ID.");
        await repo.recordPostOutcome({ tenantId: follower.tenant_id, sku: follower.sku, marketplace: "pinterest", result, videoUrl: null });
        const savedRecords = await repo.listPostRecords(follower.tenant_id, { sku: follower.sku });
        const saved = savedRecords.find((record) => record.marketplace === "pinterest");
        if (!saved) throw new Error("Pinterest created a Pin, but its result was not saved for verification.");
        const verdict = await checkRecord(saved, { tenantId: follower.tenant_id, fetch: fetchImpl, token: async () => pinterestCredentials.accessToken, env: process.env });
        if (verdict.state !== "landed") throw new Error(`Pinterest created Pin ${result.pinId}, but read-back verification failed: ${verdict.detail}`);
        return { status: "done", detail: `Pin created and verified on Pinterest with the real item link: ${productLink}`, remoteId: String(result.pinId), url: result.url };
      }
      const mediaInfo = parseMediaDescription(product.description);
      const videoUrl = mediaInfo.commercial_url;
      if (!videoUrl) throw new Error("No verified commercial video URL is available; the social post was not attempted.");
      const [token, video] = await Promise.all([socialToken(follower.approved_by, platform), platform === "threads" ? Promise.resolve(null) : downloadCommercial(videoUrl)]);
      if (!token) return { status: "not_connected", detail: `${current.label} has no usable owner OAuth token; no post was attempted.` };
      const captionBase = buildCaption({ title: product.title, description: product.description || "", price: `$${Number(product.price).toFixed(2)}`, keyFeatures: [] }, platform);
      const caption = captionWithLink(captionBase, productLink, require("./socialMediaPosters").PLATFORM_CONFIG[platform]?.captionMaxLength || 280);
      const result = await postToSocialMedia(platform, video, caption, token, { confirm: "PUBLISH_LIVE", videoUrl, ownerApproved: true });
      if (!result?.url || result.success === false) throw new Error(result?.error || `${current.label} returned no post URL.`);
      return { status: "done", detail: `Published with the real item link: ${productLink}`, remoteId: String(result.videoId || result.mediaId || result.postId || result.pinId || result.id || ""), url: result.url };
    }
    throw new Error(`Unknown follower step ${current.key}.`);
  };
}

function createFollowerDeps(options = {}) {
  const { getFollower } = require("./itemFollower");
  const repo = options.repo || inventory;
  const stepProcessor = buildStepProcessor({ repo, poster: options.poster, fetchImpl: options.fetch || fetch });
  return {
    getFollower: (id) => repo.getItemFollower(options.tenantId, id),
    getProduct: (tenantId, sku) => repo.getProductForRepost(tenantId, sku),
    listRecords: (tenantId, sku) => repo.listPostRecords(tenantId, { sku }),
    listStoreConnections: (tenantId) => repo.listChannelAccounts(tenantId),
    listSocialConnections: async (userId, tenantId) => {
      const env = { SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY };
      const userConnections = await credentials.listConnectedPlatforms(env, userId).catch(() => []);
      const social = (userConnections || []).filter((connection) => connection.platform !== "pinterest");
      const pinterestConnection = await pinterestTenant.getPinterestCredentials(tenantId).catch(() => null);
      if (pinterestConnection) social.push({ platform: "pinterest", accountIdentifier: pinterestConnection.accountIdentifier });
      return social;
    },
    saveFollower: (id, fields) => repo.saveItemFollower(options.tenantId, id, fields),
    listActiveFollowers: async (limit) => repo.listItemFollowers(options.tenantId, { limit }).then((rows) => rows.filter((row) => row.state === "active")),
    processStep: stepProcessor,
    sleep: options.sleep,
    onRetry: options.onRetry,
    onFollowerError: options.onFollowerError || ((id, error) => console.error(`[item-follower] ${id}: ${error.message}`)),
  };
}

async function runApprovedFollowers(options = {}) {
  const { runItemFollowers } = require("./itemFollower");
  return runItemFollowers(createFollowerDeps(options), options);
}

async function stopSoldItemFollowers(options = {}) {
  const { stopSoldFollowers } = require("./itemFollower");
  return stopSoldFollowers(createFollowerDeps(options), options);
}

module.exports = { FEED_URL, csvRows, priceAndQuantityMatch, captionWithLink, parseMediaDescription, mergeMediaDescription, obtainProductPhoto, generateCommercials, buildStepProcessor, createFollowerDeps, runApprovedFollowers, stopSoldItemFollowers };
