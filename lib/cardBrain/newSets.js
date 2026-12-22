"use strict";

// Part 7: NEW SETS.
// Once a week, looks for new English Pokemon sets in the free catalogs (TCGdex, excluding the
// phone game `tcgp`) and lists them with their estimated download size waiting for owner's yes.
// NEVER downloads card pictures automatically.

const { buildSetupCommand } = require("./pictureMemory");

const TCGDEX_API = "https://api.tcgdex.net/v2/en";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EST_BYTES_PER_CARD_SMALL = 20 * 1024; // ~20 KB per small WebP card picture + vector
const TIMEOUT_MS = 20_000;

function shouldCheckNewSets(lastCheckedAt, nowMs = Date.now()) {
  if (!lastCheckedAt) return true;
  const ts = Date.parse(lastCheckedAt);
  if (!Number.isFinite(ts)) return true;
  return nowMs - ts >= WEEK_MS;
}

/**
 * Compares live free catalog sets against locally known set IDs and lists any new sets
 * with their estimated download size for the owner's approval. Never downloads images.
 */
async function checkForNewSets({
  knownSetIds = [],
  fetchImpl = fetch,
  now = new Date(),
} = {}) {
  const known = new Set((Array.isArray(knownSetIds) ? knownSetIds : []).map((s) => String(s)));

  const getJson = async (url) => {
    const res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Catalog check failed (HTTP ${res.status}).`);
    return res.json();
  };

  const [allSets, pocket] = await Promise.all([
    getJson(`${TCGDEX_API}/sets`),
    getJson(`${TCGDEX_API}/series/tcgp`).catch(() => ({ sets: [] })),
  ]);

  const phoneSets = new Set((Array.isArray(pocket?.sets) ? pocket.sets : []).map((s) => String(s.id)));
  const realSets = (Array.isArray(allSets) ? allSets : []).filter((s) => s && s.id && !phoneSets.has(String(s.id)));

  const newSets = realSets
    .filter((s) => !known.has(String(s.id)))
    .map((s) => {
      const cardCount = Number(s.cardCount?.total ?? s.cardCount?.official ?? 0) || 0;
      const estimatedBytes = cardCount * EST_BYTES_PER_CARD_SMALL;
      return {
        id: String(s.id),
        name: String(s.name || s.id),
        cardCount,
        estimatedBytes,
        estimatedMB: Math.round((estimatedBytes / (1024 * 1024)) * 10) / 10,
        releaseDate: s.releaseDate || null,
        approved: false,
      };
    });

  const totalNewCards = newSets.reduce((sum, s) => sum + s.cardCount, 0);
  const totalEstimatedBytes = newSets.reduce((sum, s) => sum + s.estimatedBytes, 0);
  const totalEstimatedMB = Math.round((totalEstimatedBytes / (1024 * 1024)) * 10) / 10;

  return {
    ok: true,
    checkedAt: now.toISOString(),
    cadenceDays: 7,
    catalogTotalSets: realSets.length,
    knownSetCount: known.size,
    newSets,
    totalNewCards,
    totalEstimatedBytes,
    totalEstimatedMB,
    waitingForOwnerYes: newSets.length > 0,
    approveCommand: newSets.length
      ? buildSetupCommand({ deleteImages: true, onlySets: newSets.map((s) => s.id) })
      : null,
  };
}

module.exports = {
  WEEK_MS,
  EST_BYTES_PER_CARD_SMALL,
  shouldCheckNewSets,
  checkForNewSets,
};
