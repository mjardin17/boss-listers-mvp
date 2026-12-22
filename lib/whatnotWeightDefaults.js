// lib/whatnotWeightDefaults.js
// Per-category default package weight (ounces) used by the Whatnot sync when the
// eBay listing carries no package weight. Nothing is guessed silently: items that
// fall back to a default are flagged "weight estimated" in the sync state and show
// in the sync report so Joshua can correct them.
//
// Joshua can edit these per category. Values are ounces.
const DEFAULTS_BY_CATEGORY = {
  // Health & Beauty
  "620": 4,   // Other Beauty — mouthwash, toothbrushes, feminine care
  "618": 3,   // Makeup & Skincare
  // Home & Garden
  "629": 8,   // Other Home & Garden — notebooks, binders
  "624": 12,  // Kitchen & Dining — flasks, bar tools
  // Collectibles
  "310": 6,   // Other Disneyana — figurines
  // Sporting Goods
  "1180": 24, // Golf Clubs
  // Generic fallback
  "14": 6,    // Other
};

// Top-level eBay category -> Whatnot category id fallback. Used when no specific
// rule matches the eBay category path. Never invents an id: every id here must
// exist in data/whatnot-taxonomy.json.
const FALLBACK_BY_TOP_LEVEL = {
  "health & beauty": "620",      // Other Beauty
  "home & garden": "629",        // Other Home & Garden
  "collectibles": "310",         // Other Disneyana
  "sporting goods": "1180",      // Golf Clubs
};

function defaultWeightFor(categoryId) {
  return DEFAULTS_BY_CATEGORY[String(categoryId)] ?? DEFAULTS_BY_CATEGORY["14"];
}

function categoryIdForTopLevel(topLevel) {
  return FALLBACK_BY_TOP_LEVEL[String(topLevel).toLowerCase()];
}

module.exports = {
  DEFAULTS_BY_CATEGORY,
  FALLBACK_BY_TOP_LEVEL,
  defaultWeightFor,
  categoryIdForTopLevel,
};
