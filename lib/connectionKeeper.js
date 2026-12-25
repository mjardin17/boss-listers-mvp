"use strict";

// Secret names only: never include credential values in health output or logs.
const { readConnectionKeeperAlerts } = require("./connectionKeeperAlerts");

const SECRET_CHECKS = [
  { id: "ebay-app", label: "eBay app", keys: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "NEXT_PUBLIC_EBAY_RUNAME"] },
  { id: "etsy-app", label: "Etsy app", keys: ["ETSY_KEYSTRING", "ETSY_SHARED_SECRET", "ETSY_REDIRECT_URI"] },
  { id: "amazon-app", label: "Amazon Seller Central app", keys: ["AMAZON_CLIENT_ID", "AMAZON_CLIENT_SECRET"] },
  { id: "facebook", label: "Facebook Marketplace", keys: ["FB_ACCESS_TOKEN", "FB_PAGE_ID"] },
  { id: "facebook-oauth", label: "Facebook OAuth app", keys: ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"] },
  { id: "instagram", label: "Instagram", keys: ["IG_USER_ID"], anyKeys: ["IG_ACCESS_TOKEN", "INSTAGRAM_ACCESS_TOKEN"] },
  { id: "instagram-oauth", label: "Instagram OAuth app", keys: ["INSTAGRAM_CLIENT_ID", "INSTAGRAM_CLIENT_SECRET"] },
  { id: "tiktok", label: "TikTok Shop", keys: ["TIKTOK_SHOP_APP_KEY", "TIKTOK_SHOP_APP_SECRET"], anyKeys: ["TIKTOK_SHOP_SERVICE_ID", "NEXT_PUBLIC_TIKTOK_SHOP_SERVICE_ID"] },
  { id: "tiktok-social-app", label: "TikTok social app", keys: ["TIKTOK_CLIENT_SECRET"], anyKeys: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_ID"] },
  // The board is picked in the Pinterest board picker and stored with the saved
  // connection, so the old PINTEREST_BOARD_ID env is never required here.
  { id: "pinterest", label: "Pinterest", keys: [], anyKeys: ["PINTEREST_ACCESS_TOKEN", "PINTEREST_TOKEN"] },
  { id: "whatnot", label: "Whatnot", keys: ["WHATNOT_API_TOKEN"] },
  { id: "woocommerce", label: "WooCommerce", keys: ["WOOCOMMERCE_STORE_URL", "WOOCOMMERCE_CONSUMER_KEY", "WOOCOMMERCE_CONSUMER_SECRET"] },
  { id: "bonanza", label: "Bonanza", keys: ["BONANZA_DEV_ID", "BONANZA_CERT_ID", "BONANZA_ACCESS_TOKEN"] },
  { id: "supabase", label: "Supabase service connection", keys: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] },
  { id: "stripe", label: "Stripe", keys: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] },
  { id: "payhip", label: "Payhip", keys: ["PAYHIP_API_KEY"] },
];

// App-key checks for the marketplaces this workspace does not use. They are
// reported as "not used" — never "missing" and never broken.
const UNUSED_KEY_CHECK_LABELS = { "etsy-app": "Etsy", "amazon-app": "Amazon Seller Central", tiktok: "TikTok Shop" };
const UNUSED_KEY_CHECK_IDS = new Set(Object.keys(UNUSED_KEY_CHECK_LABELS));

function keyHealth(env = process.env) {
  return SECRET_CHECKS.map(({ id, label, keys, anyKeys = [] }) => {
    if (UNUSED_KEY_CHECK_IDS.has(id))
      return {
        id,
        label,
        status: "not_used",
        notUsed: true,
        detail: `${UNUSED_KEY_CHECK_LABELS[id]} is not used for this workspace.`,
        actionUrl: "/connected-accounts",
      };
    const missing = keys.filter((key) => !String(env[key] || "").trim());
    if (anyKeys.length && !anyKeys.some((key) => String(env[key] || "").trim())) missing.push(anyKeys.join(" or "));
    const pasteOnce = {
      bonanza: "Paste the Bonanza keys once with Add key on the Connections screen — saved in the secure vault, no .env editing.",
      facebook: "Paste the Facebook Page token once with Add key on the Connections screen — saved in the secure vault, no .env editing.",
    }[id];
    return {
      id,
      label,
      status: missing.length ? "missing_key" : "ok",
      // Key names are safe to show; values are never read into the response.
      detail: missing.length ? (id === "pinterest" ? "Sign in to Pinterest in Connected accounts, then pick a board; no board ID needs to be set in the server." : pasteOnce || `Add ${missing.join(" and ")} in the server's secret settings.`) : "Required credentials are configured.",
      actionUrl: id === "pinterest" ? "/connected-accounts?connect=pinterest" : "/connected-accounts",
    };
  });
}

function normalizeLiveStatus(result) {
  if (["broken", "missing_scope", "expired", "expiring_soon"].includes(result?.status)) return result.status;
  const text = String(result?.detail || "");
  if (/403|scope|permission/i.test(text)) return "missing_scope";
  if (/expired|invalid_grant|401|reconnect|revoked/i.test(text)) return "expired";
  if (/expir/i.test(text)) return "expiring_soon";
  if (result?.status === "connected") return "ok";
  return "missing_key";
}

function alertForCheck(check) {
  const instructions = {
    broken: "Reconnect this account and check it again.",
    missing_scope: "Reconnect and approve the requested permissions. For eBay, approve sell.fulfillment to restore order and fulfillment reads.",
    expired: "Reconnect this account to renew its authorization.",
    expiring_soon: "Reconnect soon to avoid an interruption.",
    missing_key: check.detail,
    ok: "Connection is healthy.",
  };
  return { ...check, text: `${check.label}: ${instructions[check.status] || check.detail}`, reconnectUrl: check.actionUrl || "/connected-accounts" };
}

const MARKETPLACES = [
  ["ebay", "eBay"],
  ["etsy", "Etsy"],
  ["amazon", "Amazon Seller Central"],
  ["tiktok-shop", "TikTok Shop"],
];

const UNUSED_MARKETPLACES = new Set(["amazon", "etsy", "tiktok-shop"]);
const EXPIRY_WARNING_MS = 3 * 24 * 60 * 60 * 1000;
const CONNECTION_STALE_MS = 3 * 60 * 60 * 1000;

function isConnectionCheckStale(checkedAt, now = Date.now(), maxAgeMs = CONNECTION_STALE_MS) {
  const ts = Date.parse(checkedAt || "");
  if (!Number.isFinite(ts)) return true;
  return now - ts >= maxAgeMs;
}

function safeMarketplaceDetail(id, status) {
  if (status === "ok") return "Live account check passed; refresh was performed when needed.";
  if (id === "ebay" && status === "missing_scope") return "eBay denied the fulfillment-policy check. Reconnect and approve sell.fulfillment to restore order reads.";
  if (status === "expired") return "The saved authorization is expired or was revoked. Reconnect this account.";
  if (status === "missing_scope") return "The platform denied a required permission. Reconnect and approve the requested permissions.";
  return "No working account authorization was found. Connect or reconnect this account.";
}

// Merge the scheduled and live signals by account, not by changing error text.
// A healthy live probe supersedes yesterday's expired token snapshot.
function connectionCards(checks, snapshots, socialPlatforms) {
  const cards = new Map(snapshots.filter(row=>row.checkId).map(row => [row.checkId, row]));
  for (const check of checks) {
    if (check.status === 'ok') {
      // Configuration presence alone cannot clear a platform warning.
      if (MARKETPLACES.some(([id])=>id===check.id)||check.id.startsWith('social-')) cards.delete(check.id);
    }
    else cards.set(check.id, {...alertForCheck(check),checkId:check.id});
  }
  return [...cards.values()].map(({checkId, status, label, text})=>{
    const marketplace = MARKETPLACES.some(([id])=>id===checkId);
    const social = checkId.startsWith('social-') ? checkId.slice(7) : status!=='missing_key' ? checkId : null;
    const oauth = marketplace ? {kind:'marketplace',platform:checkId} :
      social && Object.hasOwn(socialPlatforms,social) ? {kind:'social',platform:social} : null;
    return {id:checkId,label:label==='Integration'&&oauth?oauth.platform:label,status,text,oauth};
  }).sort((a,b)=>Number(b.id==='ebay')-Number(a.id==='ebay')||Number(!!b.oauth)-Number(!!a.oauth));
}

async function getConnectionHealth(tenantId, env = process.env, userId = null, { persist = true, includeSocial = true } = {}) {
  const checks = keyHealth(env);
  const { API_CONNECTORS } = require("./channels/registry");
  if (tenantId && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SECRET_KEY) {
    try {
      const pinterest = require("./pinterestTenant");
      const saved = await pinterest.getPinterestCredentials(tenantId, env);
      const key = checks.find((check) => check.id === "pinterest");
      if (saved?.accessToken && key) Object.assign(key, { status: "ok", detail: "Pinterest is signed in and saved in the encrypted connection store.", actionUrl: "/connected-accounts?connect=pinterest" });
    } catch { /* a store outage must not change static key configuration */ }
  }
  // Paste-once keys (Bonanza, Facebook Page) live in the encrypted vault
  // (keysite-* rows), not in .env. A vault key that passed its read-only
  // check counts as configured here, exactly like the Pinterest override.
  if (userId && env.SECRET_KEY && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const { listSiteKeyStatuses } = require("./connectionKeyVault");
      for (const site of await listSiteKeyStatuses({ env, userId })) {
        if (site?.status !== "working") continue;
        const key = checks.find((check) => check.id === site.id);
        if (key) {
          Object.assign(key, {
            status: "ok",
            detail: `${site.label} key is saved in the secure vault${site.last4 ? ` (ends ${site.last4})` : ""} and passed its read-only check${site.testedAt ? ` on ${String(site.testedAt).slice(0, 10)}` : ""}.`,
            actionUrl: "/connected-accounts",
          });
        }
      }
    } catch { /* a vault outage must not change static key configuration */ }
  }
  const marketplaceChecks = await Promise.all(MARKETPLACES.map(async ([id, label]) => {
    if (UNUSED_MARKETPLACES.has(id)) {
      return { id, label, status: "not_used", notUsed: true, notConnected: true, retryable: false, detail: `${label} is not used for this workspace.`, actionUrl: "/connected-accounts" };
    }
    let status = "missing_key", notConnected = false, retryable = false;
    try {
      const connector = API_CONNECTORS[id];
      if (connector && tenantId && typeof connector.testTenantConnection === "function") {
        const result = await connector.testTenantConnection(tenantId);
        const detail = String(result?.detail || "");
        status = normalizeLiveStatus(result);
        notConnected = result?.status === "not_connected" || /hasn.?t connected|not connected yet|no tenant to check/i.test(detail);
        retryable = !notConnected && /timeout|timed?.?out|network|socket|ECONN|fetch failed|rate.?limit|temporar|unavailable|429|5\d\d|did not respond/i.test(detail);
      }
    } catch (error) {
      // Never expose upstream exception text: it may contain sensitive payloads.
      const message=String(error?.message || "");
      retryable=/timeout|timed?.?out|network|socket|ECONN|fetch failed|rate.?limit|temporar|unavailable|429|5\d\d/i.test(message);
      status = /403|scope|permission/i.test(message) ? "missing_scope" : "expired";
    }
    return { id, label, status, notConnected, retryable, detail: safeMarketplaceDetail(id, status), actionUrl: `/connected-accounts?connect=${encodeURIComponent(id)}` };
  }));
  checks.push(...marketplaceChecks);
  if (env.WHATNOT_API_TOKEN) {
    let status = "missing_key", retryable = false;
    try {
      const result = await API_CONNECTORS.whatnot.testConnection();
      const detail=String(result?.detail||"");
      status = result.status === "connected" ? "ok" : /401|403|unauthori[sz]ed|revoked/i.test(detail) ? "expired" : "missing_key";
      retryable=/timeout|timed?.?out|network|socket|ECONN|fetch failed|rate.?limit|temporar|unavailable|429|5\d\d|did not respond/i.test(detail);
    } catch (error) {
      const message=String(error?.message||"");
      retryable=/timeout|timed?.?out|network|socket|ECONN|fetch failed|rate.?limit|temporar|unavailable|429|5\d\d/i.test(message);
      status = "expired";
    }
    checks.push({
      id: "whatnot-account", label: "Whatnot account", status, retryable,
      detail: status === "ok" ? "Live Seller API account check passed." : status === "expired" ? "Whatnot rejected its saved token. Create or update the Seller API token." : "Whatnot account check failed; verify the Seller API configuration.",
      actionUrl: "/connected-accounts",
    });
  }

  // Social OAuth credentials are tenant-user scoped and encrypted in Supabase.
  // Refresh at the existing five-minute safety margin, then prove the token
  // with the same profile probes used by /api/social/status?live=true.
  if (userId && includeSocial) {
    try {
      const credentials = require("./supabaseCredentials");
      const socialAuth = require("./socialMediaAuth");
      const { isKeysitePlatform } = require("./connectionKeyVault");
      // keysite-* rows are paste-once marketplace keys in the same encrypted
      // store — never social logins, so they never enter the social checks.
      const connected = (await credentials.listConnectedPlatforms(env, userId)).filter((connection) => !isKeysitePlatform(connection?.platform));
      const socialChecks = await Promise.all(connected.map(async (connection) => {
        const id = connection.platform;
        const config = socialAuth.OAUTH_CONFIGS[id];
        const label = config?.name || id;
        let status = "ok", retryable = false;
        try {
          const granted = Array.isArray(connection.scopes) ? connection.scopes : [];
          const required = String(config?.scope || "").split(/[\s,]+/).filter(Boolean);
          if (granted.length && required.some((scope) => !granted.includes(scope))) status = "missing_scope";
          const fresh = await credentials.refreshCredentialsIfNeeded(env, userId, id, { bufferMs: EXPIRY_WARNING_MS });
          const expiresAt = Number(fresh?.expiresAt || 0);
          if (status !== "missing_scope") {
            if (!fresh?.accessToken || (expiresAt && expiresAt <= Date.now())) {
              status = "expired";
            } else if (expiresAt && expiresAt <= Date.now() + EXPIRY_WARNING_MS) {
              status = "expiring_soon";
            }
          }
          if (fresh?.accessToken && socialAuth.PROFILE_FETCHERS[id]) {
            await socialAuth.PROFILE_FETCHERS[id](fresh.accessToken);
          }
        } catch (error) {
          const reason = String(error?.message || "");
          status = /403|scope|permission/i.test(reason) ? "missing_scope" : /expir|invalid_grant|401|revok/i.test(reason) ? "expired" : "missing_key";
          retryable = status === "missing_key" && /timeout|timed?.?out|network|socket|ECONN|fetch failed|rate.?limit|temporar|unavailable|429|5\d\d/i.test(reason);
        }
        return {
          id: `social-${id}`, label: `${label} social account`, status, retryable,
          detail: status === "ok" ? "Live profile check passed; credentials were refreshed when needed." : status === "missing_scope" ? "The platform denied a required permission. Reconnect and approve the requested permissions." : status === "expired" ? "Authorization expired or was revoked. Reconnect this social account." : "Could not verify this connected social account. Check its app configuration and reconnect if needed.",
          actionUrl: `/social?connect=${encodeURIComponent(id)}`,
        };
      }));
      checks.push(...socialChecks);
    } catch {
      // Do not convert a transient credential-store outage into fabricated
      // per-platform failures or expose backend messages to the user.
    }
  }
  // Attach the latest cron snapshot when available. The live server-side
  // check above remains authoritative; cron timestamps make the scheduled
  // audit visible without ever returning credentials.
  try {
    const base = String(env.SUPABASE_URL || "").replace(/\/$/, "");
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (base && serviceKey && tenantId === env.PLATFORM_OWNER_TENANT_ID) {
      const response = await fetch(`${base}/rest/v1/connection_keeper_status?select=id,status,checked_at`, {
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
        signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const snapshots = await response.json();
        const byId = new Map((Array.isArray(snapshots) ? snapshots : []).map((row) => [row.id, row]));
        for (const check of checks) {
          const snapshot = byId.get(check.id);
          if (snapshot) {
            check.scheduledStatus = snapshot.status;
            check.scheduledCheckedAt = snapshot.checked_at;
          }
        }
      }
    }
  } catch { /* Cron snapshot is supplemental; live checks still work offline. */ }
  // Only owner probes may populate the global Shelfline snapshot. The Edge
  // job maintains static app-key rows separately. Do not persist raw details.
  if (persist && tenantId && tenantId === env.PLATFORM_OWNER_TENANT_ID && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    const checked_at = new Date().toISOString();
    const rows = checks.slice(SECRET_CHECKS.length).filter(({status}) => status !== "not_used").map(({id,label,status}) => ({id,label,status,checked_at,detail:status}));
    const db = require('@supabase/supabase-js').createClient(env.SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY);
    const {error}=await db.from('connection_keeper_status').upsert(rows,{onConflict:'id'});
    if (error) console.warn('Connection Keeper could not persist account probes. Check migration 202612120007.');
  }
  const whatNeedsMe = tenantId && tenantId === env.PLATFORM_OWNER_TENANT_ID ? await readConnectionKeeperAlerts(env) : [];
  const cards = connectionCards(checks.filter((check) => check.status !== "not_used"), whatNeedsMe, require("./socialMediaAuth").OAUTH_CONFIGS);
  const channels = checks.filter((check) => MARKETPLACES.some(([id]) => id === check.id) || check.id === "whatnot-account" || check.id.startsWith("social-")).map((check) => ({ id: check.id, label: check.label, status: check.status, detail: check.detail, checkedAt: check.scheduledCheckedAt || null }));
  return { checks, channels, cards, alerts: checks.filter((check) => check.status !== "ok" && check.status !== "not_used").map(alertForCheck), whatNeedsMe };
}

module.exports = { connectionCards, SECRET_CHECKS, UNUSED_MARKETPLACES, UNUSED_KEY_CHECK_IDS, UNUSED_KEY_CHECK_LABELS, EXPIRY_WARNING_MS, CONNECTION_STALE_MS, isConnectionCheckStale, keyHealth, normalizeLiveStatus, alertForCheck, getConnectionHealth };
