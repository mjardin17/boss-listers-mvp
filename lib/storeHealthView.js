// lib/storeHealthView.js
// Pure helpers that turn the /api/health store list into what the reconnect
// banner shows. Client-safe: no server modules, no storage, no fetch.

// Stores with a one-tap reconnect (lib/clientOAuthConnect.js TENANT_OAUTH_CHANNELS).
// Facebook, Instagram and Bonanza use shared server tokens, so they link to
// connected-accounts instead.
const ONE_TAP_CHANNEL = Object.freeze({
  ebay: "ebay",
  etsy: "etsy",
  amazon: "amazon",
  tiktok: "tiktok-shop",
  pinterest: "pinterest",
});

const CONNECTED_ACCOUNTS_HREF = "/connected-accounts";

/** Stores that need a reconnect, each with the action the banner offers. */
function reconnectItems(stores) {
  if (!Array.isArray(stores)) return [];
  return stores
    .filter((s) => s && ["needs_reconnect", "down"].includes(s.status))
    .map((s) => {
      const channelKey = ONE_TAP_CHANNEL[s.platform] || null;
      return {
        platform: s.platform,
        label: s.label || s.platform,
        channelKey,
        oneTap: Boolean(channelKey),
        href: CONNECTED_ACCOUNTS_HREF,
      };
    });
}

/** Short sentence for the banner heading. */
function bannerHeading(items) {
  if (items.length === 0) return "";
  if (items.length === 1) return `${items[0].label} needs reconnect.`;
  return `${items.length} stores need reconnect.`;
}

module.exports = { reconnectItems, bannerHeading, ONE_TAP_CHANNEL, CONNECTED_ACCOUNTS_HREF };
