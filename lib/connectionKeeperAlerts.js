"use strict";

if (typeof window !== "undefined") throw new Error("Connection Keeper snapshots are server-only.");

const LABELS = {
  "whatnot-account": "Whatnot account",
  "ebay-app": "eBay app",
  "etsy-app": "Etsy app",
  "amazon-app": "Amazon Seller Central",
  facebook: "Facebook Marketplace",
  "facebook-oauth": "Facebook OAuth",
  instagram: "Instagram",
  "instagram-oauth": "Instagram OAuth",
  tiktok: "TikTok Shop",
  "tiktok-social-app": "TikTok social",
  pinterest: "Pinterest",
  whatnot: "Whatnot",
  woocommerce: "WooCommerce",
  bonanza: "Bonanza",
  supabase: "Supabase service connection",
  stripe: "Stripe",
  payhip: "Payhip",
  ebay: "eBay account",
  etsy: "Etsy account",
  amazon: "Amazon Seller Central account",
  "tiktok-shop": "TikTok Shop account",
};

const SAFE_KEY_NAMES = new Set([
  "EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "NEXT_PUBLIC_EBAY_RUNAME", "ETSY_KEYSTRING", "ETSY_SHARED_SECRET", "ETSY_REDIRECT_URI",
  "AMAZON_CLIENT_ID", "AMAZON_CLIENT_SECRET", "FB_ACCESS_TOKEN", "FB_PAGE_ID", "FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET",
  "IG_USER_ID", "IG_ACCESS_TOKEN", "INSTAGRAM_ACCESS_TOKEN", "INSTAGRAM_CLIENT_ID", "INSTAGRAM_CLIENT_SECRET", "TIKTOK_SHOP_APP_KEY",
  "TIKTOK_SHOP_APP_SECRET", "TIKTOK_SHOP_SERVICE_ID", "NEXT_PUBLIC_TIKTOK_SHOP_SERVICE_ID", "TIKTOK_CLIENT_SECRET", "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_ID", "PINTEREST_ACCESS_TOKEN", "PINTEREST_TOKEN", "PINTEREST_BOARD_ID", "WHATNOT_API_TOKEN", "WOOCOMMERCE_STORE_URL",
  "WOOCOMMERCE_CONSUMER_KEY", "WOOCOMMERCE_CONSUMER_SECRET", "BONANZA_DEV_ID", "BONANZA_CERT_ID", "BONANZA_ACCESS_TOKEN",
  "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "PAYHIP_API_KEY",
]);

// Marketplaces this workspace does not use, by both their account and app-key ids.
const UNUSED_CONNECTIONS = new Set(["amazon", "etsy", "tiktok-shop", "amazon-app", "etsy-app", "tiktok"]);
const POSTING_ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;
const FACEBOOK_PAGE_SIGNIN = "https://developers.facebook.com/tools/explorer/";
const BLUESKY_SIGNIN = "https://bsky.app/";
const PINTEREST_APP = "https://developers.pinterest.com/apps/";
const POSTING_ALERT_PREFIX = "keeper:posting:";

/** Resolve Step 2 account IDs and the older social/Checker aliases to one site. */
function postingAccountForId(value) {
  const raw = String(value || "").trim().toLowerCase().replace(/^keeper:posting:/, "").replace(/^social:/, "social-");
  if (!raw) return null;
  const aliases = { facebook: "facebook-page", "social-facebook": "facebook-page", "social-instagram": "instagram", "social-threads": "threads", "social-linkedin": "linkedin", "social-pinterest": "pinterest", "social-tiktok": "tiktok", twitter: "x", "social-twitter": "x", "social-youtube": "youtube", "social-bluesky": "bluesky" };
  const id = aliases[raw] || raw;
  return require("./socialAccountProbes").POSTING_ACCOUNTS.find((account) => account.id === id) || null;
}

function postingAlertKey(id) { return `${POSTING_ALERT_PREFIX}${id}`; }

function isPostingKeeperId(id) {
  const clean = String(id || "").trim().toLowerCase();
  return clean.startsWith("social-") || Boolean(postingAccountForId(clean));
}

function postingFixUrl(account, row = {}) {
  // Step 2's Facebook Page login is the shared Page token, not the separate
  // social Facebook OAuth login. The Connections page has no button for it.
  if (account.id === "facebook-page") return FACEBOOK_PAGE_SIGNIN;
  if (account.id === "bluesky") return BLUESKY_SIGNIN; // no in-app Bluesky connection screen yet
  if (account.id === "pinterest") {
    if (row.fixUrl === PINTEREST_APP) return PINTEREST_APP;
    if (row.fixUrl === `${account.fixUrl}&boardsWrite=1`) return row.fixUrl;
  }
  return account.fixUrl;
}

function postingAlertKind(row) {
  const status = String(row?.status || "").toLowerCase();
  const reason = String(row?.reasonCode || "").toLowerCase();
  if (["not_connected", "down", "unknown", "unreachable", "not_used"].includes(status)) return null;
  if (["no_saved_login", "not_connected", "not_checked_yet", "unreachable", "trial", "app_access"].includes(reason)) return null;
  if (["ok", "working", "connected"].includes(status)) return "working";
  // The Pinterest board is a separate setup step: Step 2 explicitly proves
  // the login worked, so it can clear an earlier broken-login alert only.
  if (reason === "missing_board") return status === "needs_reconnect" && postingAccountForId(row?.id || row?.platform)?.id === "pinterest" ? "working" : null;
  if (["needs_reconnect", "expired", "missing_scope", "broken"].includes(status)) return "broken";
  return null;
}

function plainPostingDetail(account, row) {
  let detail = String(row.reason || row.detail || `${account.label} login stopped working. Sign in again to reconnect.`)
    .replace(/\s*\(invalid[_ ]grant\)/ig, "")
    .replace(/\binvalid[_ ]grant\b/ig, "the saved login was refused")
    .replace(/\bHTTP\s+[45]\d\d\b/ig, "")
    .replace(/\s{2,}/g, " ").trim();
  if (account.id === "facebook-page") detail += " Open Meta Graph API Explorer to sign in and renew the saved Page access in server settings.";
  return detail;
}

function postingPhoneConfig(env = process.env) {
  const deliveryConfigured = [env.RESEND_API_KEY, env.STOCK_ALERT_FROM_EMAIL, env.CHECKER_ALERT_EMAIL].every((value) => String(value || "").trim());
  const publicLinkConfigured = [env.APP_URL, env.NEXT_PUBLIC_APP_URL, env.NEXT_PUBLIC_BASE_URL, env.RENDER_EXTERNAL_URL, env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_URL].some((value) => String(value || "").trim());
  return { deliveryConfigured, publicLinkConfigured };
}

/** A generic Checker transition must not duplicate Step 2's phone alert. */
function isPostingCheckerTransition(result, marketplaceIssue = false, previous = null) {
  const id = String(result?.id || "");
  if (id.startsWith("social:") && postingAccountForId(id)) return true;
  if (id !== "connection:owner") return false;
  const detail = String(result?.detail || "");
  const prior = String(previous?.detail || "");
  const socialOnly = (text) => /social login needs attention/i.test(text);
  const stale = (text) => /scheduled connection checks are stale/i.test(text);
  const marketplace = (text) => /\b(?:ebay|whatnot)\b/i.test(text);
  const ambiguous = (text) => /previously connected marketplace or social account did not pass/i.test(text);
  return socialOnly(detail) || socialOnly(prior) || (stale(detail) && !marketplace(detail)) || (stale(prior) && !marketplace(prior)) || (!marketplaceIssue && ambiguous(detail));
}

const STATUS_STEPS = {
  broken: "Reconnect this account and check it again.",
  missing_key: "Add or update the named integration setting in the server's secret settings, then run the check again.",
  missing_scope: "Reconnect this account and approve the permissions it requests. For eBay, approve sell.fulfillment.",
  expired: "Reconnect this account to renew its authorization, then check it again.",
  expiring_soon: "Reconnect or refresh this account soon so it does not lose access.",
};

function stepsForRow(row, status) {
  if (status === "missing_key") {
    const detail = String(row?.detail || "");
    const missingNames = [...SAFE_KEY_NAMES].filter((key) => detail.includes(key));
    return missingNames.length
      ? `Add ${missingNames.join(" and ")} in the server's secret settings, then run the check again.`
      : STATUS_STEPS[status];
  }
  return STATUS_STEPS[status];
}

function reconnectPath(id) {
  const stationPath = require("./keyStationSites").keyStationPathFor(id, "reconnect");
  if (stationPath !== "/connected-accounts") return stationPath;
  if (["ebay", "etsy", "amazon", "tiktok-shop"].includes(id)) return `/connected-accounts?connect=${id}`;
  if (/^social-[a-z0-9-]+$/.test(id)) return `/social?connect=${id.slice(7)}`;
  return "/connected-accounts";
}

// Shelfline reads the global owner snapshot only, never provider messages,
// token data, account identifiers or links supplied in a database row.
function connectionSummary(rows,env=process.env) {
  const {buddyLiveHref}=require('./readOnlyFeed');
  const base=buddyLiveHref(env);
  const statuses={ok:'OK',missing_key:'missing',expiring_soon:'expiring',expired:'broken',missing_scope:'broken',broken:'broken'};
  const counts={OK:0,expiring:0,broken:0,missing:0};
  const items=[];
  for(const {id,status,checked_at} of rows){
    if(typeof id!=='string'||!Object.hasOwn(statuses,status))continue;
    const social=id.startsWith('social-') && Object.hasOwn(require('./socialMediaAuth').OAUTH_CONFIGS,id.slice(7));
    if(!Object.hasOwn(LABELS,id)&&!social)continue;
    const path=reconnectPath(id);
    counts[statuses[status]]++;
    items.push({platform:id,label:LABELS[id]||`${id.slice(7)} social account`,status:statuses[status],
      lastChecked:Number.isFinite(Date.parse(checked_at))?new Date(checked_at).toISOString():null,
      reconnectUrl:base.startsWith('/')?path:new URL(path,base).href});
  }
  return {items,counts};
}

function snapshotRowsToAlerts(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const id = String(row?.id || "");
    const status = String(row?.status || "");
    if (!id || !Object.hasOwn(STATUS_STEPS,status)) return [];
    // Amazon, Etsy and TikTok Shop are not used for this workspace. Even an old
    // snapshot row that still says broken never becomes an alert.
    if (UNUSED_CONNECTIONS.has(id)) return [];
    const label = LABELS[id] || "Integration";
    const reconnectUrl = reconnectPath(id);
    return [{
      id: `keeper-${id}-${status}`,
      checkId: id,
      type: "connection",
      status,
      label,
      text: `${label}: ${stepsForRow(row, status)}`,
      reconnectUrl,
      checkedAt: typeof row.checked_at === "string" ? row.checked_at : null,
    }];
  });
}

/** Server-side-only read of the service-role-protected snapshot table. */
async function readConnectionKeeperAlerts(env = process.env, fetchImpl = fetch) {
  const base = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !serviceKey) return [];
  try {
    const response = await fetchImpl(`${base}/rest/v1/connection_keeper_status?select=id,status,checked_at,detail`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return [];
    return snapshotRowsToAlerts(await response.json());
  } catch {
    return [];
  }
}

function phoneReconnectPath(id) {
  const clean = String(id || "").trim();
  if (clean === "facebook-page") return FACEBOOK_PAGE_SIGNIN;
  if (clean === "bluesky" || clean === "social-bluesky") return BLUESKY_SIGNIN;
  // One tap from an alert opens the Key Station already on that site's
  // sign-in job (lib/keyStationSites). Paste-key sites (Whatnot keeps its
  // Add-key deep link) and everything else stay on Connections.
  if (clean === "whatnot") return "/connected-accounts?connect=whatnot";
  const stationPath = require("./keyStationSites").keyStationPathFor(clean, "reconnect");
  if (stationPath !== "/connected-accounts") return stationPath;
  return "/connected-accounts";
}

function alertSeverityForStatus(status, reasonCode = "") {
  const s = String(status || "").toLowerCase();
  const r = String(reasonCode || "").toLowerCase();
  if (s === "expiring_soon") return 2;
  if (s === "missing_scope" || /revok|missing_scope|permission/.test(r)) return 4;
  if (["broken", "expired", "needs_reconnect", "stale", "down"].includes(s)) return 3;
  return 1;
}

function emptyPhoneSummary() { return { sent: [], recovered: [], duplicate: [], skipped: [], errors: [] }; }

/** Step 2 results only: real login refusals and real recoveries, once per site per 24h. */
async function sendPostingAccountPhoneAlerts(items, { env = process.env, filePath = null, fetchImpl = fetch, now = Date.now() } = {}) {
  const alerts = require("./checker/alerts");
  const targetFile = filePath || alerts.statePath(env);
  const config = postingPhoneConfig(env);
  const summary = { ...emptyPhoneSummary(), configured: config.deliveryConfigured, publicLinkConfigured: config.publicLinkConfigured };
  const rows = Array.isArray(items) ? items : items?.ok !== false && Array.isArray(items?.results) ? items.results : [];
  const checkedAt = new Date(now).toISOString();
  const seen = new Set();
  for (const row of rows) {
    const rawId = String(row?.id || row?.platform || "");
    const account = postingAccountForId(rawId);
    if (!account) { if (rawId) summary.skipped.push(rawId); continue; }
    const id = account.id;
    if (seen.has(id)) { summary.duplicate.push(id); continue; }
    seen.add(id);
    const kind = postingAlertKind(row);
    if (!kind) { summary.skipped.push(id); continue; }
    const key = postingAlertKey(id);
    const type = kind === "working" ? "recovered" : "broken";
    try {
      const out = await alerts.sendCheckerAlert({
        type,
        result: {
          id: key, name: account.label, status: type, severity: 3, postingAccount: true,
          detail: kind === "broken" ? plainPostingDetail(account, row) : `${account.label} is working again.`,
          actionUrl: postingFixUrl(account, row), checkedAt: row.checkedAt || checkedAt,
        },
        env, filePath: targetFile, fetchImpl, now, repeatAfterMs: POSTING_ALERT_WINDOW_MS,
        ...(type === "recovered" ? { requirePreviousStatus: "broken" } : {}),
      });
      if (out.sent) (type === "recovered" ? summary.recovered : summary.sent).push(id);
      else if (out.duplicate) summary.duplicate.push(id);
      else summary.skipped.push(id);
    } catch (error) {
      const status = String(error?.message || "").match(/HTTP (\d{3})/)?.[1];
      summary.errors.push({ id, reason: status ? `Phone delivery failed (HTTP ${status}); it will retry on the next check.` : "Phone delivery failed; it will retry on the next check." });
    }
  }
  return summary;
}

/** Read only real delivery history. No credentials, recipient or provider data are returned. */
function readPostingPhoneAlertHistory({ env = process.env, filePath = null } = {}) {
  const alerts = require("./checker/alerts");
  const config = postingPhoneConfig(env);
  try {
    const state = alerts.readState(filePath || alerts.statePath(env));
    const history = require("./socialAccountProbes").POSTING_ACCOUNTS.flatMap((account) => {
      const row = state[postingAlertKey(account.id)];
      if (!row || !["broken", "recovered"].includes(row.status)) return [];
      return [{
        id: account.id, label: account.label, status: row.status, sentAt: row.sentAt || null,
        lastBrokenAt: row.lastByType?.broken || (row.status === "broken" ? row.sentAt : null) || null,
        lastRecoveredAt: row.lastByType?.recovered || (row.status === "recovered" ? row.sentAt : null) || null,
        ...(row.status === "broken" ? { reconnectUrl: postingFixUrl(account, { fixUrl: row.actionUrl }) } : {}),
      }];
    });
    return { ok: true, configured: config.deliveryConfigured, publicLinkConfigured: config.publicLinkConfigured, windowHours: 24, alerts: history, note: !config.deliveryConfigured ? "Phone delivery is not configured; set CHECKER_ALERT_EMAIL, RESEND_API_KEY and STOCK_ALERT_FROM_EMAIL." : !config.publicLinkConfigured ? "Set a public APP_URL so in-app reconnect links can open from the phone." : null };
  } catch { return { ok: false, configured: config.deliveryConfigured, publicLinkConfigured: config.publicLinkConfigured, windowHours: 24, alerts: [], error: "Phone alert history could not be read right now." }; }
}

/** Shared live entry for Buddy and the existing Step 2 route. Never posts to a site. */
async function runPostingAccountPhoneCheck({ env = process.env, now = Date.now(), fetchImpl = fetch, userId = null, tenantId = null, runPostingChecks, sendAlerts = sendPostingAccountPhoneAlerts, alertFilePath = null, alertFetchImpl = fetch } = {}) {
  const check = runPostingChecks === undefined ? require("./socialAccountProbes").runPostingAccountChecks : runPostingChecks;
  if (typeof check !== "function") return { report: null, alerts: null };
  const report = await check({ env, now, fetchImpl, userId, tenantId });
  let alerts = null;
  if (report?.ok !== false && Array.isArray(report?.results) && report.results.length && typeof sendAlerts === "function") {
    try { alerts = await sendAlerts(report.results, { env, filePath: alertFilePath, fetchImpl: alertFetchImpl, now }); }
    catch { /* phone delivery must not hide real check results */ }
  }
  return { report, alerts };
}

/**
 * Legacy Keeper alerts retain their existing escalation policy. Posting rows
 * are routed separately so a generic social or key snapshot cannot duplicate
 * Step 2's real login alerts (or falsely clear them).
 */
async function sendGenericConnectionKeeperPhoneAlerts(items, {
  env = process.env,
  filePath = null,
  fetchImpl = fetch,
  now = Date.now(),
} = {}) {
  const alerts = require("./checker/alerts");
  const targetFile = filePath || alerts.statePath(env);
  const summary = { sent: [], recovered: [], duplicate: [], skipped: [], errors: [] };
  const checkedAt = new Date(now).toISOString();

  for (const item of Array.isArray(items) ? items : []) {
    const id = String(item?.id || item?.platform || "").trim();
    if (!id) continue;
    const status = String(item?.status || "").toLowerCase();
    if (isPostingKeeperId(id) && !postingAccountForId(id)) { summary.skipped.push(id); continue; }
    if (UNUSED_CONNECTIONS.has(id) || status === "not_used" || status === "not_connected") {
      summary.skipped.push(id);
      continue;
    }

    const alertKey = id.startsWith("keeper:") ? id : `keeper:${id}`;
    const label = item?.label || LABELS[id] || (id.startsWith("social-") ? `${id.slice(7)} social account` : id);
    const actionUrl = item?.actionUrl || phoneReconnectPath(id);

    let previous = null;
    let postingPrevious = null;
    try {
      const state = alerts.readState(targetFile);
      previous = state[alertKey] || null;
      const account = postingAccountForId(id);
      if (account) postingPrevious = state[postingAlertKey(account.id)] || null;
    } catch {
      previous = null;
    }

    if (["ok", "working", "connected"].includes(status)) {
      if (item?.warningRecoveryOnly && (previous?.status !== "warning" || ["broken", "recovered"].includes(postingPrevious?.status) || postingPrevious?.lastByType?.broken)) { summary.skipped.push(id); continue; }
      if (previous && ["broken", "warning"].includes(previous.status)) {
        try {
          const out = await alerts.sendCheckerAlert({
            type: "recovered",
            result: {
              id: alertKey,
              name: label,
              status: "working",
              detail: item?.detail || `${label} is working again.`,
              actionUrl,
              checkedAt: item?.checkedAt || checkedAt,
            },
            env,
            fetchImpl,
            filePath: targetFile,
          });
          if (out.sent) summary.recovered.push(id);
          else if (out.duplicate) summary.duplicate.push(id);
          else summary.skipped.push(id);
        } catch (error) {
          summary.errors.push({ id, reason: String(error?.message || error).slice(0, 120) });
        }
      } else {
        summary.skipped.push(id);
      }
      continue;
    }

    if (status === "expiring_soon") {
      const daysText = item?.daysLeft ? ` in ${item.daysLeft} day${item.daysLeft === 1 ? "" : "s"}` : " within 3 days";
      const detail = item?.detail || `${label} login will expire${daysText}. Tap once to reconnect before posting day.`;
      try {
        const out = await alerts.sendCheckerAlert({
          type: "warning",
          result: {
            id: alertKey,
            name: `${label} expires soon`,
            status: "warning",
            severity: 2,
            detail,
            actionUrl,
            checkedAt: item?.checkedAt || checkedAt,
          },
          env,
          fetchImpl,
          filePath: targetFile,
        });
        if (out.sent) summary.sent.push(id);
        else if (out.duplicate) summary.duplicate.push(id);
        else summary.skipped.push(id);
      } catch (error) {
        summary.errors.push({ id, reason: String(error?.message || error).slice(0, 120) });
      }
      continue;
    }

    if (["broken", "expired", "needs_reconnect", "missing_scope", "stale"].includes(status)) {
      const severity = Number.isFinite(Number(item?.severity))
        ? Number(item.severity)
        : alertSeverityForStatus(status, item?.reasonCode || item?.detail || "");
      const defaultDetail = status === "stale"
        ? `${label} has not been checked recently and may be disconnected. Tap once to check or reconnect.`
        : status === "missing_scope"
          ? `${label} is missing a required permission. Tap once to reconnect and approve it.`
          : `${label} login stopped working. Tap once to reconnect.`;
      try {
        const out = await alerts.sendCheckerAlert({
          type: "broken",
          result: {
            id: alertKey,
            name: label,
            status: "broken",
            severity,
            detail: item?.detail || defaultDetail,
            actionUrl,
            checkedAt: item?.checkedAt || checkedAt,
          },
          env,
          fetchImpl,
          filePath: targetFile,
        });
        if (out.sent) summary.sent.push(id);
        else if (out.duplicate) summary.duplicate.push(id);
        else summary.skipped.push(id);
      } catch (error) {
        summary.errors.push({ id, reason: String(error?.message || error).slice(0, 120) });
      }
      continue;
    }

    summary.skipped.push(id);
  }

  return summary;
}

function isPostingResult(item) {
  if (item?.postingAccount === true) return true;
  if (item?.postingAccount === false) return false;
  const id = String(item?.id || item?.platform || "");
  if (id.startsWith(POSTING_ALERT_PREFIX)) return Boolean(postingAccountForId(id));
  const account = postingAccountForId(id);
  if (!account) return false;
  // Real Step 2 rows carry both plain reason and fix; a bare generic key-health
  // row such as {id:"pinterest",status:"ok"} must never clear a posting alert.
  return typeof item?.reason === "string" && typeof item?.fixUrl === "string";
}

/** Existing entry point; Step 2 rows are detected without changing generic callers. */
async function sendConnectionKeeperPhoneAlerts(items, options = {}) {
  if (options.posting === true) return sendPostingAccountPhoneAlerts(items, options);
  const rows = Array.isArray(items) ? items : items?.ok !== false && Array.isArray(items?.results) ? items.results : [];
  const posting = rows.filter(isPostingResult);
  const generic = rows.filter((row) => !isPostingResult(row));
  const a = posting.length ? await sendPostingAccountPhoneAlerts(posting, options) : emptyPhoneSummary();
  const b = generic.length ? await sendGenericConnectionKeeperPhoneAlerts(generic, options) : emptyPhoneSummary();
  return { sent: [...a.sent, ...b.sent], recovered: [...a.recovered, ...b.recovered], duplicate: [...a.duplicate, ...b.duplicate], skipped: [...a.skipped, ...b.skipped], errors: [...a.errors, ...b.errors], ...(posting.length ? { configured: a.configured, publicLinkConfigured: a.publicLinkConfigured } : {}) };
}

module.exports = {
  UNUSED_CONNECTIONS,
  POSTING_ALERT_WINDOW_MS,
  FACEBOOK_PAGE_SIGNIN,
  BLUESKY_SIGNIN,
  postingAccountForId,
  isPostingKeeperId,
  postingFixUrl,
  postingAlertKind,
  isPostingCheckerTransition,
  phoneReconnectPath,
  alertSeverityForStatus,
  sendConnectionKeeperPhoneAlerts,
  sendPostingAccountPhoneAlerts,
  readPostingPhoneAlertHistory,
  runPostingAccountPhoneCheck,
  connectionSummary,
  snapshotRowsToAlerts,
  readConnectionKeeperAlerts,
};
