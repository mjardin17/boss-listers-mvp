"use strict";
// lib/buddy/accounts.js
// Shared pure formatting, secret-stripping, and orchestration helpers for the
// Buddy Accounts & Keys tools. Every real operation delegates to the exact same
// modules the API routes call:
//   - lib/connectionKeeper.js (getConnectionHealth, keyHealth, isConnectionCheckStale, UNUSED_MARKETPLACES)
//   - lib/connectionKeeperAlerts.js (readConnectionKeeperAlerts, UNUSED_CONNECTIONS, phoneReconnectPath)
//   - lib/connectionProof.js (loadConnectionProof)
//   - lib/buddy/autoReconnect.js (refresh, morningLine, MARKETPLACES, SOCIAL_PLATFORMS)
//   - lib/signinSites.js (listSites, getSite, checkSite, setSiteStatus, ensureInitialized)
//   - lib/pinterestTenant.js (refreshPinterestCredentialsIfNeeded, storePinterestCredentials, deletePinterestCredentials, pinterestEnvironment)
//   - lib/channels/registry.js (API_CONNECTORS)
//   - lib/socialAccountHealth.js (checkSocialAccount)
//   - lib/supabaseCredentials.js (deleteSocialMediaCredentials)
//
// Hard rule: never read, print, log, accept, or store passwords, tokens,
// codes, or CAPTCHAs in chat or tool results. Browser sign-ins only hand
// Joshua the sign-in link.

const { UNUSED_MARKETPLACES, isConnectionCheckStale } = require("../connectionKeeper");
const { UNUSED_CONNECTIONS, phoneReconnectPath } = require("../connectionKeeperAlerts");
const { actionKindForRow, storageTextForRow } = require("../connectionKeySites");

const HUMAN_STEP_NOTE =
  "Passwords, verification codes, and CAPTCHAs stay a human step — Buddy never reads, types, or stores them. Open the sign-in link in your browser to finish.";

const SECRET_ARG_KEY_RE =
  /(?:^|_|-)(?:password|passwd|passcode|pin|token|access_?token|refresh_?token|personal_?access_?token|secret|api_?key|client_?secret|cookie|cookies|captcha|otp|2fa|mfa|auth_?code|verification_?code|private_?key|credential|credentials)(?:$|_|-)|(?:password|passwd|passcode|token|secret|apikey|cookie|captcha|authcode|verificationcode|mfacode|twofactorcode|privatekey)$/i;

const SECRET_VALUE_RE =
  /\b(?:Bearer\s+[A-Za-z0-9._~+/-]{12,}|sk_(?:live|test)_[A-Za-z0-9]{10,}|pk_(?:live|test)_[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}|v\^1\.1#[A-Za-z0-9+/=_-]{12,}|pina_[A-Za-z0-9_-]{12,})\b/;

const OUTPUT_SECRET_KEY_RE =
  /(?:access_?token|refresh_?token|personal_?access_?token|client_?secret|api_?key|private_?key|password|passwd|passcode|cookie|authorization|encrypted_credentials|secret_key|webhook_secret)/i;

const ORDERED_CONNECTIONS = Object.freeze([
  { id: "ebay", label: "eBay", kind: "marketplace", connector: "ebay", canConnect: true, autoRefresh: true },
  { id: "etsy", label: "Etsy", kind: "marketplace", connector: "etsy", canConnect: false, autoRefresh: false, unused: true },
  { id: "amazon", label: "Amazon Seller Central", kind: "marketplace", connector: "amazon", canConnect: false, autoRefresh: false, unused: true },
  { id: "tiktok-shop", label: "TikTok Shop", kind: "marketplace", connector: "tiktok-shop", canConnect: false, autoRefresh: false, unused: true },
  { id: "shopify", label: "Shopify", kind: "marketplace", connector: "shopify", canConnect: true, autoRefresh: true },
  { id: "whatnot", label: "Whatnot", kind: "marketplace", connector: "whatnot", canConnect: true, autoRefresh: false, manualTokenInUi: true },
  { id: "facebook", label: "Facebook Marketplace", kind: "marketplace", connector: "facebook", canConnect: false, autoRefresh: false, manualEnv: true, keySite: true },
  { id: "bonanza", label: "Bonanza", kind: "marketplace", connector: "bonanza", canConnect: false, autoRefresh: false, manualEnv: true, keySite: true },
  { id: "pinterest", label: "Pinterest", kind: "pinterest", socialKey: "pinterest", canConnect: true, autoRefresh: true },
  { id: "social-tiktok", label: "TikTok", kind: "social", socialKey: "tiktok", canConnect: true, autoRefresh: true },
  { id: "social-twitter", label: "X", kind: "social", socialKey: "twitter", canConnect: true, autoRefresh: true },
  { id: "social-youtube", label: "YouTube", kind: "social", socialKey: "youtube", canConnect: true, autoRefresh: true },
  { id: "social-threads", label: "Threads", kind: "social", socialKey: "threads", canConnect: true, autoRefresh: true },
  { id: "social-linkedin", label: "LinkedIn", kind: "social", socialKey: "linkedin", canConnect: true, autoRefresh: true },
  { id: "social-instagram", label: "Instagram", kind: "social", socialKey: "instagram", canConnect: true, autoRefresh: true },
  { id: "social-facebook", label: "Facebook", kind: "social", socialKey: "facebook", canConnect: true, autoRefresh: true },
]);

const PLATFORM_ALIASES = Object.freeze({
  ebay: "ebay",
  etsy: "etsy",
  amazon: "amazon",
  "amazon seller central": "amazon",
  "tiktok-shop": "tiktok-shop",
  "tiktok shop": "tiktok-shop",
  shopify: "shopify",
  whatnot: "whatnot",
  "whatnot-account": "whatnot",
  "facebook marketplace": "facebook",
  "fb marketplace": "facebook",
  facebook: "facebook",
  fb: "facebook",
  bonanza: "bonanza",
  pinterest: "pinterest",
  "social-pinterest": "pinterest",
  tiktok: "social-tiktok",
  "social-tiktok": "social-tiktok",
  x: "social-twitter",
  twitter: "social-twitter",
  "social-twitter": "social-twitter",
  youtube: "social-youtube",
  yt: "social-youtube",
  "social-youtube": "social-youtube",
  threads: "social-threads",
  "social-threads": "social-threads",
  linkedin: "social-linkedin",
  "social-linkedin": "social-linkedin",
  instagram: "social-instagram",
  ig: "social-instagram",
  "social-instagram": "social-instagram",
  "social-facebook": "social-facebook",
  "facebook social": "social-facebook",
  "facebook page": "facebook",
});

const DISCONNECTABLE_MARKETPLACES = new Set(["ebay", "etsy", "amazon", "shopify", "tiktok-shop", "whatnot"]);
const DISCONNECTABLE_SOCIALS = new Set(["tiktok", "twitter", "youtube", "threads", "linkedin", "instagram", "facebook"]);

/**
 * Detects any password, token, secret, 2FA code, or CAPTCHA passed in tool args.
 * Returns a safe refusal string if found, or null when clean.
 */
function detectSecretInput(args) {
  if (!args || typeof args !== "object") return null;
  const walk = (node, depth = 0) => {
    if (depth > 4 || node == null) return null;
    if (typeof node === "string") {
      if (SECRET_VALUE_RE.test(node)) return HUMAN_STEP_NOTE;
      return null;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = walk(item, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (value !== undefined && value !== null && String(value).trim() !== "" && SECRET_ARG_KEY_RE.test(key)) {
          return HUMAN_STEP_NOTE;
        }
        const hit = walk(value, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(args, 0);
}

/**
 * Strips any secret-named properties or token-shaped strings before returning
 * data to Buddy chat or tests.
 */
function stripSecrets(value, depth = 0) {
  if (depth > 8 || value == null) return value;
  if (typeof value === "string") {
    return value.replace(SECRET_VALUE_RE, "[hidden]");
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripSecrets(item, depth + 1));
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (OUTPUT_SECRET_KEY_RE.test(key)) continue;
    out[key] = stripSecrets(item, depth + 1);
  }
  return out;
}

/** Resolves a friendly platform name to a canonical Connections entry, or null. */
function resolveAccountPlatform(raw) {
  const key = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  if (!key) return null;
  const id = PLATFORM_ALIASES[key] || null;
  if (!id) return null;
  const def = ORDERED_CONNECTIONS.find((entry) => entry.id === id) || null;
  if (!def) return null;
  return {
    ...def,
    reconnectUrl: def.canConnect ? reconnectLinkFor(def.id) : "/connected-accounts",
  };
}

/** Safe in-app reconnect link matching pages/connected-accounts.js. */
function reconnectLinkFor(id) {
  const clean = String(id || "").trim().toLowerCase();
  if (clean === "pinterest" || clean === "social-pinterest") return "/connected-accounts?connect=pinterest";
  if (clean === "ebay" || clean === "shopify") return `/connected-accounts?connect=${clean}`;
  if (/^social-[a-z0-9-]+$/.test(clean)) return `/connected-accounts?connect=${clean}`;
  return "/connected-accounts";
}

function mapHealthStatusToDisplay(rawStatus, expiry) {
  const status = String(rawStatus || "").toLowerCase();
  if (status === "not_used") return "not_used";
  if (status === "not_available") return "not_available";
  if (status === "expiring_soon") return "expiring_soon";
  if (status === "ok" || status === "connected" || status === "working") {
    return expiry?.expiringSoon ? "expiring_soon" : "working";
  }
  if (status === "missing_key" || status === "not_connected" || status === "needs_login") return "needs_one_tap";
  if (["broken", "expired", "missing_scope", "needs_reconnect", "error", "stale"].includes(status)) {
    return "needs_one_tap";
  }
  return "needs_one_tap";
}

/**
 * Builds the unified Connections checklist rows matching pages/connected-accounts.js
 * from getConnectionHealth() + loadConnectionProof() + optional Pinterest/social metadata.
 */
function buildConnectionsRows({
  health = {},
  proof = {},
  socialPlatforms = [],
  pinterestInfo = null,
  keyVault = {},
  now = Date.now(),
} = {}) {
  const checksById = new Map();
  for (const check of Array.isArray(health?.checks) ? health.checks : []) {
    if (check && check.id) checksById.set(check.id, check);
  }
  const socialById = new Map();
  for (const item of Array.isArray(socialPlatforms) ? socialPlatforms : []) {
    if (item && item.id) socialById.set(`social-${item.id}`, item);
  }
  const lastPosts = proof?.lastPosts && typeof proof.lastPosts === "object" ? proof.lastPosts : {};
  const tokenExpiry = proof?.tokenExpiry && typeof proof.tokenExpiry === "object" ? proof.tokenExpiry : {};

  const rows = ORDERED_CONNECTIONS.map((def) => {
    const expiry = tokenExpiry[def.id] || (def.id === "pinterest" ? tokenExpiry["social-pinterest"] : null) || null;
    const lastPost = lastPosts[def.id] || (def.id === "pinterest" ? lastPosts["social-pinterest"] : null) || null;

    if (def.unused || UNUSED_MARKETPLACES.has(def.id)) {
      return {
        id: def.id,
        label: def.label,
        kind: def.kind,
        status: "not_used",
        rawStatus: "not_used",
        detail: `${def.label} is not used for this workspace.`,
        reconnectUrl: null,
        canConnect: false,
        actionKind: "none",
        storageText: storageTextForRow(def.id),
        lastPost: null,
        expiresAt: null,
        daysLeft: null,
        checkedAt: null,
      };
    }

    if (def.id === "bonanza") {
      const keyCheck = checksById.get("bonanza");
      const vault = keyVault?.bonanza || null;
      const ok = keyCheck?.status === "ok";
      return {
        id: def.id,
        label: def.label,
        kind: def.kind,
        status: vault?.configured ? (vault.status === "working" ? "working" : "needs_one_tap") : ok ? "working" : "needs_one_tap",
        rawStatus: vault?.configured ? vault.status : keyCheck?.status || "missing_key",
        detail: vault?.configured
          ? vault.detail || "Bonanza key is saved in the secure vault."
          : ok
            ? "Bonanza keys are saved in the server settings. Paste them with Add key on Connections to move them into the secure vault."
            : "No Bonanza key saved yet — tap Add key on Connections and paste the keys once. Nothing goes in .env files.",
        reconnectUrl: "/connected-accounts",
        canConnect: false,
        actionKind: "add_key",
        storageText: storageTextForRow(def.id),
        ...(vault?.configured ? { last4: vault.last4 || null, testedAt: vault.testedAt || null, keySource: "secure vault" } : {}),
        lastPost: lastPost || null,
        expiresAt: null,
        daysLeft: null,
        checkedAt: keyCheck?.scheduledCheckedAt || null,
      };
    }

    if (def.id === "pinterest") {
      const check = checksById.get("social-pinterest") || checksById.get("pinterest");
      const rawStatus = pinterestInfo?.status || check?.status || "not_connected";
      const displayStatus = mapHealthStatusToDisplay(rawStatus, expiry);
      return {
        id: def.id,
        label: def.label,
        kind: def.kind,
        status: displayStatus,
        rawStatus,
        detail: pinterestInfo?.detail || check?.detail || "Pinterest connection status.",
        accountIdentifier: pinterestInfo?.accountIdentifier || null,
        selectedBoardId: pinterestInfo?.selectedBoardId || null,
        selectedBoardName: pinterestInfo?.selectedBoardName || null,
        ...(pinterestInfo?.fixUrl ? { fixUrl: pinterestInfo.fixUrl } : {}),
        ...(pinterestInfo?.reasonCode ? { reasonCode: pinterestInfo.reasonCode } : {}),
        reconnectUrl: reconnectLinkFor("pinterest"),
        canConnect: !["trial", "app_not_configured"].includes(pinterestInfo?.reasonCode),
        actionKind: "reconnect",
        storageText: storageTextForRow(def.id),
        lastPost: lastPost || null,
        expiresAt: pinterestInfo?.expiresAt || expiry?.expiresAt || null,
        daysLeft: pinterestInfo?.daysLeft ?? expiry?.daysLeft ?? null,
        checkedAt: check?.scheduledCheckedAt || null,
      };
    }

    if (def.id === "whatnot") {
      const check = checksById.get("whatnot-account") || checksById.get("whatnot");
      const rawStatus = check?.status || "not_connected";
      const displayStatus = mapHealthStatusToDisplay(rawStatus, expiry);
      return {
        id: def.id,
        label: def.label,
        kind: def.kind,
        status: displayStatus,
        rawStatus,
        detail: check?.detail || "Whatnot personal access token is entered on the Connections page (never in chat).",
        reconnectUrl: "/connected-accounts",
        canConnect: true,
        actionKind: "add_key",
        storageText: storageTextForRow(def.id),
        lastPost: lastPost || null,
        expiresAt: null,
        daysLeft: null,
        checkedAt: check?.scheduledCheckedAt || null,
      };
    }

    if (def.id === "facebook") {
      const check = checksById.get("facebook");
      const vault = keyVault?.facebook || null;
      const rawStatus = vault?.configured ? vault.status : check?.status || "missing_key";
      const displayStatus = mapHealthStatusToDisplay(rawStatus, expiry);
      return {
        id: def.id,
        label: def.label,
        kind: def.kind,
        status: displayStatus,
        rawStatus,
        detail: vault?.configured
          ? vault.detail || "Facebook Page key is saved in the secure vault."
          : check?.detail || "Facebook Marketplace uses a Page token pasted once with Add key on Connections (no browser OAuth button).",
        reconnectUrl: "/connected-accounts",
        canConnect: false,
        actionKind: "add_key",
        storageText: storageTextForRow(def.id),
        ...(vault?.configured ? { last4: vault.last4 || null, testedAt: vault.testedAt || null, keySource: "secure vault" } : {}),
        lastPost: lastPost || null,
        expiresAt: expiry?.expiresAt || null,
        daysLeft: expiry?.daysLeft ?? null,
        checkedAt: check?.scheduledCheckedAt || null,
      };
    }

    if (def.kind === "social") {
      const check = checksById.get(def.id);
      const social = socialById.get(def.id);
      const rawStatus = social?.status || check?.status || "not_connected";
      const displayStatus = mapHealthStatusToDisplay(rawStatus, expiry);
      return {
        id: def.id,
        label: def.label,
        kind: def.kind,
        status: displayStatus,
        rawStatus,
        detail: social?.detail || check?.detail || (displayStatus === "working" ? "Connected." : "Not connected yet."),
        accountIdentifier: social?.identifier || null,
        reconnectUrl: reconnectLinkFor(def.id),
        canConnect: true,
        actionKind: actionKindForRow(def.id),
        storageText: storageTextForRow(def.id),
        lastPost: lastPost || null,
        expiresAt: social?.expiresAt || expiry?.expiresAt || null,
        daysLeft: social?.daysLeft ?? expiry?.daysLeft ?? null,
        checkedAt: check?.scheduledCheckedAt || null,
      };
    }

    // Standard tenant OAuth marketplaces (eBay, Shopify)
    const check = checksById.get(def.id);
    const rawStatus = check?.status || "not_connected";
    const displayStatus = mapHealthStatusToDisplay(rawStatus, expiry);
    const stale = Boolean(check?.scheduledCheckedAt && isConnectionCheckStale(check.scheduledCheckedAt, now));
    return {
      id: def.id,
      label: def.label,
      kind: def.kind,
      status: displayStatus,
      rawStatus,
      detail: check?.detail || "Not connected yet.",
      reconnectUrl: reconnectLinkFor(def.id),
      canConnect: true,
      actionKind: actionKindForRow(def.id),
      storageText: storageTextForRow(def.id),
      stale,
      lastPost: lastPost || null,
      expiresAt: expiry?.expiresAt || null,
      daysLeft: expiry?.daysLeft ?? null,
      checkedAt: check?.scheduledCheckedAt || null,
    };
  });

  const counts = rows.reduce(
    (acc, row) => {
      if (row.status === "working") acc.working += 1;
      else if (row.status === "expiring_soon") acc.expiringSoon += 1;
      else if (row.status === "not_used") acc.notUsed += 1;
      else if (row.status === "not_available") acc.notAvailable += 1;
      else acc.needsOneTap += 1;
      return acc;
    },
    { working: 0, expiringSoon: 0, needsOneTap: 0, notUsed: 0, notAvailable: 0 },
  );

  return { rows: stripSecrets(rows), counts };
}

/**
 * Combines stored Key-Keeper snapshot alerts, live connection health alerts,
 * key-presence checks (key NAMES only), and 3-day token expiry warnings.
 * Unused platforms (Amazon, Etsy, TikTok Shop) are excluded.
 */
function buildKeyKeeperSummary({
  keeperAlerts = [],
  health = {},
  proof = {},
  now = Date.now(),
} = {}) {
  const byId = new Map();

  for (const alert of Array.isArray(keeperAlerts) ? keeperAlerts : []) {
    const id = String(alert?.checkId || alert?.id || "").trim();
    if (!id || UNUSED_CONNECTIONS.has(id)) continue;
    byId.set(id, {
      id,
      label: alert.label || id,
      status: alert.status || "broken",
      text: alert.text || `${alert.label || id} needs attention.`,
      reconnectUrl: alert.reconnectUrl || phoneReconnectPath(id),
      checkedAt: alert.checkedAt || null,
      stale: alert.checkedAt ? isConnectionCheckStale(alert.checkedAt, now) : false,
      source: "keeper_snapshot",
    });
  }

  for (const check of Array.isArray(health?.checks) ? health.checks : []) {
    if (!check || !check.id || UNUSED_CONNECTIONS.has(check.id) || check.status === "not_used") continue;
    if (check.status === "ok") {
      // Live healthy probe supersedes stale snapshot warning for accounts.
      if (byId.has(check.id)) byId.delete(check.id);
      if (check.scheduledCheckedAt && isConnectionCheckStale(check.scheduledCheckedAt, now)) {
        byId.set(check.id, {
          id: check.id,
          label: check.label || check.id,
          status: "stale",
          text: `${check.label || check.id}: scheduled check is stale — run a refresh or check.`,
          reconnectUrl: check.actionUrl || phoneReconnectPath(check.id),
          checkedAt: check.scheduledCheckedAt,
          stale: true,
          source: "stale_schedule",
        });
      }
      continue;
    }
    byId.set(check.id, {
      id: check.id,
      label: check.label || check.id,
      status: check.status,
      text: `${check.label || check.id}: ${check.detail || "Needs attention."}`,
      reconnectUrl: check.actionUrl || phoneReconnectPath(check.id),
      checkedAt: check.scheduledCheckedAt || null,
      stale: check.scheduledCheckedAt ? isConnectionCheckStale(check.scheduledCheckedAt, now) : false,
      source: check.status === "missing_key" ? "key_check" : "live_check",
    });
  }

  const expiringSoon = [];
  const tokenExpiry = proof?.tokenExpiry && typeof proof.tokenExpiry === "object" ? proof.tokenExpiry : {};
  for (const [id, info] of Object.entries(tokenExpiry)) {
    if (!info || UNUSED_CONNECTIONS.has(id)) continue;
    if (info.expired || info.expiringSoon) {
      const status = info.expired ? "expired" : "expiring_soon";
      const item = {
        id,
        label: ORDERED_CONNECTIONS.find((c) => c.id === id)?.label || id,
        status,
        daysLeft: info.daysLeft ?? 0,
        expiresAt: info.expiresAt || null,
        reconnectUrl: reconnectLinkFor(id),
        text: info.expired
          ? `${ORDERED_CONNECTIONS.find((c) => c.id === id)?.label || id} login expired — open the sign-in link to reconnect.`
          : `${ORDERED_CONNECTIONS.find((c) => c.id === id)?.label || id} login expires in ${info.daysLeft} day${info.daysLeft === 1 ? "" : "s"} — reconnect soon.`,
      };
      expiringSoon.push(item);
      if (!byId.has(id)) {
        byId.set(id, { ...item, checkedAt: null, stale: false, source: "expiry_watch" });
      }
    }
  }

  const allAlerts = [...byId.values()].sort(
    (a, b) =>
      Number(b.id === "ebay") - Number(a.id === "ebay") ||
      Number(b.status !== "missing_key") - Number(a.status !== "missing_key") ||
      a.label.localeCompare(b.label),
  );
  const accountAlerts = allAlerts.filter((a) => a.status !== "missing_key");
  const missingKeyAlerts = allAlerts.filter((a) => a.status === "missing_key");

  return stripSecrets({
    totalAlerts: allAlerts.length,
    accountAlerts,
    missingKeyAlerts,
    expiringSoon,
    alerts: allAlerts,
    cards: Array.isArray(health?.cards) ? health.cards : [],
    lastPosts: proof?.lastPosts || {},
  });
}

module.exports = {
  HUMAN_STEP_NOTE,
  ORDERED_CONNECTIONS,
  DISCONNECTABLE_MARKETPLACES,
  DISCONNECTABLE_SOCIALS,
  detectSecretInput,
  stripSecrets,
  resolveAccountPlatform,
  reconnectLinkFor,
  mapHealthStatusToDisplay,
  buildConnectionsRows,
  buildKeyKeeperSummary,
};
