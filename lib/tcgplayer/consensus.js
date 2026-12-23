"use strict";

// lib/tcgplayer/consensus.js — the price suggestion for a TCGplayer upload row
// comes from the same consensus layer everything else uses (gradedFinder pass 1:
// raw sources only, no credits spent). Results are cached for 7 days so a
// preview re-run does not re-hit the price sources.

const { analyzeCard, readSettings } = require("../gradedFinder");
const { makeFieldsKey } = require("./format");
const { readJson, writeJson } = require("./store");

const CACHE_NAME = "consensus-cache.json";
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

async function loadCache() {
  const data = await readJson(CACHE_NAME, { entries: {} });
  return data && typeof data.entries === "object" ? data : { entries: {} };
}

async function saveCache(cache) {
  const cutoff = Date.now() - CACHE_TTL_MS;
  for (const [key, entry] of Object.entries(cache.entries)) {
    if ((entry.at || 0) < cutoff) delete cache.entries[key];
  }
  await writeJson(CACHE_NAME, cache);
}

/**
 * rawConsensus(fields, { fetchImpl, now, useCache })
 * -> { value, confidence, excluded } — priceConsensus output for the raw card.
 * `excluded` is true when the listing guard stopped the card (Base Set 2
 * Charizard 4/130): the caller counts it and never sees a name.
 */
async function rawConsensus(fields = {}, { fetchImpl = fetch, now = Date.now(), useCache = true } = {}) {
  const key = makeFieldsKey(fields);
  const cache = await loadCache();
  const hit = cache.entries[key];
  if (useCache && hit && now - (hit.at || 0) < CACHE_TTL_MS) return { ...hit.value, cached: true };

  const analysis = await analyzeCard({
    card: { fields },
    settings: readSettings(),
    fetchImpl,
    now,
    graded: false,
  });
  const value = {
    value: analysis.raw ? analysis.raw.value : null,
    confidence: analysis.raw ? analysis.raw.confidence : "None",
    excluded: Boolean(analysis.excluded),
  };
  cache.entries[key] = { at: now, value };
  await saveCache(cache);
  return value;
}

module.exports = { rawConsensus };
