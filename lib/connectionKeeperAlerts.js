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
  "TIKTOK_CLIENT_ID", "PINTEREST_ACCESS_TOKEN", "PINTEREST_BOARD_ID", "WHATNOT_API_TOKEN", "WOOCOMMERCE_STORE_URL",
  "WOOCOMMERCE_CONSUMER_KEY", "WOOCOMMERCE_CONSUMER_SECRET", "BONANZA_DEV_ID", "BONANZA_CERT_ID", "BONANZA_ACCESS_TOKEN",
  "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "PAYHIP_API_KEY",
]);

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

module.exports = { connectionSummary, snapshotRowsToAlerts, readConnectionKeeperAlerts };
