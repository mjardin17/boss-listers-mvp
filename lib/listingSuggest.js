// lib/listingSuggest.js
// Works out on its own whether one item should go up SOLO or as part of a GROUP listing:
// are there other items from the same set / wave in stock right now?
//
// Pure functions over product rows — no network, no database, no guessing from anything
// except the real data already on the rows (card_details.set, title, category, quantity,
// status). Used by GET /api/listings/suggest and unit-tested directly.

const MAX_SIBLINGS = 12;

// Words that appear in almost every title and say nothing about a set.
const STOPWORDS = new Set(
  ("a an and are as at be by for from has have in is it its of on or that the to was were will with " +
    "new used sealed lot pack set of listing for sale free shipping authentic genuine item items " +
    "new other see details parts not working")
    .split(" ")
    .filter(Boolean)
);

/** Normalised significant tokens of a title (or any text): lowercase, letters+digits, >=3 chars. */
function significantTokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

/** Normalise a set name for exact comparison: "Pokémon Scarlet & Violet" style. */
function normalizeSetName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * The set/wave key of one product, from real fields only:
 *   - cards: card_details.set (exact, strongest signal);
 *   - anything: an explicit "wave 2" / "series 3" / "set 14" marker in the title,
 *     combined with the category — that is how toy waves are written.
 * Returns { kind: "set"|"wave", key } or null when the product names no set.
 */
function extractSetKey(product) {
  const set = product && product.card_details && product.card_details.set;
  const normalized = normalizeSetName(set);
  if (normalized) return { kind: "set", key: normalized };

  const title = String((product && product.title) || "");
  const marker = /\b(wave|series|set|class|generation|gen)\s*#?\s*(\d{1,2})\b/i.exec(title);
  if (marker) {
    const category = normalizeSetName(product.category);
    return { kind: "wave", key: `${marker[1].toLowerCase()}:${marker[2]}${category ? `@${category}` : ""}` };
  }
  return null;
}

/** True when a product is real, sellable stock right now. */
function isSellable(product) {
  if (!product || !product.sku) return false;
  if (product.status !== "active" && product.status !== "out_of_stock") return false;
  if (!Number.isInteger(Number(product.quantity)) || Number(product.quantity) < 1) return false;
  // Variation options belong to their parent's listing; parent shells hold no stock.
  if (product.parent_sku) return false;
  if (product.listing_config && product.listing_config.kind) return false;
  return true;
}

function publicImage(product) {
  if (Array.isArray(product.image_urls) && product.image_urls.length) return product.image_urls[0];
  return product.image_url || null;
}

function toItem(product) {
  return {
    sku: product.sku,
    title: product.title || product.sku,
    price: product.price != null ? Number(product.price) : null,
    quantity: Number(product.quantity),
    image_url: publicImage(product),
    set: (product.card_details && product.card_details.set) || null,
    category: product.category || null,
  };
}

/**
 * Suggest solo vs group for `product` given the tenant's other products.
 *
 * Sibling rules (all must hold stock — see isSellable):
 *   1. same card_details.set (both cards)                          → sibling
 *   2. same explicit wave/series/set marker AND same category      → sibling
 *   3. same category AND >=2 shared significant title tokens with
 *      Jaccard overlap >= 0.5 (brand + line words line up)         → sibling
 * Anything else is not a sibling. No sibling → solo.
 *
 * @param {object} product the item being listed
 * @param {object[]} pool every other product of the tenant (any status — filtered here)
 * @param {{maxSiblings?: number}} [options]
 * @returns {{mode: "solo"|"group", reason: string, siblings: object[], item: object}}
 */
function suggestGroup(product, pool, options = {}) {
  const maxSiblings = options.maxSiblings || MAX_SIBLINGS;
  const item = product && product.sku ? toItem(product) : null;
  if (!product || !product.sku) {
    return { mode: "solo", reason: "no product", siblings: [], item: null };
  }
  if (!isSellable(product)) {
    return { mode: "solo", reason: "this item has no stock on hand", siblings: [], item };
  }

  const ownKey = extractSetKey(product);
  const ownTokens = new Set(significantTokens(product.title));
  const ownCategory = normalizeSetName(product.category);

  const siblings = [];
  for (const other of pool || []) {
    if (!other || other.sku === product.sku) continue;
    if (!isSellable(other)) continue;

    let why = null;
    const otherKey = extractSetKey(other);
    if (ownKey && otherKey && ownKey.kind === otherKey.kind && ownKey.key === otherKey.key) {
      why = ownKey.kind === "set" ? `same set: ${product.card_details.set}` : `same ${ownKey.key.split(":")[0]} ${ownKey.key.split(":")[1].split("@")[0]}`;
    } else {
      const otherCategory = normalizeSetName(other.category);
      const sameCategory = ownCategory && otherCategory && ownCategory === otherCategory;
      const otherTokens = significantTokens(other.title);
      let shared = 0;
      for (const t of otherTokens) if (ownTokens.has(t)) shared += 1;
      const union = new Set([...ownTokens, ...otherTokens]).size;
      const jaccard = union ? shared / union : 0;
      if (sameCategory && shared >= 2 && jaccard >= 0.5) {
        why = `same ${product.category || "category"} line`;
      }
    }
    if (why) siblings.push({ ...toItem(other), why });
    if (siblings.length >= maxSiblings) break;
  }

  if (!siblings.length) {
    return {
      mode: "solo",
      reason: ownKey
        ? "no other in-stock item shares this set/wave right now"
        : "no other in-stock item matches this item's set or line right now",
      siblings: [],
      item,
    };
  }
  return {
    mode: "group",
    reason: `${siblings.length} other in-stock item${siblings.length > 1 ? "s" : ""} from the same ${siblings[0].why.startsWith("same set") ? "set" : "line"} — one listing covers them all`,
    siblings,
    item,
  };
}

module.exports = { suggestGroup, extractSetKey, significantTokens, normalizeSetName, isSellable, toItem };
