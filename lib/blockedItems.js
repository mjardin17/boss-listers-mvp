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

function cleanText(value) {
  if (typeof value === "string" || typeof value === "number") {
    return String(value).trim().replace(/\s+/g, " ");
  }
  return "";
}

function normalizedWords(value) {
  return cleanText(value).toLowerCase().replace(/[^a-z0-9/]+/g, " ").trim();
}

function compactAlnum(value) {
  return cleanText(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function normalizeCardNumber(value) {
  const raw = cleanText(value).toLowerCase().replace(/\s+/g, "");
  const match = raw.match(/#?0*(\d+)\s*\/\s*0*(\d+)/);
  return match ? `${Number(match[1])}/${Number(match[2])}` : raw.replace(/^#/, "");
}

function flattenTextParts(value, out = []) {
  if (value == null) return out;
  if (typeof value === "string" || typeof value === "number") {
    const cleaned = cleanText(value);
    if (cleaned) out.push(cleaned);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) flattenTextParts(item, out);
    return out;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value)) flattenTextParts(v, out);
  }
  return out;
}

function matchesBaseSet2CharizardText(combinedText) {
  if (!combinedText) return false;
  const lower = combinedText.toLowerCase();
  const hasCharizard = /\bcharizard\b/i.test(lower);
  if (!hasCharizard) return false;
  const hasNumber = /(?:^|[^0-9])#?0*4\s*\/\s*0*130(?:[^0-9]|$)/.test(lower);
  const hasSet = /\bbase\s*set\s*2\b|\bbaseset\s*2\b|\bbs2\b|\bbase\s*2\b/i.test(lower);
  return hasNumber && hasSet;
}

/**
 * Checks structured card fields AND free-text listing/item fields (title, description,
 * sku, aspects, item specifics, card_details, nested items) against BLOCKED_ITEMS.
 *
 * @param {object|string|null|undefined} subject
 * @returns {{ blocked: boolean, item: object|null, reason: string|null }}
 */
function checkBlockedItem(subject) {
  if (!subject) return { blocked: false, item: null, reason: null };

  if (typeof subject === "string") {
    if (matchesBaseSet2CharizardText(subject)) {
      const rule = BLOCKED_ITEMS[0];
      return {
        blocked: true,
        item: rule,
        reason: `${rule.label} is permanently blocked and cannot be listed, changed, or given a video.`,
      };
    }
    return { blocked: false, item: null, reason: null };
  }

  if (typeof subject === "object") {
    // 1. Structured card identity check (name + set + number)
    const name = normalizedWords(subject.name || subject.cardName || subject.player || subject.title);
    const set = compactAlnum(subject.set || subject.setName || subject.card_details?.set || subject.cardDetails?.set);
    const num = normalizeCardNumber(
      subject.number || subject.cardNumber || subject.card_details?.card_number || subject.cardDetails?.cardNumber
    );

    for (const rule of BLOCKED_ITEMS) {
      if (
        name.includes(normalizedWords(rule.name)) &&
        set === compactAlnum(rule.set) &&
        num === normalizeCardNumber(rule.number)
      ) {
        return {
          blocked: true,
          item: rule,
          reason: `${rule.label} is permanently blocked and cannot be listed, changed, or given a video.`,
        };
      }
    }

    // 2. Combined free-text check across all string/nested fields (title, description, aspects, specifics, SKU)
    const combined = flattenTextParts(subject).join(" | ");
    if (matchesBaseSet2CharizardText(combined)) {
      const rule = BLOCKED_ITEMS[0];
      return {
        blocked: true,
        item: rule,
        reason: `${rule.label} is permanently blocked and cannot be listed, changed, or given a video.`,
      };
    }
  }

  return { blocked: false, item: null, reason: null };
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
