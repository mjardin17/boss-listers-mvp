"use strict";
// lib/videoSiteVariants.js
// "One video, every site" for CHANNEL GROWTH.
// From one approved video draft, creates per-site draft variants:
//   - YouTube Short: title, description with tracked link, tags
//   - TikTok: caption, hashtags, no "link in bio to buy" wording, promotional content label
//   - Instagram Reel: caption, hashtags
// Reuses buildCaption (lib/channels/socialMediaConnector.js) and the existing posters/validators
// (lib/socialMediaPosters.js). Every variant starts as a draft; nothing posts until Joshua
// approves. Sites that are not connected explicitly show "not connected" with a link to /signin.

const { buildCaption } = require("./channels/socialMediaConnector");
const {
  PLATFORM_CONFIG,
  validateCaption,
  tiktokPostInfo,
  postVideoByUrl,
} = require("./socialMediaPosters");
const { checkSocialAccount } = require("./socialAccountHealth");
const { listSites } = require("./signinSites");

const SIGNIN_HUB_URL = "/signin";
const APPROVED_DRAFT_STATUSES = new Set(["ready_for_review", "approved", "published"]);
const SUPPORTED_SITES = ["youtube", "tiktok", "instagram"];

const LINK_IN_BIO_PATTERNS = [
  /\b(?:click|tap|hit|check|see|use|visit)?\s*(?:the\s+)?link\s+in\s+(?:my\s+|our\s+|the\s+)?bio\s+to\s+(?:buy|shop|order|purchase)\b/gi,
  /\blink\s+in\s+(?:my\s+|our\s+|the\s+)?bio\b/gi,
  /\bbuy\s+(?:via|through|from)\s+(?:the\s+)?(?:link\s+in\s+)?bio\b/gi,
  /\bshop\s+(?:via|through|from)\s+(?:the\s+)?(?:link\s+in\s+)?bio\b/gi,
];

/**
 * Strip forbidden TikTok "link in bio to buy" / "link in bio" wording cleanly.
 */
function sanitizeTikTokCaption(text) {
  let out = String(text || "");
  for (const re of LINK_IN_BIO_PATTERNS) {
    out = out.replace(re, "");
  }
  return out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanHashtag(raw) {
  const cleaned = String(raw || "")
    .replace(/^#+/, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 28);
  return cleaned ? `#${cleaned}` : null;
}

function extractHashtags(draft, limit = 8) {
  const tags = [];
  const seen = new Set();
  const add = (value) => {
    const h = cleanHashtag(value);
    if (!h) return;
    const key = h.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    tags.push(h);
  };

  for (const t of Array.isArray(draft?.tags) ? draft.tags : []) add(t);
  if (draft?.channel?.niche === "cards") {
    add("tradingcards");
    add("pokecards");
  } else if (draft?.channel?.niche === "diecast") {
    add("hotwheels");
    add("diecast");
  }
  for (const it of Array.isArray(draft?.items) ? draft.items : []) {
    if (it?.set) add(it.set);
  }
  add("collectibles");
  return tags.slice(0, limit);
}

function productInputFromDraft(draft) {
  const items = Array.isArray(draft?.items) ? draft.items : [];
  const first = items[0] || {};
  const priceText =
    first.priceMedian != null && Number.isFinite(Number(first.priceMedian))
      ? `recent sold around $${Number(first.priceMedian).toFixed(2)}`
      : "check listing for current price";
  const keyFeatures = extractHashtags(draft, 5).map((h) => h.replace(/^#/, ""));
  const summaryLines = items
    .slice(0, 3)
    .map((it) => `${it.title}${it.condition ? ` (${it.condition})` : ""}`)
    .join(" · ");

  return {
    title: String(draft?.title || first.title || "Item spotlight").trim(),
    description: summaryLines || String(draft?.title || "Collectible spotlight"),
    price: priceText,
    keyFeatures,
  };
}

function isDraftApprovedForVariants(draft) {
  return Boolean(draft && APPROVED_DRAFT_STATUSES.has(String(draft.status || "")));
}

function connectionMeta(site, connectionStates, signinHubUrl) {
  const state = connectionStates?.[site];
  const connected = Boolean(state && state.connected === true);
  return {
    connected,
    connectionStatus: connected ? "connected" : "not_connected",
    connectionLabel: connected ? "Connected" : "not connected",
    signinHubUrl: connected ? null : signinHubUrl,
  };
}

/**
 * Build draft-only YouTube Short, TikTok, and Instagram Reel variants from one video draft.
 */
function buildSiteVariants(draft, { connectionStates = {}, signinHubUrl = SIGNIN_HUB_URL, now = new Date() } = {}) {
  if (!draft || !draft.id) throw new Error("A video draft is required.");
  const createdAt = (now instanceof Date ? now : new Date(now)).toISOString();
  const productInfo = productInputFromDraft(draft);
  const hashtags = extractHashtags(draft, 8);
  const trackedUrl = draft.trackedLink?.shortUrl || draft.trackedLink?.trackedUrl || null;

  // 1. YouTube Short (title, description with tracked link, tags)
  const ytBase = buildCaption(productInfo, "youtube");
  const ytTitle = String(draft.title || productInfo.title)
    .trim()
    .slice(0, PLATFORM_CONFIG.youtube.titleMaxLength || 100);
  const ytDescriptionParts = [
    ytBase,
    trackedUrl ? `Shop here: ${trackedUrl}` : "",
    draft.pinnedComment ? `Pinned comment: ${draft.pinnedComment}` : "",
    "Prices are suggestions only, not appraisals.",
  ].filter(Boolean);
  const ytDescription = ytDescriptionParts
    .join("\n\n")
    .slice(0, PLATFORM_CONFIG.youtube.descriptionMaxLength || 5000);
  const ytTags = [...new Set([...hashtags.map((h) => h.replace(/^#/, "")), "Shorts"])].slice(0, 30);

  const youtubeVariant = {
    id: `${draft.id}:youtube`,
    draftId: draft.id,
    site: "youtube",
    siteLabel: "YouTube Short",
    status: "draft",
    approved: false,
    approvedAt: null,
    autoPost: false,
    title: ytTitle,
    description: ytDescription,
    trackedLink: trackedUrl,
    tags: ytTags,
    hashtags,
    poster: "lib/socialMediaPosters.js",
    createdAt,
    ...connectionMeta("youtube", connectionStates, signinHubUrl),
  };

  // 2. TikTok (caption, hashtags, NO "link in bio to buy" wording, promotional content label)
  const rawTikTok = buildCaption(productInfo, "tiktok");
  const cleanTikTok = validateCaption(sanitizeTikTokCaption(rawTikTok), "tiktok");
  const promoSettings = {
    privacyLevel: "PUBLIC_TO_EVERYONE",
    allowComment: true,
    allowDuet: true,
    allowStitch: true,
    discloseContent: true,
    yourBrand: true,
    brandedContent: false,
  };
  const tiktokInfoResult = tiktokPostInfo(promoSettings, cleanTikTok);

  const tiktokVariant = {
    id: `${draft.id}:tiktok`,
    draftId: draft.id,
    site: "tiktok",
    siteLabel: "TikTok",
    status: "draft",
    approved: false,
    approvedAt: null,
    autoPost: false,
    caption: cleanTikTok,
    hashtags,
    promotionalContent: {
      discloseContent: true,
      yourBrand: true,
      brandedContent: false,
      label: "Promotional content (Your brand)",
      postInfo: tiktokInfoResult.postInfo,
    },
    poster: "lib/socialMediaPosters.js",
    createdAt,
    ...connectionMeta("tiktok", connectionStates, signinHubUrl),
  };

  // 3. Instagram Reel (caption, hashtags)
  const rawInstagram = buildCaption(productInfo, "instagram");
  const missingTags = hashtags.filter((h) => !rawInstagram.toLowerCase().includes(h.toLowerCase()));
  const igCombined = missingTags.length ? `${rawInstagram}\n\n${missingTags.join(" ")}` : rawInstagram;
  const igCaption = validateCaption(igCombined, "instagram");

  const instagramVariant = {
    id: `${draft.id}:instagram`,
    draftId: draft.id,
    site: "instagram",
    siteLabel: "Instagram Reel",
    status: "draft",
    approved: false,
    approvedAt: null,
    autoPost: false,
    caption: igCaption,
    hashtags,
    poster: "lib/socialMediaPosters.js",
    createdAt,
    ...connectionMeta("instagram", connectionStates, signinHubUrl),
  };

  return [youtubeVariant, tiktokVariant, instagramVariant];
}

/**
 * Mark one per-site variant as approved (still does NOT post automatically).
 */
function approveSiteVariant(variants = [], site, now = new Date()) {
  const targetSite = String(site || "").trim().toLowerCase();
  if (!SUPPORTED_SITES.includes(targetSite)) {
    throw new Error(`Unsupported site: ${site}`);
  }
  const ts = (now instanceof Date ? now : new Date(now)).toISOString();
  let matched = null;
  const next = variants.map((v) => {
    if (v.site !== targetSite) return v;
    matched = { ...v, status: "approved", approved: true, approvedAt: ts };
    return matched;
  });
  return { variants: next, approvedVariant: matched };
}

/**
 * Resolve real connection states for YouTube, TikTok, and Instagram using
 * checkSocialAccount (lib/socialAccountHealth.js) + Sign-in Hub (lib/signinSites.js)
 * + Shelfline channel connected flag for YouTube.
 */
async function resolveSiteConnections({
  userId = null,
  isOwner = false,
  draft = null,
  env = process.env,
  checkSocialAccountFn = checkSocialAccount,
  listSitesFn = listSites,
} = {}) {
  const signinSites = await listSitesFn().catch(() => []);
  const signinById = new Map((signinSites || []).map((s) => [s.id, s]));

  const out = {};
  for (const site of SUPPORTED_SITES) {
    let apiConnected = false;
    try {
      const check = await checkSocialAccountFn(site, {
        env,
        userId,
        allowSharedSettings: Boolean(isOwner),
        live: false,
      });
      apiConnected = Boolean(check?.keySaved);
    } catch {
      apiConnected = false;
    }

    const hubConnected = signinById.get(site)?.status === "signed_in";
    const shelflineYoutubeConnected =
      site === "youtube" &&
      Boolean(draft?.channel?.connected === true || draft?.channel?.status === "connected");

    out[site] = {
      connected: Boolean(apiConnected || hubConnected || shelflineYoutubeConnected),
      apiConnected,
      hubConnected,
    };
  }
  return out;
}

/**
 * Refresh connection labels on already-saved variants without changing draft approval state.
 */
function hydrateVariantConnections(variants = [], connectionStates = {}, signinHubUrl = SIGNIN_HUB_URL) {
  return variants.map((v) => ({
    ...v,
    ...connectionMeta(v.site, connectionStates, signinHubUrl),
  }));
}

/**
 * Safe dry-run preview using existing lib/socialMediaPosters.js (never posts live).
 */
async function previewSiteVariantPost(variant, draft, options = {}) {
  if (!variant) throw new Error("Variant is required.");
  if (variant.site === "tiktok" || variant.site === "instagram") {
    return postVideoByUrl(
      variant.site,
      {
        videoUrl: options.videoUrl || draft?.publishedVideoUrl || "",
        caption: variant.caption,
        ...(variant.site === "tiktok" ? { tiktok: { ...variant.promotionalContent, privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true, allowDuet: true, allowStitch: true } } : {}),
      },
      {
        live: false,
        env: options.env || process.env,
        tiktokAccessToken: options.tiktokAccessToken,
      }
    );
  }
  return {
    platform: "youtube",
    success: false,
    dryRun: true,
    title: variant.title,
    description: variant.description,
    tags: variant.tags,
    note: "Preview only. YouTube Shorts publish through Shelfline only after approval.",
  };
}

module.exports = {
  SIGNIN_HUB_URL,
  APPROVED_DRAFT_STATUSES,
  SUPPORTED_SITES,
  sanitizeTikTokCaption,
  extractHashtags,
  isDraftApprovedForVariants,
  buildSiteVariants,
  approveSiteVariant,
  resolveSiteConnections,
  hydrateVariantConnections,
  previewSiteVariantPost,
};
