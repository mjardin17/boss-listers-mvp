"use strict";

const SEALED_WORDS = /\b(?:booster\s*(?:box|pack|case)|elite\s+trainer\s+box|starter\s+deck|display\s+box|collection\s+box|sealed\s+product|bundle\s+box)\b/i;

function normalizeName(value) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[’‘]/g, "'").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
function normalizeNumber(value) {
  // Deliberately textual: leading zeroes and alphanumeric suffixes such as 150a matter.
  return String(value ?? "").trim().toLowerCase();
}
function setNames(value) {
  const raw = String(value ?? "").trim();
  const forms = [raw, ...raw.split(/\s*(?:—|–|:|\s-\s)\s*/).filter(Boolean)];
  return [...new Set(forms.map(normalizeName).filter(Boolean))];
}
function groupsForSet(groups, set) {
  const names = setNames(set);
  return (groups || []).filter((group) => names.includes(normalizeName(group.name)));
}
function extendedValue(product, names) {
  const entries = Array.isArray(product?.extendedData) ? product.extendedData : [];
  const wanted = names.map(normalizeName);
  const entry = entries.find((row) => wanted.includes(normalizeName(row.name || row.displayName)));
  const value = entry?.value ?? entry?.displayValue;
  return value == null ? null : String(value).trim() || null;
}
function productNumber(product) {
  return product?.number != null ? String(product.number).trim()
    : product?.cardNumber != null ? String(product.cardNumber).trim()
      : extendedValue(product, ["Number", "Card Number", "Card #", "Collector Number", "Collector's Number"]);
}
function productNameMatches(cardName, product, collectorNumber) {
  const wanted = normalizeName(cardName);
  if (!wanted) return false;
  const names = [product?.name, product?.cleanName].filter((value) => typeof value === "string");
  const number = String(collectorNumber ?? "").trim();
  for (const name of names) {
    if (normalizeName(name) === wanted) return true;
    if (number) {
      const escaped = number.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const stripped = name.replace(new RegExp(`(?:\\s*[[(]\\s*${escaped}\\s*[)\\]]|\\s+${escaped})\\s*$`, "i"), "").trim();
      if (normalizeName(stripped) === wanted) return true;
    }
  }
  return false;
}
function isSealed(product) {
  return product?.isSealed === true || product?.sealed === true || SEALED_WORDS.test(String(product?.name || ""));
}
function marketPrice(row) {
  if (row?.marketPrice === null || row?.marketPrice === undefined || String(row.marketPrice).trim() === "") return null;
  const price = Number(row.marketPrice);
  return Number.isFinite(price) && price >= 0 ? Math.round(price * 100) / 100 : null;
}
function finishFromFields(fields = {}) {
  const hints = [fields.parallel, fields.variant, fields.edition].filter((value) => typeof value === "string" && value.trim()).map(normalizeName);
  const aliases = [
    ["reverse holofoil", /reverse\s*holo(?:foil)?/],
    ["holofoil", /^(?:holo(?:foil)?|foil|reverse\s*holo(?:foil)?)$/],
    ["1st edition", /^(?:1st|first)\s*edition$/],
    ["normal", /^(?:normal|non\s*holo|nonfoil|non\s*foil|unlimited)$/],
  ];
  for (const hint of hints) for (const [finish, pattern] of aliases) if (pattern.test(hint)) return finish;
  if (fields.reverseHolo === true) return "reverse holofoil";
  if (fields.holo === true || fields.foil === true) return "holofoil";
  if (fields.reverseHolo === false && fields.holo === false && fields.foil === false) return "normal";
  return null;
}
function subtypeMatches(hint, subtype) {
  if (!hint) return false;
  const wanted = normalizeName(hint);
  const actual = normalizeName(subtype);
  if (wanted === actual) return true;
  if (wanted === "holofoil" && actual === "holo") return true;
  if (wanted === "reverse holofoil" && actual === "reverse holo") return true;
  if (wanted === "1st edition" && /^(?:1st|first) edition$/.test(actual)) return true;
  return false;
}
function categoryForGameText(value) {
  const game = normalizeName(value);
  if (/pokemon|pokémon/.test(game)) return 3;
  if (/magic|\bmtg\b/.test(game)) return 1;
  if (/yu\s*gi\s*oh|yugioh/.test(game)) return 2;
  if (/one\s*piece/.test(game)) return 68;
  if (/lorcana/.test(game)) return 71;
  return null;
}
function unsupportedReason(card) {
  const fields = card?.fields || {};
  if (fields.graded === true || fields.gradingCompany && fields.gradingCompany !== "Ungraded" || fields.grade || fields.certificationNumber) return "No free price for graded cards";
  if (fields.sport || !categoryForGameText(fields.cardGame)) return "Sports cards have no free allowed price source";
  return null;
}
function buildCandidates(card, { categoryId, groups = [], productsByGroup = {}, pricesByGroup = {} } = {}) {
  const setGroups = groupsForSet(groups, card?.fields?.set);
  const name = card?.fields?.player || card?.fields?.name || "";
  const number = normalizeNumber(card?.fields?.cardNumber);
  if (!name || !number || !setGroups.length) return [];
  const candidates = [];
  for (const group of setGroups) {
    const groupId = group.groupId ?? group.id;
    const products = productsByGroup[String(groupId)] || [];
    const prices = pricesByGroup[String(groupId)] || [];
    for (const product of products) {
      if (isSealed(product)) continue;
      if (String(product.categoryId ?? categoryId) !== String(categoryId)) continue;
      if (String(product.groupId ?? groupId) !== String(groupId)) continue;
      if (normalizeNumber(productNumber(product)) !== number) continue;
      if (!productNameMatches(name, product, number)) continue;
      const productId = product.productId ?? product.id;
      if (productId == null) continue;
      const variants = prices.filter((price) => String(price.productId) === String(productId) && typeof price.subTypeName === "string" && price.subTypeName.trim());
      for (const priceRow of variants) candidates.push({
        productId: Number.isFinite(Number(productId)) ? Number(productId) : String(productId),
        subTypeName: String(priceRow.subTypeName),
        productName: String(product.name || product.cleanName || name),
        groupId: Number.isFinite(Number(groupId)) ? Number(groupId) : String(groupId),
        groupName: String(group.name || ""),
        marketPrice: marketPrice(priceRow),
      });
    }
  }
  const unique = new Map(candidates.map((candidate) => [`${candidate.productId}\u0000${candidate.subTypeName}`, candidate]));
  return [...unique.values()];
}
function resolveCandidates(candidates, fields = {}) {
  const choices = Array.isArray(candidates) ? candidates : [];
  if (!choices.length) return { status: "no_match", selected: null, choices: [] };
  const productIds = new Set(choices.map((choice) => String(choice.productId)));
  const finish = finishFromFields(fields);
  if (productIds.size === 1 && finish) {
    const exact = choices.filter((choice) => subtypeMatches(finish, choice.subTypeName));
    if (exact.length === 1) return { status: "matched", selected: exact[0], choices };
  }
  return { status: "needs_pick", selected: null, choices };
}

module.exports = { normalizeName, normalizeNumber, setNames, groupsForSet, productNumber, productNameMatches, isSealed, marketPrice, finishFromFields, subtypeMatches, categoryForGameText, unsupportedReason, buildCandidates, resolveCandidates };
