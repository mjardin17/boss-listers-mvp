"use strict";

// lib/tcgplayer/catalog.js — match a card to TCGplayer's public catalog through
// the free TCGCSV mirror (tcgcsv.com, no key). Uses the repo's existing strict
// matcher (lib/cardValue/match.js): name and number must agree exactly or the
// row goes to "needs a manual match". Results are cached on disk for 7 days.

const { createTcgCsvClient } = require("../cardValue/source");
const matchLib = require("../cardValue/match");
const { readJson, writeJson } = require("./store");

const CACHE_NAME = "match-cache.json";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PRODUCT_LINES = Object.freeze({
  1: "Magic",
  2: "Yu-Gi-Oh!",
  3: "Pokemon",
  68: "One Piece",
  71: "Lorcana",
});
const GAMES = Object.freeze([
  { id: 3, label: "Pokemon" },
  { id: 1, label: "Magic" },
  { id: 2, label: "Yu-Gi-Oh!" },
  { id: 68, label: "One Piece" },
  { id: 71, label: "Lorcana" },
]);

function num(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function cacheKey(categoryId, fields) {
  return [
    categoryId,
    matchLib.normalizeName(fields.set || ""),
    matchLib.normalizeName(fields.name || fields.player || ""),
    matchLib.normalizeNumber(fields.cardNumber || ""),
  ].join("|");
}

async function loadCache() {
  const data = await readJson(CACHE_NAME, { entries: {} });
  return data && typeof data.entries === "object" ? data : { entries: {} };
}

async function saveCache(cache) {
  const keys = Object.keys(cache.entries);
  if (keys.length > 5000) {
    const cutoff = Date.now() - CACHE_TTL_MS;
    for (const key of keys) if ((cache.entries[key].at || 0) < cutoff) delete cache.entries[key];
  }
  await writeJson(CACHE_NAME, cache);
}

/**
 * deriveFieldsFromTitle(title, groups) — pull { name, set, cardNumber } out of
 * a free-text stock title using ONLY facts that are literally in the title and
 * in the fetched group (set) list. Exactly-one-set or nothing; no guessing.
 */
function deriveFieldsFromTitle(title = "", groups = []) {
  const out = { name: null, set: null, cardNumber: null };
  const numberMatch = String(title).match(/\b(\d{1,3}\s*\/\s*\d{2,4}\s*[a-z]?)\b/i);
  if (numberMatch) out.cardNumber = numberMatch[1].replace(/\s+/g, "").toLowerCase();

  const titleNorm = matchLib.normalizeName(title);
  const setHits = [];
  for (const group of groups || []) {
    const forms = matchLib.setNames(group.name || "");
    const plain = matchLib.normalizeName(String(group.name || "").replace(/\([^)]*\)|\[[^\]]*\]/g, " "));
    const stripped = matchLib.normalizeName(String(group.name || "").replace(/^[A-Z][A-Z0-9.-]{1,9}:\s*/, ""));
    if (forms.some((f) => f && titleNorm.includes(f)) || (plain && titleNorm.includes(plain)) || (stripped && titleNorm.includes(stripped))) {
      setHits.push(group);
    }
  }
  if (setHits.length === 1) out.set = setHits[0].name;

  let name = String(title);
  if (numberMatch) name = name.replace(new RegExp(numberMatch[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ");
  if (setHits.length === 1) {
    const raw = String(setHits[0].name || "");
    for (const form of [raw, ...raw.split(/\s*(?:—|–|:|\s-\s)\s*/)]) {
      if (form && form.length > 2) name = name.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), " ");
    }
  }
  name = name
    .replace(/\b(near mint|lightly played|moderately played|heavily played|damaged|nm|lp|mp|hp|dmg|ungraded|raw)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (name) out.name = name;
  return out;
}

function noMatch(reason, extra = {}) {
  return { status: "no_match", reason, ...extra };
}

/**
 * matchCard({ fields, categoryId, fetchImpl, now, useCache })
 * -> { status: "matched" | "needs_pick" | "no_match", ... }
 */
async function matchCard({ fields = {}, categoryId, fetchImpl = fetch, now = Date.now(), useCache = true, groups: knownGroups = null } = {}) {
  if (!categoryId) return noMatch("Pick which game this card is from before matching.");
  if (!fields.cardNumber) return noMatch("No card number (like 125/197) found — add the number or match this card by hand.");
  if (!fields.name) return noMatch("No card name found — match this card by hand.");
  if (!fields.set) return noMatch("No set name found — add the set or match this card by hand.");

  const key = cacheKey(categoryId, fields);
  const cache = await loadCache();
  const hit = cache.entries[key];
  if (useCache && hit && now - (hit.at || 0) < CACHE_TTL_MS) return { ...hit.result, cached: true };

  const client = createTcgCsvClient({ fetchImpl });
  const groups = Array.isArray(knownGroups) && knownGroups.length ? knownGroups : await client.getGroups(categoryId);
  const setGroups = matchLib.groupsForSet(groups, fields.set);
  if (!setGroups.length) {
    const result = noMatch("This set name does not exist in TCGplayer's catalog.");
    cache.entries[key] = { at: now, result };
    await saveCache(cache);
    return result;
  }

  const productIdsSeen = new Set();
  const candidates = [];
  let usedGroup = null;
  for (const group of setGroups.slice(0, 3)) {
    const groupId = group.groupId ?? group.id;
    const products = await client.getProducts(categoryId, groupId);
    const prices = await client.getPrices(categoryId, groupId);
    const built = matchLib.buildCandidates({ fields }, {
      categoryId,
      groups: [group],
      productsByGroup: { [String(groupId)]: products },
      pricesByGroup: { [String(groupId)]: prices },
    });
    for (const candidate of built) {
      const id = `${candidate.productId}\u0000${candidate.subTypeName}`;
      if (productIdsSeen.has(id)) continue;
      productIdsSeen.add(id);
      candidates.push({ ...candidate, group, products });
    }
    if (!usedGroup && built.length) usedGroup = group;
  }

  if (!candidates.length) {
    const result = noMatch("No TCGplayer catalog product has this exact name and number.");
    cache.entries[key] = { at: now, result };
    await saveCache(cache);
    return result;
  }

  const resolved = matchLib.resolveCandidates(candidates, fields);
  if (resolved.status !== "matched") {
    const result = {
      status: "needs_pick",
      reason: "Several printings match this card — pick the right one by hand (never guessed here).",
      choices: candidates.map((c) => ({
        productId: c.productId,
        subTypeName: c.subTypeName,
        productName: c.productName,
        marketPrice: c.marketPrice,
      })),
    };
    cache.entries[key] = { at: now, result };
    await saveCache(cache);
    return result;
  }

  const selected = resolved.selected;
  const candidate = candidates.find((c) => c.productId === selected.productId && c.subTypeName === selected.subTypeName);
  const product = (candidate && candidate.products && candidate.products.find(
    (p) => String(p.productId ?? p.id) === String(selected.productId),
  )) || null;
  const group = (candidate && candidate.group) || usedGroup;
  let rarity = "";
  if (product && Array.isArray(product.extendedData)) {
    const entry = product.extendedData.find((row) => /rarity/i.test(String(row.name || row.displayName || "")));
    const value = entry && (entry.value ?? entry.displayValue);
    if (value != null && String(value).trim()) rarity = String(value).trim();
  }

  const priceRow = await (async () => {
    try {
      const groupId = group && (group.groupId ?? group.id);
      if (groupId == null) return null;
      const prices = await client.getPrices(categoryId, groupId);
      return prices.find((row) =>
        String(row.productId ?? row.id) === String(selected.productId)
        && String(row.subTypeName || "") === String(selected.subTypeName)) || null;
    } catch {
      return null;
    }
  })();

  const result = {
    status: "matched",
    productId: selected.productId,
    subTypeName: selected.subTypeName,
    productName: selected.productName,
    setName: group ? String(group.name || "") : (fields.set || ""),
    number: matchLib.productNumber(product || {}) || String(fields.cardNumber || ""),
    rarity,
    productLine: PRODUCT_LINES[String(categoryId)] || "",
    marketPrice: num(priceRow ? priceRow.marketPrice : selected.marketPrice),
    directLow: num(priceRow && priceRow.directLowPrice),
    lowPrice: num(priceRow && priceRow.lowPrice),
    choices: [],
  };
  cache.entries[key] = { at: now, result };
  await saveCache(cache);
  return result;
}

/** One groups fetch per game, shared by derivation and matching in a request. */
async function getGroups(categoryId, fetchImpl = fetch) {
  const client = createTcgCsvClient({ fetchImpl });
  return client.getGroups(categoryId);
}

module.exports = { PRODUCT_LINES, GAMES, deriveFieldsFromTitle, matchCard, getGroups, cacheKey };
