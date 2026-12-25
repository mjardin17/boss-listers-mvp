"use strict";
// lib/creatorRouting/index.js
// JOB-CREATOR-GAPS step 1: destination routing rules Joshua can edit.
// Category (diecast, cards, store/social) -> destination channel + sites.
// The draft picker uses the rule as its default; he can override per draft.
// Reuses the channel registry (lib/channelVideos.js) for channels — this file
// never invents channels. Stored in DATA_DIR/creatorRouting.json (gitignored).

const fs = require("fs-extra");
const path = require("path");
const shelfline = require("../shelflineClient");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "creatorRouting.json");

const CATEGORIES = ["diecast", "cards", "store/social"];

// Destination sites a rule may name. "outpost-card-vault" is Joshua's future
// card store — it does not exist yet, so it is always reported "when it exists".
const SITES = [
  { id: "youtube", label: "YouTube" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
  { id: "tiktok", label: "TikTok" },
  { id: "pinterest", label: "Pinterest" },
  { id: "outpost-card-vault", label: "Outpost Card Vault (when it exists)" },
];
const SITE_IDS = SITES.map((s) => s.id);

// Defaults follow the existing rule: cards -> Cards channel, diecast -> Diecast
// channel (lib/channelVideos.js DEFAULT_CATEGORY_MAPPING). Everything else is
// the store/social lane: Instagram/Facebook/Pinterest first, TikTok included.
const DEFAULT_RULES = {
  diecast: { channelId: null, channelGroup: "Diecast", sites: ["youtube", "instagram", "facebook", "tiktok"] },
  cards: { channelId: null, channelGroup: "Cards", sites: ["youtube", "instagram", "facebook", "tiktok", "outpost-card-vault"] },
  "store/social": { channelId: null, channelGroup: null, sites: ["instagram", "facebook", "pinterest"] },
};

function emptyState() {
  return { rules: {}, updatedAt: new Date().toISOString() };
}

async function readState() {
  try {
    const state = await fs.readJson(DB_PATH);
    return state && typeof state === "object" && state.rules ? state : emptyState();
  } catch {
    return emptyState();
  }
}

async function writeState(state) {
  await fs.ensureDir(DATA_DIR);
  state.updatedAt = new Date().toISOString();
  await fs.writeJson(DB_PATH, state, { spaces: 2 });
  return state;
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

/** All rules with defaults filled in; stored rules win over defaults. */
async function listRules(env = process.env) {
  const state = await readState();
  const out = {};
  for (const category of CATEGORIES) {
    const stored = state.rules[category] || {};
    const base = DEFAULT_RULES[category];
    out[category] = {
      category,
      channelId: stored.channelId !== undefined ? stored.channelId : base.channelId,
      channelGroup: stored.channelGroup !== undefined ? stored.channelGroup : base.channelGroup,
      sites: Array.isArray(stored.sites) && stored.sites.length ? [...stored.sites] : [...base.sites],
      editedByJoshua: Boolean(state.rules[category]),
      updatedAt: state.rules[category]?.updatedAt || null,
    };
  }
  return out;
}

function validateRuleInput({ category, channelId, channelGroup, sites } = {}) {
  if (!CATEGORIES.includes(category)) {
    return { ok: false, error: `category must be one of: ${CATEGORIES.join(", ")}` };
  }
  if (!Array.isArray(sites) || sites.length === 0) {
    return { ok: false, error: "sites must be a non-empty list of destination sites" };
  }
  const unknown = sites.filter((s) => !SITE_IDS.includes(s));
  if (unknown.length) {
    return { ok: false, error: `unknown sites: ${unknown.join(", ")}` };
  }
  if ([...new Set(sites)].length !== sites.length) {
    return { ok: false, error: "sites must not repeat" };
  }
  if (channelId != null && String(channelId).length > 80) {
    return { ok: false, error: "channelId too long" };
  }
  if (channelGroup != null && String(channelGroup).length > 60) {
    return { ok: false, error: "channelGroup too long" };
  }
  return { ok: true };
}

/** Save one rule (Joshua's edit). Returns the merged rule list. */
async function saveRule(rule = {}, env = process.env) {
  const check = validateRuleInput(rule);
  if (!check.ok) {
    const err = new Error(check.error);
    err.statusCode = 400;
    throw err;
  }
  const state = await readState();
  state.rules[rule.category] = {
    channelId: rule.channelId ?? null,
    channelGroup: rule.channelGroup ?? null,
    sites: [...new Set(rule.sites)],
    updatedAt: new Date().toISOString(),
  };
  await writeState(state);
  return listRules(env);
}

/** Undo Joshua's edit for one category — back to the default. */
async function resetRule(category, env = process.env) {
  if (!CATEGORIES.includes(category)) {
    const err = new Error(`category must be one of: ${CATEGORIES.join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  const state = await readState();
  delete state.rules[category];
  await writeState(state);
  return listRules(env);
}

// ---------------------------------------------------------------------------
// Capability report: which destinations can really publish today, and which
// are package-only. Real checks against the repo's actual publish paths —
// never optimism.
// ---------------------------------------------------------------------------

function siteLabel(siteId) {
  return (SITES.find((s) => s.id === siteId) || {}).label || siteId;
}

/**
 * Capability for one destination site, from live settings.
 * mode: "publish-ready" (a real wired path exists and its settings are set),
 *       "package-only" (the path exists but needs settings/review first),
 *       "not-available" (does not exist yet).
 */
function capabilityForSite(siteId, env = process.env, channelStatuses = [], pinterestLogin = undefined) {
  switch (siteId) {
    case "youtube": {
      const configured = Boolean(
        String(env.SHELFLINE_URL || "").trim() && String(env.SHELFLINE_KEY || "").trim()
      );
      const connectedChannel = channelStatuses.some((c) => c.connected === true || c.status === "connected");
      if (configured && connectedChannel) {
        return { site: "youtube", label: siteLabel("youtube"), mode: "publish-ready", how: "Hand-off to Shelfline, which holds the YouTube connection and publishes the approved draft.", needs: null };
      }
      return { site: "youtube", label: siteLabel("youtube"), mode: "package-only", how: "Hand-off to Shelfline is wired, but Shelfline is not set up yet.", needs: configured ? "Connect the YouTube channel in Shelfline." : "Set SHELFLINE_URL and SHELFLINE_KEY, then connect the channel in Shelfline." };
    }
    case "instagram": {
      const hasToken = Boolean(String(env.IG_ACCESS_TOKEN || env.INSTAGRAM_ACCESS_TOKEN || "").trim());
      if (hasToken) {
        return { site: "instagram", label: siteLabel("instagram"), mode: "publish-ready", how: "Existing Instagram poster flow (reels and photo posts, preview unless Joshua confirms live).", needs: null };
      }
      return { site: "instagram", label: siteLabel("instagram"), mode: "package-only", how: "Instagram poster flow is wired.", needs: "Connect Instagram (business account) and save IG_ACCESS_TOKEN. Messaging/DM features additionally need Meta app review." };
    }
    case "facebook": {
      const hasToken = Boolean(String(env.FB_ACCESS_TOKEN || env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim());
      if (hasToken) {
        return { site: "facebook", label: siteLabel("facebook"), mode: "publish-ready", how: "Existing Facebook Page poster flow (video and photo posts, preview unless Joshua confirms live).", needs: null };
      }
      return { site: "facebook", label: siteLabel("facebook"), mode: "package-only", how: "Facebook Page poster flow is wired.", needs: "Save FB_ACCESS_TOKEN for Joshua's Page. Messaging/DM features additionally need Meta app review." };
    }
    case "tiktok": {
      const hasToken = Boolean(String(env.TIKTOK_ACCESS_TOKEN || "").trim());
      if (hasToken) {
        return { site: "tiktok", label: siteLabel("tiktok"), mode: "publish-ready", how: "Existing TikTok flow: direct post (with disclosure settings) or draft to the TikTok inbox, Joshua confirms live.", needs: null };
      }
      return { site: "tiktok", label: siteLabel("tiktok"), mode: "package-only", how: "TikTok flow is wired (direct post + inbox draft).", needs: "Connect TikTok (Content Posting API) and save TIKTOK_ACCESS_TOKEN; until then use the guided manual upload on the TikTok demo page." };
    }
    case "pinterest": {
      const login = pinterestLogin === undefined
        ? { accessToken: env.PINTEREST_ACCESS_TOKEN || env.PINTEREST_TOKEN, boardId: env.PINTEREST_BOARD_ID }
        : pinterestLogin;
      if (login?.accessToken && login?.boardId) {
        return { site: "pinterest", label: siteLabel("pinterest"), mode: "publish-ready", how: "Existing Pinterest pin poster flow (draft pins, Joshua approves).", needs: null };
      }
      return { site: "pinterest", label: siteLabel("pinterest"), mode: "package-only", how: "Pinterest pin poster flow is wired.", needs: login?.reasonCode ? login.detail : login?.accessToken ? "Pick a default board in Connected accounts." : "Sign in to Pinterest in Connected accounts, then pick a default board." };
    }
    case "outpost-card-vault":
      return { site: "outpost-card-vault", label: siteLabel("outpost-card-vault"), mode: "not-available", how: "Outpost Card Vault does not exist yet. The rule can name it now; nothing is sent there.", needs: "Create the Outpost Card Vault site first." };
    default:
      return { site: siteId, label: siteId, mode: "package-only", how: "No publish path is wired for this destination yet.", needs: "Not built." };
  }
}

/**
 * Full capability report for the settings screen: for each category, the rule
 * plus per-site real capability. `channels` come from lib/channelVideos.js.
 */
async function capabilityReport({ env = process.env, channels = [], tenantId = null, resolvePinterest = require("../pinterestTenant").resolvePinterestCredentials } = {}) {
  const rules = await listRules(env);
  let pinterestLogin = null;
  try { pinterestLogin = await resolvePinterest(tenantId, { env }); }
  catch (error) { pinterestLogin = { reasonCode: error?.reasonCode, detail: require("../pinterestTenant").pinterestFailure(error).detail }; }
  const channelStatuses = (Array.isArray(channels) ? channels : []).map((c) => ({
    id: c.id,
    name: c.name,
    group: c.group,
    status: c.status,
    connected: c.connected === true || c.status === "connected",
  }));
  const byCategory = {};
  for (const category of CATEGORIES) {
    const rule = rules[category];
    byCategory[category] = {
      ...rule,
      siteLabel: rule.sites.map(siteLabel),
      sites: rule.sites.map((s) => capabilityForSite(s, env, channelStatuses, pinterestLogin)),
      channel: rule.channelId
        ? channelStatuses.find((c) => c.id === rule.channelId) || { id: rule.channelId, name: null, status: "unknown" }
        : rule.channelGroup
          ? channelStatuses.find((c) => c.group === rule.channelGroup) || null
          : null,
    };
  }
  return { categories: CATEGORIES, sites: SITES, byCategory, generatedAt: new Date().toISOString() };
}

/** The default destination for one draft category, with capabilities attached. */
async function suggestForCategory(category, { env = process.env, channels = [], tenantId = null, resolvePinterest } = {}) {
  const cat = CATEGORIES.includes(category) ? category : "store/social";
  const report = await capabilityReport({ env, channels, tenantId, ...(resolvePinterest ? { resolvePinterest } : {}) });
  return report.byCategory[cat];
}

module.exports = {
  CATEGORIES,
  SITES,
  SITE_IDS,
  DEFAULT_RULES,
  listRules,
  saveRule,
  resetRule,
  capabilityForSite,
  capabilityReport,
  suggestForCategory,
  siteLabel,
  DB_PATH,
};
