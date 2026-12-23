// lib/whereToPost/sources/tiktokTags.js
// TikTok: there is NO official hashtag/sound API for normal accounts, so
// this source serves curated defaults from the research — every one of
// them labeled "unverified". The verified TikTok policy (commercial
// disclosure, no "link in bio to buy" for TikTok Shop creators) rides along
// as the caption rule. No network calls, nothing invented: the tags come
// from Joshua's own named tags in the seed.

const { tiktokHashtags, postingWindows } = require("../seed");

const VERIFICATION = "unverified — curated default (no official TikTok hashtag API)";

/**
 * Hashtag candidates for one product type, shaped like other sources'
 * candidates so the finder ranks them uniformly.
 */
function hashtagCandidates(productType) {
  return tiktokHashtags(productType).map((tag) => ({
    name: `#${tag}`,
    url: `https://www.tiktok.com/tag/${tag}`,
    description: `Niche tag for ${productType} content on TikTok.`,
    subscribers: null, // size unknown — TikTok does not publish tag sizes to us
    postsPerDay: null,
    language: "en",
    classification: { postTarget: "yes", sentence: "Your own TikTok account — platform policy applies (commercial disclosure on).", quote: "" },
    verification: VERIFICATION,
    source: "curated_default",
  }));
}

function tiktokSourceOutput(productType) {
  return {
    ok: true,
    note: VERIFICATION,
    windows: postingWindows("tiktok"),
    disclosure:
      "Turn on commercial content disclosure and label promotional videos 'Promotional content'. For TikTok Shop creators: never write 'link in bio to buy' (Seller University, Dec 8 2026).",
    candidates: hashtagCandidates(productType),
  };
}

module.exports = { VERIFICATION, hashtagCandidates, tiktokSourceOutput };
