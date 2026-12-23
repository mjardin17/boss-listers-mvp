// lib/whereToPost/seed.js
// Loads the verified seed (config/where-to-post-seed.json) and exposes small
// helpers. The seed only contains entries marked VERIFIED in
// RESEARCH-WHERE-TO-POST (2026-12-22); Facebook is intentionally empty and
// every destination defaults to joined = false. Nothing here is invented.

const fs = require("fs");
const path = require("path");

const SEED_PATH = path.join(__dirname, "..", "..", "config", "where-to-post-seed.json");

let cached = null;

function loadSeed({ reload = false } = {}) {
  if (cached && !reload) return cached;
  const raw = fs.readFileSync(SEED_PATH, "utf8");
  cached = JSON.parse(raw);
  return cached;
}

/** The seven product types the recommender works with. */
const PRODUCT_TYPES = [
  { id: "pokemon_card", label: "Pokemon card" },
  { id: "sports_card", label: "Sports card" },
  { id: "hot_wheels", label: "Hot Wheels" },
  { id: "action_figure", label: "Action figure" },
  { id: "comic", label: "Comic" },
  { id: "book", label: "Book" },
  { id: "other", label: "Other" },
];

/**
 * Structured selling scope: "free" | "thread_only" | "no" | "unknown".
 * Prefers the explicit selling_scope field, then derives from allows_selling.
 */
function sellingScope(dest) {
  if (!dest) return "unknown";
  if (dest.selling_scope === "free" || dest.selling_scope === "thread_only" || dest.selling_scope === "no") {
    return dest.selling_scope;
  }
  if (dest.allows_selling === "yes") return "free";
  if (dest.allows_selling === "no") return "no";
  return "unknown";
}

/** Destinations from the verified seed (fresh copy each call). */
function seedDestinations() {
  return JSON.parse(JSON.stringify(loadSeed().destinations || []));
}

/** Hashtag defaults per product type — labeled unverified in the seed. */
function tiktokHashtags(productType) {
  const map = loadSeed().tiktokHashtags || {};
  const key = Object.prototype.hasOwnProperty.call(map, productType) ? productType : "other";
  return Array.isArray(map[key]) ? map[key].slice() : [];
}

/** Posting-window defaults per platform — conflicting studies, editable. */
function postingWindows(platform) {
  const all = loadSeed().postingWindows || {};
  return Array.isArray(all[platform]) ? all[platform].slice() : [];
}

/** The safe weekly plan numbers used for cadence/staggering. */
function safeWeeklyPlan() {
  return { ...loadSeed().safeWeeklyPlan };
}

module.exports = {
  PRODUCT_TYPES,
  loadSeed,
  seedDestinations,
  sellingScope,
  tiktokHashtags,
  postingWindows,
  safeWeeklyPlan,
  SEED_PATH,
};
