// lib/channels/registry.js
// Single source of truth for what channels exist, how each connects,
// and its live status. The Channels page and /api/channels read this.

const { CONNECTION_STATUS } = require("./connector");
const { EbayConnector, EtsyConnector, FacebookConnector, InstagramConnector, BonanzaConnector, ShopifyConnector, ShopifyListingError, WooCommerceConnector, AmazonConnector, TikTokShopConnector, WhatnotConnector } = require("./apiConnectors");
const { MANUAL_PLATFORMS } = require("./manualPackage");

const API_CONNECTORS = {
  ebay: new EbayConnector(),
  etsy: new EtsyConnector(),
  facebook: new FacebookConnector(),
  instagram: new InstagramConnector(),
  bonanza: new BonanzaConnector(),
  shopify: new ShopifyConnector(),
  woocommerce: new WooCommerceConnector(),
  amazon: new AmazonConnector(),
  "tiktok-shop": new TikTokShopConnector(),
  whatnot: new WhatnotConnector(),
};

/** Static descriptors — merged with live status at request time. */
const CHANNELS = [
  { id: "ebay",        label: "eBay",                 mode: "api",    setup: "CHANNEL_SETUP.md#ebay" },
  { id: "etsy",        label: "Etsy",                 mode: "api",    setup: "CHANNEL_SETUP.md#etsy" },
  { id: "facebook",    label: "Facebook Marketplace", mode: "api",    setup: "CHANNEL_SETUP.md#facebook" },
  { id: "instagram",   label: "Instagram",            mode: "api",    setup: "CHANNEL_SETUP.md#instagram", optional: true },
  { id: "bonanza",     label: "Bonanza",              mode: "api",    setup: "CHANNEL_SETUP.md#bonanza", optional: true },
  { id: "shopify",     label: "Shopify",              mode: "api",    setup: "CHANNEL_SETUP.md#shopify", optional: true },
  { id: "woocommerce", label: "WooCommerce",          mode: "api",    setup: "CHANNEL_SETUP.md#woocommerce", optional: true },
  { id: "offerup",     label: "OfferUp",              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "craigslist",  label: "Craigslist",           mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "mercari",     label: "Mercari",              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "poshmark",    label: "Poshmark",             mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "pinterest",    label: "Pinterest",            mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "amazon",       label: "Amazon Seller Central", mode: "api",    setup: "CHANNEL_SETUP.md#amazon", optional: true },
  { id: "abeBooks",     label: "AbeBooks",             mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "alibris",      label: "Alibris",              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "reverb",       label: "Reverb",               mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "discogs",      label: "Discogs",              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "depop",        label: "Depop",                mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "vinted",       label: "Vinted",               mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "grailed",      label: "Grailed",              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "vestiaire",    label: "Vestiaire Collective", mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "realreal",     label: "The RealReal",         mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "stockx",       label: "StockX",               mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "goat",         label: "GOAT",                 mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "mercadoLibre", label: "Mercado Libre",        mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "fiveM",        label: "5Miles",               mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "tiktok-shop",  label: "TikTok Shop",          mode: "api",    setup: "CHANNEL_SETUP.md#tiktok-shop", optional: true },
  { id: "whatnot",      label: "Whatnot",              mode: "api",    setup: "CHANNEL_SETUP.md#whatnot", optional: true },
  { id: "ebid",                label: "eBid",                              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "tcgplayer",          label: "TCGplayer",                         mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "collx",              label: "CollX",                             mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "myslabs",            label: "MySlabs",                           mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "fanaticsCollect",    label: "Fanatics Collect",                  mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "comc",               label: "COMC",                              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "alt",                label: "Alt",                               mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "beckett",            label: "Beckett Marketplace",               mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "goldin",             label: "Goldin",                            mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "arenaClub",          label: "Arena Club",                        mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "courtyard",          label: "Courtyard.io",                      mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "sportlots",          label: "Sportlots",                         mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "cardsphere",         label: "Cardsphere",                        mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "veriswap",           label: "Veriswap",                          mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "fanaticsLive",       label: "Fanatics Live",                     mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "loupe",              label: "Loupe",                             mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "drip",               label: "Drip",                              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "cardKingdom",        label: "Card Kingdom (Buylist)",            mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "trollAndToad",       label: "Troll and Toad (Buylist)",          mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "starCityGames",      label: "Star City Games (Buylist)",         mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "myComicShop",        label: "MyComicShop",                       mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "comicConnect",       label: "ComicConnect",                      mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "comicLink",          label: "ComicLink",                         mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "shortboxed",         label: "Shortboxed",                        mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "atomicAvenue",       label: "Atomic Avenue",                     mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "comicCollectorLive", label: "Comic Collector Live",              mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "toyWiz",             label: "ToyWiz (Sell / Buylist)",           mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "transformerland",    label: "Transformerland (Sell / Quote)",    mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "nobleKnight",        label: "Noble Knight Games (Sell / Trade)", mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "hobbyDB",            label: "hobbyDB",                           mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "toyPeddler",         label: "The Toy Peddler",                   mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "heritageAuctions",   label: "Heritage Auctions",                 mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "district",           label: "District",                          mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "palmstreet",         label: "Palmstreet",                        mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "rubyLane",           label: "Ruby Lane",                         mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "delcampe",           label: "Delcampe",                          mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "catawiki",           label: "Catawiki",                          mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "facebookGroups",     label: "Facebook Groups",                   mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
  { id: "nextdoor",           label: "Nextdoor For Sale & Free",          mode: "manual", setup: "CHANNEL_SETUP.md#manual-channels" },
];

/**
 * Live status for every channel. Manual channels are always available
 * (they need no credentials); API channels report their honest state.
 * `probe: true` runs real network tests on configured API channels.
 */
async function getChannelStatuses({ probe = false } = {}) {
  return Promise.all(CHANNELS.map(async (ch) => {
    if (ch.mode === "manual") {
      return {
        ...ch,
        status: CONNECTION_STATUS.MANUAL,
        detail: `Manual listing package available (${MANUAL_PLATFORMS[ch.id].label})`,
      };
    }
    const connector = API_CONNECTORS[ch.id];
    // Instagram's token is the same one Storefronts already proves with a live
    // Graph read. The channels list has to run that read or the row can never
    // say Connected (a token on disk is not a connection).
    if (ch.id === "instagram") {
      try {
        const result = await connector.testConnection();
        return { ...ch, ...result };
      } catch (err) {
        return { ...ch, status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: err.message };
      }
    }
    try {
      const result = probe
        ? await connector.getConnectionStatus()
        : await staticStatus(connector);
      return { ...ch, ...result };
    } catch (err) {
      return { ...ch, status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: err.message };
    }
  }));
}

/** Env-presence check only — no network. Used for fast page loads. */
async function staticStatus(connector) {
  const envNames = connector.constructor.ENV || [];
  if (!connector.hasRequiredEnv(envNames)) {
    // Delegate to the connector's own no-creds message (it knows whether
    // that means awaiting-approval, config-required, or optional).
    return connector.getConnectionStatus();
  }
  return {
    status: CONNECTION_STATUS.CONFIG_REQUIRED,
    detail: "Credentials present — run Test Connection to verify (never assumed connected without a live test).",
  };
}

module.exports = { CHANNELS, API_CONNECTORS, getChannelStatuses };
