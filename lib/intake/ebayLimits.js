// lib/intake/ebayLimits.js
// eBay listing limits used by the variation (group) listing builder.
//
// Source of truth for each number:
//   * lib/channels/ebayGroupListing.js (Trading API compatibility 1155) — TITLE_MAX,
//     MAX_IMAGES, CHOICE_VALUE_MAX, MAX_ITEMS
//   * lib/channels/optionGroup.js — optionNameMax
//   * eBay docs (AddFixedPriceItem / Variations): up to 250 variation specifics values
//     per listing, up to 24 pictures per listing, 80-character item title limit.
//
// Joshua can edit these here if eBay changes a limit or if he wants a stricter
// in-house cap. Nothing is posted live until the two-gate OK (preview + PUBLISH_LIVE).

// eBay hard maximums (AddFixedPriceItem with Item.Variations, Trading API 1155)
const MAX_VARIATIONS_PER_LISTING = 250; // eBay max choices in one variation listing
const MAX_PICTURES_PER_LISTING = 24;   // eBay max pictures in one listing
const TITLE_MAX_CHARS = 80;            // eBay item title hard limit
const CHOICE_VALUE_MAX_CHARS = 65;     // eBay max length for a name/value value
const OPTION_NAME_MAX_CHARS = 64;      // optionGroup.js honesty-check cap

// In-house packing target: fill each listing to the eBay cap but never over.
// Groups bigger than this are split into the fewest coherent listings.
const PACK_TARGET_VARIATIONS = MAX_VARIATIONS_PER_LISTING;

// Minimum items for a variation ("choices") group listing
const MIN_GROUP_ITEMS = 2;

// Nothing is posted until both gates pass
const LIVE_CONFIRM = "PUBLISH_LIVE";

module.exports = {
  MAX_VARIATIONS_PER_LISTING,
  MAX_PICTURES_PER_LISTING,
  TITLE_MAX_CHARS,
  CHOICE_VALUE_MAX_CHARS,
  OPTION_NAME_MAX_CHARS,
  PACK_TARGET_VARIATIONS,
  MIN_GROUP_ITEMS,
  LIVE_CONFIRM,
  // Human-readable summary for the review screen
  summary() {
    return {
      variationsPerListing: MAX_VARIATIONS_PER_LISTING,
      picturesPerListing: MAX_PICTURES_PER_LISTING,
      titleMaxChars: TITLE_MAX_CHARS,
      choiceValueMaxChars: CHOICE_VALUE_MAX_CHARS,
      packTargetVariations: PACK_TARGET_VARIATIONS,
    };
  },
};
