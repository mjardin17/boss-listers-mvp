"use strict";

const BASE_URL = "https://tcgcsv.com/tcgplayer";
const LAST_UPDATED_URL = "https://tcgcsv.com/last-updated.txt";
const USER_AGENT = "BossListers/1.0";
const MIN_INTERVAL_MS = 100;
const CATEGORY_IDS = Object.freeze({ magic: 1, yugioh: 2, pokemon: 3, onepiece: 68, lorcana: 71 });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function categoryForCard(card) {
  const fields = card?.fields || {};
  const game = String(fields.cardGame || "").normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'");
  if (/pokemon|pokémon|\bpok[eé]mon\b/.test(game)) return CATEGORY_IDS.pokemon;
  if (/magic|\bmtg\b/.test(game)) return CATEGORY_IDS.magic;
  if (/yu\s*[-’']?\s*gi\s*[-’']?\s*oh|yugioh/.test(game)) return CATEGORY_IDS.yugioh;
  if (/one\s*piece/.test(game)) return CATEGORY_IDS.onepiece;
  if (/lorcana/.test(game)) return CATEGORY_IDS.lorcana;
  return null;
}

function createTcgCsvClient({ fetchImpl = fetch, now = Date.now, sleep = delay, minIntervalMs = MIN_INTERVAL_MS } = {}) {
  let lastRequestAt = null;
  async function get(url, kind = "json") {
    const current = now();
    if (lastRequestAt != null) {
      const remaining = minIntervalMs - (current - lastRequestAt);
      if (remaining > 0) await sleep(remaining);
    }
    lastRequestAt = now();
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { "User-Agent": USER_AGENT, Accept: kind === "text" ? "text/plain" : "application/json" },
      signal: AbortSignal.timeout(20000),
    });
    if (!response?.ok) throw new Error(`TCGCSV request failed (${response?.status || "network"}).`);
    if (kind === "text") return String(await response.text()).trim();
    const data = await response.json();
    if (!data || typeof data !== "object") throw new Error("TCGCSV returned an invalid response.");
    return Array.isArray(data) ? data : Array.isArray(data.results) ? data.results : [];
  }
  return {
    getLastUpdated: () => get(LAST_UPDATED_URL, "text"),
    getGroups: (categoryId) => get(`${BASE_URL}/${encodeURIComponent(categoryId)}/groups`),
    getProducts: (categoryId, groupId) => get(`${BASE_URL}/${encodeURIComponent(categoryId)}/${encodeURIComponent(groupId)}/products`),
    getPrices: (categoryId, groupId) => get(`${BASE_URL}/${encodeURIComponent(categoryId)}/${encodeURIComponent(groupId)}/prices`),
  };
}

module.exports = { BASE_URL, LAST_UPDATED_URL, USER_AGENT, MIN_INTERVAL_MS, CATEGORY_IDS, categoryForCard, createTcgCsvClient };
