"use strict";
// lib/bonanzaImportCheck.js
// Read-only Bonanza import check: compares a Bonanza booth's items against eBay
// listings by title + eBay item id, and reports duplicates and missing items.
// Pure comparison logic (no credentials, no network) plus thin fetch helpers
// that degrade gracefully when Bonanza or eBay are not configured.
// Nothing here writes to Bonanza or eBay.

// Normalize a title for comparison: trim, lowercase, collapse whitespace.
function normalizeTitle(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Match key: normalized title + eBay item id.
// Returns null when either side is missing (cannot be matched on this key).
function matchKey(ebayItemId, title) {
  const id = String(ebayItemId || "").trim();
  const t = normalizeTitle(title);
  if (!id || !t) return null;
  return `${t}|${id}`;
}

// Compare Bonanza booth items against eBay listings.
// eBay items:  { itemId, title }   (itemId = eBay listing/item id)
// Bonanza items: { bonanzaId, title, ebayItemId? }
//   ebayItemId is present when the Bonanza listing was imported from eBay.
// Returns { boothCount, ebayCount, duplicates, missingFromBonanza, missingFromEbay, matched }.
// duplicates: Bonanza booth items whose (title, eBay item id) match an eBay listing.
// missingFromBonanza: eBay listings not found in the Bonanza booth.
// missingFromEbay: Bonanza booth items not found on eBay (by title + eBay item id).
function compareBoothToEbay({ ebayItems = [], bonanzaItems = [] } = {}) {
  const ebayByKey = new Map();
  for (const item of ebayItems) {
    const key = matchKey(item.itemId, item.title);
    if (key) ebayByKey.set(key, item);
  }

  const bonanzaByKey = new Map();
  for (const item of bonanzaItems) {
    const key = matchKey(item.ebayItemId, item.title);
    if (key) bonanzaByKey.set(key, item);
  }

  const duplicates = [];
  const matchedKeys = new Set();
  for (const item of bonanzaItems) {
    const key = matchKey(item.ebayItemId, item.title);
    if (key && ebayByKey.has(key)) {
      duplicates.push({ bonanza: item, ebay: ebayByKey.get(key) });
      matchedKeys.add(key);
    }
  }

  const missingFromBonanza = ebayItems.filter(
    (item) => {
      const key = matchKey(item.itemId, item.title);
      return key && !matchedKeys.has(key);
    }
  );

  const missingFromEbay = bonanzaItems.filter(
    (item) => {
      const key = matchKey(item.ebayItemId, item.title);
      return !key || !ebayByKey.has(key);
    }
  );

  return {
    boothCount: bonanzaItems.length,
    ebayCount: ebayItems.length,
    duplicates,
    matched: duplicates.length,
    missingFromBonanza,
    missingFromEbay,
  };
}

module.exports = { compareBoothToEbay, normalizeTitle, matchKey };
