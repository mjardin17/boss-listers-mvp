"use strict";

// lib/blockedItems.js
// Single source of truth for permanently blocked items that must NEVER be listed,
// changed, or given a video anywhere in BossListers.

const BLOCKED_ITEMS = Object.freeze([
  Object.freeze({
    id: "pokemon-base-set-2-charizard-4-130",
    label: "Base Set 2 Charizard 4/130",
    name: "Charizard",
    set: "Base Set 2",
    number: "4/130",
  }),
]);

const BLOCKED_RULE = BLOCKED_ITEMS[0];

function blockedResult(rule = BLOCKED_RULE) {
  return {
    blocked: true,
    item: rule,
    reason: `${rule.label} is permanently blocked and cannot be listed, changed, or given a video.`,
  };
}

function cleanText(value) {
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim().replace(/\s+/g, " ");
  }
  return "";
}

function tokenizeText(value) {
  return cleanText(value)
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCardNumber(value) {
  const raw = cleanText(value).toLowerCase().replace(/\s+/g, "");
  const slash = raw.match(/#?0*(\d+)\s*(?:\/|-|of)\s*0*(\d+)/);
  if (slash) return `${Number(slash[1])}/${Number(slash[2])}`;
  const bare = raw.match(/^#?(?:no\.?|number)?0*(\d+)$/);
  if (bare) return String(Number(bare[1]));
  return raw.replace(/^#/, "");
}

function isBaseSet2Label(value) {
  const norm = tokenizeText(value);
  if (!norm) return false;
  return /\b(?:base\s*set\s*(?:2|ii)|baseset\s*(?:2|ii)|base\s*(?:2|ii)|bs\s*(?:2|ii)|bs2|bsii)\b/.test(norm);
}

function hasCharizardWord(norm) {
  return /\bcharizard\b/.test(norm);
}

function hasVariantCharizard(norm) {
  return /\b(?:dark|shining|light|blaine'?s|lance'?s|radiant|mega|m)\s+charizard\b|\bcharizard\s+(?:ex|gx|v|vmax|vstar|lv\.?\s*x|prime|break|tag\s+team)\b/.test(
    norm
  );
}

function isNonCardProduct(norm) {
  return /\b(?:booster\s+pack|booster\s+box|empty\s+box|theme\s+deck|pack\s+wrapper|wrapper|sleeves?|binder|playmat|deck\s+box|tin|poster|sticker)\b/.test(
    norm
  );
}

function hasExplicit4Of130(norm) {
  return /(?:^|[^0-9])#?0*4\s*(?:\/|\bof\b)\s*0*130(?:[^0-9]|$)/.test(norm);
}

function hasSpaceSeparated4And130(norm) {
  return /(?:^|[^0-9])#?0*4\s+0*130(?:[^0-9]|$)/.test(norm);
}

function hasCardNumber4WithoutOtherDenominator(norm) {
  // Matches "#4", "no. 4", "number 4", or standalone "4" when not followed by "/<not-130>".
  return /(?:^|[^0-9/])(?:#|no\.?\s*|number\s+)0*4(?![0-9]|\s*\/\s*(?!0*130\b)\d+)/.test(norm);
}

function extractDifferentCardNumbers(norm) {
  const matches = [];
  const re = /(?:^|[^0-9])#?0*(\d+)\s*\/\s*0*(\d+)(?:[^0-9]|$)/g;
  let m;
  while ((m = re.exec(norm)) !== null) {
    const pair = `${Number(m[1])}/${Number(m[2])}`;
    if (pair !== "4/130") matches.push(pair);
  }
  return matches;
}

function stripNegatedOrComparisonClauses(text) {
  if (!text) return "";
  // Split by sentence/clause punctuation and ignore clauses that explicitly negate or
  // compare against Base Set 2 / 4/130 (e.g., "NOT Base Set 2 4/130", "unlike Base Set 2",
  // "companion to Base Set 2 Charizard 4/130").
  const clauses = String(text).split(/[.!?;()\n]+/);
  const kept = clauses.filter((clause) => {
    const c = tokenizeText(clause);
    if (!c) return false;
    const isNegatedOrComparative =
      /\b(?:not|isn'?t|is\s+not|aren'?t|unlike|rather\s+than|instead\s+of|better\s+than|earlier\s+print\s+than|older\s+than|different\s+from|companion\s+to|pairs?\s+(?:great\s+|well\s+)?with|next\s+to|goes\s+with)\b/.test(
        c
      ) &&
      (isBaseSet2Label(c) || hasExplicit4Of130(c));
    return !isNegatedOrComparative;
  });
  return kept.join(" . ");
}

function matchesBaseSet2CharizardText(text, { allowNoNumber = true } = {}) {
  const norm = tokenizeText(text);
  if (!norm || !hasCharizardWord(norm)) return false;

  const explicit4Of130 = hasExplicit4Of130(norm);
  const set2 = isBaseSet2Label(norm);
  const sep4Of130 = set2 && hasSpaceSeparated4And130(norm);
  const diffNums = extractDifferentCardNumbers(norm);

  // Explicit 4/130 + Charizard uniquely identifies Base Set 2 Charizard 4/130
  // (no other Pokemon set has a Charizard numbered 4/130).
  if (explicit4Of130 || sep4Of130) {
    // Unless the text is strictly talking about a different numbered card and not BS2.
    if (diffNums.length > 0 && !set2) return false;
    return true;
  }

  if (!set2) return false;
  if (diffNums.length > 0) return false;
  if (isNonCardProduct(norm) || hasVariantCharizard(norm)) return false;

  if (hasCardNumber4WithoutOtherDenominator(norm)) return true;
  return Boolean(allowNoNumber);
}

function extractAspectValue(aspects, keys) {
  if (!aspects || typeof aspects !== "object") return "";
  const lowerMap = new Map();
  for (const [k, v] of Object.entries(aspects)) {
    lowerMap.set(String(k).toLowerCase().trim(), v);
  }
  for (const key of keys) {
    const val = lowerMap.get(key);
    if (val == null) continue;
    if (Array.isArray(val)) {
      const joined = val.map(cleanText).filter(Boolean).join(" ");
      if (joined) return joined;
    } else {
      const s = cleanText(val);
      if (s) return s;
    }
  }
  return "";
}

function extractTradingSpecificsMap(itemSpecifics) {
  const list = itemSpecifics?.NameValueList;
  if (!list) return null;
  const entries = Array.isArray(list) ? list : [list];
  const map = {};
  for (const entry of entries) {
    const name = cleanText(entry?.Name);
    if (!name) continue;
    const val = Array.isArray(entry?.Value)
      ? entry.Value.map(cleanText).filter(Boolean)
      : [cleanText(entry?.Value)].filter(Boolean);
    if (val.length) map[name] = val;
  }
  return map;
}

function checkStructuredCard(obj) {
  if (!obj || typeof obj !== "object") return { matched: false, explicitOtherCard: false };

  const aspects = obj.aspects || obj.product?.aspects || extractTradingSpecificsMap(obj.ItemSpecifics) || null;
  const name = cleanText(
    obj.name ||
      obj.cardName ||
      obj.player ||
      extractAspectValue(aspects, ["card name", "character", "pokemon", "name"])
  );
  const title = cleanText(obj.title || obj.Title || obj.product?.title);
  const set = cleanText(
    obj.set ||
      obj.setName ||
      obj.card_details?.set ||
      obj.cardDetails?.set ||
      extractAspectValue(aspects, ["set", "set name", "edition"])
  );
  const numRaw = cleanText(
    obj.number ||
      obj.cardNumber ||
      obj.card_details?.card_number ||
      obj.cardDetails?.cardNumber ||
      extractAspectValue(aspects, ["card number", "number", "card #"])
  );
  const num = normalizeCardNumber(numRaw);

  const nameNorm = tokenizeText(name || title);
  const isZard = hasCharizardWord(nameNorm) && !hasVariantCharizard(nameNorm);
  const isSet2 = isBaseSet2Label(set);

  if (isZard && num === "4/130") {
    return { matched: true, explicitOtherCard: false };
  }
  if (isZard && isSet2 && (num === "4" || num === "4/130" || !num)) {
    if (!isNonCardProduct(tokenizeText(title))) {
      return { matched: true, explicitOtherCard: false };
    }
  }

  // Determine whether structured fields explicitly identify a DIFFERENT single card
  // (e.g. Base Set Charizard 4/102 or Base Set 2 Blastoise 2/130).
  const hasExplicitNon4130Num = Boolean(num && num !== "4/130" && !(isSet2 && num === "4"));
  const hasExplicitNonSet2 = Boolean(set && !isSet2);
  const hasExplicitNonCharizardName = Boolean(name && !hasCharizardWord(tokenizeText(name)));
  const explicitOtherCard = hasExplicitNon4130Num || (hasExplicitNonSet2 && Boolean(num)) || hasExplicitNonCharizardName;

  return { matched: false, explicitOtherCard };
}

function isLotLike(obj) {
  if (!obj || typeof obj !== "object") return false;
  if (Array.isArray(obj.items) && obj.items.length > 0) return true;
  if (obj.mode === "lot" || obj.mode === "choices") return true;
  const t = tokenizeText(obj.title || obj.Title || obj.product?.title || "");
  return /\b(?:lot|bundle|collection|binder|job\s+lot|set\s+of)\b/.test(t);
}

function titleExplicitlyIdentifiesOtherSingleCard(title) {
  const norm = tokenizeText(title);
  if (!norm) return false;
  if (/\b(?:lot|bundle|collection|set\s+of)\b/.test(norm)) return false;
  const diffNums = extractDifferentCardNumbers(norm);
  if (diffNums.length > 0 && !hasExplicit4Of130(norm)) return true;
  if (isNonCardProduct(norm) && !hasExplicit4Of130(norm)) return true;
  return false;
}

function checkItemObject(obj, seen) {
  if (!obj || typeof obj !== "object" || seen.has(obj)) return { blocked: false, item: null, reason: null };
  seen.add(obj);

  // 1. Check structured card fields (direct fields, card_details, eBay aspects, Trading ItemSpecifics).
  const structured = checkStructuredCard(obj);
  if (structured.matched) return blockedResult();

  // 2. Check identity fields on THIS object (title, name, sku, slug) independently and paired.
  const title = cleanText(obj.title || obj.Title || obj.product?.title);
  const sku = cleanText(obj.sku || obj.SKU);
  const slug = cleanText(obj.slug);
  const identityCandidates = [title, sku, slug, [title, sku].filter(Boolean).join(" ")].filter(Boolean);
  for (const candidate of identityCandidates) {
    if (matchesBaseSet2CharizardText(candidate, { allowNoNumber: true })) {
      return blockedResult();
    }
  }

  // 3. Check items array (e.g. group/lot listings) element by element.
  if (Array.isArray(obj.items)) {
    for (const child of obj.items) {
      const res = checkBlockedItemInternal(child, seen);
      if (res.blocked) return res;
    }
  }

  // 4. Check descriptions carefully: strip negations/comparisons, and do NOT let a
  //    description comparison block a single card whose title/structured fields clearly
  //    identify a DIFFERENT card (e.g. Base Set Charizard 4/102 or Base Set 2 Blastoise 2/130).
  const isDifferentSingleCard =
    !isLotLike(obj) && (structured.explicitOtherCard || titleExplicitlyIdentifiesOtherSingleCard(title));
  if (!isDifferentSingleCard) {
    const descriptions = [
      obj.description,
      obj.Description,
      obj.listingDescription,
      obj.itemDescription,
      obj.product?.description,
    ]
      .map(cleanText)
      .filter(Boolean);
    for (const desc of descriptions) {
      const cleaned = stripNegatedOrComparisonClauses(desc);
      if (matchesBaseSet2CharizardText(cleaned, { allowNoNumber: false })) {
        return blockedResult();
      }
      // Also catch "Includes Base Set 2 Charizard" in a lot description even without 4/130.
      if (isLotLike(obj) && matchesBaseSet2CharizardText(cleaned, { allowNoNumber: true })) {
        return blockedResult();
      }
    }
  }

  // 5. Recursively check known nested wrapper objects (without cross-merging unrelated objects).
  const wrapperKeys = [
    "callerMeta",
    "snapshot",
    "rawInventoryItem",
    "rawOffer",
    "rawTradingItem",
    "product",
    "offer",
    "item",
    "listing",
    "card",
    "card_details",
    "cardDetails",
  ];
  for (const key of wrapperKeys) {
    if (obj[key] && typeof obj[key] === "object") {
      const res = checkBlockedItemInternal(obj[key], seen);
      if (res.blocked) return res;
    }
  }

  return { blocked: false, item: null, reason: null };
}

function checkBlockedItemInternal(subject, seen) {
  if (!subject) return { blocked: false, item: null, reason: null };
  if (typeof subject === "string") {
    const cleaned = stripNegatedOrComparisonClauses(subject);
    if (matchesBaseSet2CharizardText(cleaned, { allowNoNumber: true })) {
      return blockedResult();
    }
    return { blocked: false, item: null, reason: null };
  }
  if (Array.isArray(subject)) {
    for (const entry of subject) {
      const res = checkBlockedItemInternal(entry, seen);
      if (res.blocked) return res;
    }
    return { blocked: false, item: null, reason: null };
  }
  if (typeof subject === "object") {
    return checkItemObject(subject, seen);
  }
  return { blocked: false, item: null, reason: null };
}

/**
 * Checks structured card fields, eBay aspects/ItemSpecifics, title/SKU, and non-negated
 * descriptions against BLOCKED_ITEMS without falsely blocking other Charizard cards.
 *
 * @param {object|string|null|undefined} subject
 * @returns {{ blocked: boolean, item: object|null, reason: string|null }}
 */
function checkBlockedItem(subject) {
  return checkBlockedItemInternal(subject, new Set());
}

function isBlockedItem(subject) {
  return checkBlockedItem(subject).blocked;
}

function assertNotBlockedItem(subject, actionLabel = "modify") {
  const result = checkBlockedItem(subject);
  if (result.blocked) {
    const err = new Error(result.reason || `This item is blocked and cannot be ${actionLabel}.`);
    err.code = "blocked_item";
    err.statusCode = 403;
    err.blockedItem = result.item;
    throw err;
  }
}

module.exports = {
  BLOCKED_ITEMS,
  checkBlockedItem,
  isBlockedItem,
  assertNotBlockedItem,
};
