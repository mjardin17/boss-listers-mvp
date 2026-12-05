// Shared by POST /api/post-everything.
// A dry run (anything other than confirmLive: "PUBLISH_LIVE") must not host
// a photo or write a product. Live posts are the only path that persists.

const LIVE_CONFIRM = "PUBLISH_LIVE";

// Page marketplace id -> MultiPlatformPoster platform id.
// Short ids and the upload-page ids both map, so every channel can be previewed.
const PLATFORM_FOR = {
  ebay: "ebay",
  whatnot: "whatnot",
  facebook: "facebook",
  facebook_marketplace: "facebook",
  instagram: "instagram",
  instagram_shop: "instagram",
  etsy: "etsy",
  shopify: "shopify",
  bonanza: "bonanza",
  amazon: "amazon",
  tiktok: "tiktok",
  tiktok_shop: "tiktok",
  woocommerce: "woocommerce",
};

function planPostEverything({ confirmLive } = {}) {
  const live = confirmLive === LIVE_CONFIRM;
  return { live, hostPhoto: live, writeInventory: live };
}

module.exports = { LIVE_CONFIRM, PLATFORM_FOR, planPostEverything };
