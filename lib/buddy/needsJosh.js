"use strict";
// lib/buddy/needsJosh.js
// The single "what still needs Josh" list: every missing key, reconnect and
// setting that pauses a feature, with one line on why it matters. Built from
// the same sources the screens already trust — the connection-keeper snapshot,
// the key checks, and the saved settings — never from raw platform data.
const { keyHealth } = require("../connectionKeeper");
const { snapshotRowsToAlerts } = require("../connectionKeeperAlerts");
const { collectScheduledTaskAlerts } = require("./scheduledTaskAlerts");
const { collectWhatnotSkipAlerts } = require("../whatnotSync");
const { collectChannelSkipAlerts } = require("../channelNewItems");

const WHY_FOR_KEY = {
  "ebay-app": "eBay app keys power every listing, order read and token refresh — eBay stops without them.",
  "etsy-app": "Etsy app keys let listings post and orders read — Etsy stops without them.",
  "amazon-app": "Amazon app keys let Seller Central listings post — Amazon stops without them.",
  facebook: "The Facebook Page token posts Marketplace listings and catalog batches.",
  "facebook-oauth":
    "The Facebook OAuth app is what a reconnect actually uses — without it a broken Facebook account cannot be fixed.",
  instagram: "The Instagram token posts photos and reads the profile probe.",
  "instagram-oauth": "The Instagram OAuth app is what a reconnect actually uses.",
  tiktok: "TikTok Shop keys let shop listings and orders sync.",
  "tiktok-social-app": "The TikTok social app posts videos; without it TikTok posting stops.",
  pinterest: "The Pinterest token posts pins; without it Pinterest posting stops.",
  whatnot: "The Whatnot token reads Whatnot inventory.",
  woocommerce: "WooCommerce keys sync that store's products and orders.",
  bonanza: "Bonanza keys post and sync Bonanza listings.",
  supabase: "Supabase is the app's storage — nothing runs without it.",
  stripe: "Stripe runs store checkout — the storefront cannot charge without it.",
  payhip: "Payhip runs digital-product checkout.",
  shippo: "Shippo prices and buys shipping labels — without it label plans stay estimates.",
};

const SETTING_ITEMS = [
  {
    id: "setting-ebay-token",
    kind: "setting",
    when: (env) => !String(env.EBAY_REFRESH_TOKEN || "").trim() && !env.SUPABASE_SERVICE_ROLE_KEY,
    title: "Connect eBay",
    why: "Replies, offers, returns, labels and order facts all read eBay; nothing connects until you do once.",
    actionUrl: "/key-station?site=ebay&mode=reconnect",
  },
  {
    id: "setting-shippo-token",
    kind: "setting",
    when: (env) => !String(env.SHIPPO_API_TOKEN || "").trim(),
    title: "Connect Shippo (SHIPPO_API_TOKEN)",
    why: "Shipping plans stay estimates from old eBay labels and cannot be bought until Shippo is connected.",
    actionUrl: "/connected-accounts",
  },
  {
    id: "setting-shippo-address",
    kind: "setting",
    when: (env) => String(env.SHIPPO_API_TOKEN || "").trim() && !String(env.SHIPPO_ADDRESS_FROM || "").trim(),
    title: "Set the pickup address (SHIPPO_ADDRESS_FROM)",
    why: "Shippo prices labels from your pickup address; without it the saver cannot get real rates.",
    actionUrl: "/connected-accounts",
  },
  {
    id: "setting-ads-limits",
    kind: "setting",
    when: (env) => !(Number(env.ADS_DAILY_CAP) > 0) || !(Number(env.ADS_MAX_CPA) > 0),
    title: "Set the ad spend cap (ADS_DAILY_CAP) and target cost (ADS_MAX_CPA)",
    why: "Ads Brain never proposes a paid test without limits, and approvals refuse spend past the cap.",
    actionUrl: "/buddy-live#ads",
  },
  {
    id: "setting-repeat-buyer-secret",
    kind: "setting",
    when: (env) => !String(env.REPEAT_BUYER_HASH_SECRET || env.SUPABASE_SERVICE_ROLE_KEY || "").trim(),
    title: "Set REPEAT_BUYER_HASH_SECRET",
    why: "Repeat-buyer drafts pause without it — buyer identities must stay pseudonymized.",
    actionUrl: "/connected-accounts",
  },
];

function settingRowsToItems({ margin, shipping, rules }) {
  const items = [];
  if (!margin)
    items.push({
      id: "setting-margin",
      kind: "setting",
      title: "Set a minimum margin in Pricing & relists",
      why: "Repricing, relists, bundle offers and Best Offer rules all stay off until the floor is set — no default is assumed.",
      actionUrl: "/buddy-live#pricing",
    });
  if (!shipping || shipping.daily_label_cap == null)
    items.push({
      id: "setting-label-cap",
      kind: "setting",
      title: 'Set a daily label cap in Buddy ("set label cap 40")',
      why: "Approvals buy real labels; without a cap there is no spending limit stopping a bad rate or a double run.",
      actionUrl: "/buddy-live#shipping",
    });
  const offers = rules || [];
  const enabled = offers.filter((rule) => rule.enabled === true);
  if (!offers.length)
    items.push({
      id: "setting-offer-rules",
      kind: "setting",
      title: "Add a Best Offer accept price in Buddy → Best Offers",
      why: "Rules start off; until you add one per item and turn it on, no offer is ever answered.",
      actionUrl: "/buddy-live#offers",
    });
  else if (!enabled.length)
    items.push({
      id: "setting-offer-rules-off",
      kind: "setting",
      title: `${offers.length} Best Offer rule${offers.length === 1 ? " is" : "s are"} still off`,
      why: "The accept prices are saved but nothing is answered while the rules stay off.",
      actionUrl: "/buddy-live#offers",
    });
  return items;
}

/**
 * The one list. `db` reads saved settings and the keeper snapshot; `env`
 * supplies the key checks. Nothing here touches a platform or returns a
 * credential value — only names, statuses and plain words.
 */
async function collectNeedsJosh({ db, env = process.env, taskAlerts, syncSkipAlerts } = {}) {
  const items = [];
  let storage = true;
  try {
    const [marginRows, shippingRows, ruleRows, snapshotRows] = await Promise.all([
      db.from("pricing_settings").select("tenant_id").limit(1),
      db.from("shipping_settings").select("tenant_id,daily_label_cap").limit(1),
      db.from("offer_rules").select("sku,enabled").limit(500),
      db.from("connection_keeper_status").select("id,status,checked_at"),
    ]);
    storage = [marginRows, shippingRows, ruleRows, snapshotRows].every((r) => !r.error);
    if (storage) {
      items.push(
        ...settingRowsToItems({
          margin: marginRows.data?.[0] ? { id: "pricing_settings" } : null,
          shipping: shippingRows.data?.[0]
            ? { id: "shipping_settings", daily_label_cap: shippingRows.data[0].daily_label_cap }
            : null,
          rules: ruleRows.data || [],
        }),
      );
      // The shipping saver and the profit-leak scan read listing health from
      // the products table. If it cannot be read (the listing health migration
      // hasn't been applied), those steps skip quietly instead of crashing —
      // and Josh needs to apply the migration so they can run again.
      let listingHealthError = null;
      try {
        const { error } = await db.from("products").select("sku").limit(1);
        listingHealthError = error;
      } catch (error) {
        listingHealthError = error;
      }
      if (listingHealthError)
        items.push({
          id: "setting-listing-health",
          kind: "setting",
          title: "Apply the listing health migration",
          why: "The shipping saver and profit-leak steps read listing health from the products table; without it they skip quietly instead of running. Apply the listing health migration so listing health data is available again.",
          actionUrl: "/buddy-live#shipping",
        });
      // Products without a cost block profit, repricing and margin floors.
      // Josh fills them in on the costs screen (typed, bulk-set or CSV import).
      const ownerTenant = String(env.PLATFORM_OWNER_TENANT_ID || "").trim();
      if (ownerTenant) {
        let missingCosts = null;
        try {
          const { data } = await db.from("products").select("sku,cost").eq("tenant_id", ownerTenant);
          missingCosts = (data || []).filter((p) => p.cost == null || p.cost === "").length;
        } catch { /* products could not be read — skip the item, never crash */ }
        if (missingCosts != null && missingCosts > 0)
          items.push({
            id: "setting-missing-costs",
            kind: "setting",
            title: `Fill in item costs (${missingCosts})`,
            why: "Profit, repricing and margin floors cannot work until every active item has a cost recorded. Type or import what each item cost on the costs screen.",
            actionUrl: "/costs",
          });
      }
      const ownerForFinance = String(env.PLATFORM_OWNER_TENANT_ID || "").trim();
      if (ownerForFinance) items.push(...(await require("../ebayFinances").financeNeeds(db, ownerForFinance)));
      for (const alert of snapshotRowsToAlerts(snapshotRows.data || [])) {
        if (alert.status === "missing_key") continue; // key checks below already cover configuration.
        items.push({
          id: `connection-${alert.checkId}`,
          kind: "connection",
          title: `Reconnect ${alert.label}`,
          why: alert.text,
          actionUrl: alert.reconnectUrl,
        });
      }
    }
  } catch {
    storage = false;
  }
  // Pinterest reads its login from the encrypted credential store first, so a
  // saved connection counts as configured even with no PINTEREST_* env key.
  let pinterestConnected = false;
  try {
    const owner = String(env.PLATFORM_OWNER_TENANT_ID || "").trim();
    if (owner && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SECRET_KEY) {
      const saved = await require("../pinterestTenant").getPinterestCredentials(owner, env);
      pinterestConnected = Boolean(saved && saved.accessToken);
    }
  } catch {
    pinterestConnected = false;
  }
  for (const check of keyHealth(env)) {
    if (check.status === "ok") continue;
    if (check.status === "not_used") continue; // Amazon, Etsy and TikTok Shop are not used here.
    if (check.id === "pinterest" && pinterestConnected) continue; // connected once, saved in the credential store.
    items.push({
      id: `key-${check.id}`,
      kind: "key",
      title: `Add ${check.label} keys`,
      why: WHY_FOR_KEY[check.id] || `Without it, ${check.label} features stop.`,
      actionUrl: check.actionUrl || "/connected-accounts",
    });
  }
  if (!storage)
    items.push({
      id: "storage",
      kind: "setting",
      title: "Check the database settings",
      why: "Saved settings could not be read this run — check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
      actionUrl: "/connected-accounts",
    });
  for (const setting of SETTING_ITEMS) {
    if (setting.when(env) && !items.some((item) => item.id === setting.id))
      items.push({
        id: setting.id,
        kind: setting.kind,
        title: setting.title,
        why: setting.why,
        actionUrl: setting.actionUrl,
      });
  }
  const failedTasks = Array.isArray(taskAlerts) ? taskAlerts : collectScheduledTaskAlerts();
  for (const taskAlert of failedTasks) {
    if (!items.some((item) => item.id === taskAlert.id)) items.push(taskAlert);
  }
  const skippedSyncItems = Array.isArray(syncSkipAlerts)
    ? syncSkipAlerts
    : env === process.env
      ? [...collectWhatnotSkipAlerts(), ...collectChannelSkipAlerts()]
      : [];
  for (const skipAlert of skippedSyncItems) {
    if (!items.some((item) => item.id === skipAlert.id)) items.push(skipAlert);
  }
  const rank = { connection: 0, key: 1, setting: 2 };
  items.sort((a, b) => rank[a.kind] - rank[b.kind] || a.id.localeCompare(b.id));
  return {
    items,
    counts: {
      connection: items.filter((item) => item.kind === "connection").length,
      key: items.filter((item) => item.kind === "key").length,
      setting: items.filter((item) => item.kind === "setting").length,
    },
  };
}

module.exports = { collectNeedsJosh };
