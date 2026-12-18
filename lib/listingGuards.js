// lib/listingGuards.js
// Hard blocks on what Boss Listers may list or post. Every route that puts an
// item on a marketplace, storefront or social feed calls assertListable()
// before doing anything else, so a blocked item can never be published by
// any path (live, test run, or a saved draft being pushed out later).
//
// Blocked today:
//   - Base Set 2 Charizard 4/130 (Pokemon TCG). Matched when the item text
//     names Charizard AND either the 4/130 card number or "Base Set 2".
//     Other Charizard cards are not affected.

const { z } = require("zod");

const BLOCKED_RULES = Object.freeze([
  {
    id: "base-set-2-charizard-4-130",
    label: "Base Set 2 Charizard 4/130",
    matches: (text) =>
      /charizard/.test(text) &&
      (/(^|[^0-9])0*4\s*\/\s*130(?![0-9])/.test(text) || /base\s*set\s*(2|two)(?![0-9])/.test(text)),
  },
]);

// Only human-readable fields are checked. Image URLs, photo data URLs and
// keyframes are deliberately excluded (they can be huge and would false-match).
const TEXT_FIELDS = [
  "title",
  "name",
  "sku",
  "description",
  "condition",
  "card_number",
  "cardNumber",
  "set",
  "set_name",
  "setName",
  "metadata",
  "card_metadata",
  "cardMetadata",
];

// Accept either a plain product object or the { productInfo } wrapper.
const itemSchema = z.object({}).passthrough();

function collectText(item) {
  const parsed = itemSchema.safeParse(item);
  if (!parsed.success) return "";
  const source = parsed.data;
  const parts = [];
  for (const field of TEXT_FIELDS) {
    const value = source[field];
    if (value == null) continue;
    parts.push(typeof value === "string" ? value : JSON.stringify(value));
  }
  return parts.join(" \n ").toLowerCase().replace(/\s+/g, " ");
}

/** @returns {{id: string, label: string} | null} the blocking rule, or null when listable. */
function findBlockedListing(item) {
  const text = collectText(item && item.productInfo && typeof item.productInfo === "object" ? { ...item, ...item.productInfo } : item);
  if (!text) return null;
  const rule = BLOCKED_RULES.find((r) => r.matches(text));
  return rule ? { id: rule.id, label: rule.label } : null;
}

/**
 * Throws a 403 error when the item is on the block list. The message never
 * names the blocked item, so the response cannot be used to probe the rule.
 */
function isListable(item) {
  return !findBlockedListing(item);
}

function assertListable(item) {
  const blocked = findBlockedListing(item);
  if (!blocked) return;
  const err = new Error("This item can't be listed or posted from Boss Listers.");
  err.statusCode = 403;
  err.blockedRuleId = blocked.id;
  throw err;
}

module.exports = { BLOCKED_RULES, findBlockedListing, isListable, assertListable };
