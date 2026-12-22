// The free card catalogs. TCGdex (no key) says which cards exist and what TCGplayer's market price
// is; TCGCSV (no key) fills in a price TCGdex does not carry. Nothing here invents a number.
const { normalizeName, normalizeNumber, groupsForSet, marketPrice } = require("../cardValue/match");
const { createTcgCsvClient } = require("../cardValue/source");

const API = "https://api.tcgdex.net/v2/en";
const POKEMON_CATEGORY = 3;
const TIMEOUT_MS = 20_000;
const MAX_DETAILS = 8;
const MAX_SAME_NAME = 60;   // the most printed name in trials had 35 cards
// These sets reprint old cards with the ORIGINAL number still printed on them.
const SAME_NUMBER_REPRINT_SETS = ["cel25cc", "30th-c"];
const FINISH_NAMES = { normal: "Normal", holo: "Holofoil", reverse: "Reverse Holofoil" };
const PRICE_KEYS = { normal: "normal", holo: "holofoil", reverse: "reverse-holofoil" };
const CSV_NAMES = { normal: ["normal", "unlimited"], holo: ["holofoil", "unlimited holofoil"], reverse: ["reverse holofoil"] };

const localPart = (number) => normalizeNumber(number).split("/")[0];
const totalPart = (number) => normalizeNumber(number).split("/")[1] || null;

/** Every version TCGdex knows of one card, with TCGplayer's market price when it has one. */
function finishesOf(detail) {
  const rows = Array.isArray(detail.variants_detailed) ? detail.variants_detailed : [];
  const found = [];
  for (const row of rows) {
    if (row.size && row.size !== "standard") continue;
    const stamps = Array.isArray(row.stamp) ? row.stamp : [];
    const firstEdition = stamps.includes("1st-edition");
    const otherStamps = stamps.filter((stamp) => stamp !== "1st-edition");
    const subtype = row.subtype && row.subtype !== "unlimited" ? row.subtype : null;
    const words = [firstEdition ? "1st Edition" : null, subtype ? subtype.replace(/-/g, " ") : null,
      FINISH_NAMES[row.type] || row.type, row.foil ? `${row.foil} foil` : null, ...otherStamps.map((stamp) => `${stamp.replace(/-/g, " ")} stamp`)];
    const label = words.filter(Boolean).join(", ");
    if (!label || found.some((finish) => finish.label === label)) continue;
    const prices = row.pricing?.tcgplayer || null;
    const key = firstEdition ? `1st-edition${row.type === "holo" ? "-holofoil" : ""}` : PRICE_KEYS[row.type];
    const price = prices && key ? prices[key] : null;
    const market = Number(price?.marketPrice);
    found.push({
      label, type: row.type, firstEdition, shadowless: subtype === "shadowless", special: otherStamps.length > 0 || Boolean(row.foil) || Boolean(subtype),
      productId: Number(price?.productId || row.thirdParty?.tcgplayer) || null,
      market: Number.isFinite(market) && market > 0 ? market : null,
      source: Number.isFinite(market) && market > 0 ? "TCGplayer market price, from TCGdex" : null,
      updated: prices?.updated || null,
    });
  }
  return found;
}

function toEntry(detail) {
  return {
    id: detail.id, name: detail.name, localId: String(detail.localId), set: detail.set?.name || null, setId: detail.set?.id || null,
    total: detail.set?.cardCount?.official ?? null, rarity: detail.rarity && detail.rarity !== "None" ? detail.rarity : null,
    image: detail.image || null, finishes: finishesOf(detail),
  };
}

function createCatalog({ fetchImpl = fetch, csv = createTcgCsvClient({ fetchImpl }) } = {}) {
  const cache = new Map();
  let groups = null;

  function get(path) {
    if (!cache.has(path)) {
      const request = fetchImpl(`${API}${path}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) })
        .then(async (response) => {
          if (response.status === 404) return null;
          if (!response.ok) throw new Error(`The card catalog did not answer (${response.status}).`);
          return response.json();
        });
      cache.set(path, request);
      request.catch(() => cache.delete(path)); // a failed lookup is tried again next time
    }
    return cache.get(path);
  }

  async function details(ids, most = MAX_DETAILS) {
    const rows = await Promise.all(ids.slice(0, most).map((id) => get(`/cards/${encodeURIComponent(id)}`)));
    return rows.filter(Boolean).map(toEntry);
  }

  const setOf = (card) => card.id.slice(0, card.id.length - String(card.localId).length - 1);

  /** Every real card with this exact name. */
  async function named(name) {
    const [rows, pocket] = await Promise.all([
      get(`/cards?name=${encodeURIComponent(name)}`),
      get("/series/tcgp"), // the phone game: never a real card
    ]);
    const phoneSets = new Set((pocket?.sets || []).map((set) => set.id));
    return (Array.isArray(rows) ? rows : []).filter((card) => !phoneSets.has(setOf(card)) && normalizeName(card.name) === normalizeName(name));
  }

  /** Cards with this name, for matching by picture when the number cannot be read. */
  async function sameName(name) {
    return details((await named(name)).map((card) => card.id), MAX_SAME_NAME);
  }

  /**
   * Cards whose printed name and number fit. `reprints` are cards that would carry the very same
   * print from another set, so the print alone cannot tell them apart.
   */
  async function find({ name, number }) {
    const real = await named(name);
    const sameNumber = real.filter((card) => localPart(card.localId) === localPart(number));
    const total = totalPart(number);
    const entries = await details(sameNumber.map((card) => card.id));
    const matches = total ? entries.filter((entry) => String(entry.total) === total) : entries;
    const reprints = matches.length
      ? await details(real.filter((card) => SAME_NUMBER_REPRINT_SETS.includes(setOf(card)) && !matches.some((m) => m.id === card.id)).map((card) => card.id))
      : [];
    // Same name and number in another set, such as Charizard 4/102 and 4/130: one misread digit apart.
    const siblings = matches.length ? entries.filter((entry) => !matches.includes(entry)) : [];
    // Nothing fits exactly: offer cards with the same name and number, never fill one in.
    const near = matches.length ? [] : entries;
    return { matches, reprints, siblings, near, tooMany: sameNumber.length > MAX_DETAILS };
  }

  /** An official picture of the card, or null when neither catalog can send one right now. */
  async function picture(entry) {
    const productId = entry.finishes.find((finish) => finish.productId)?.productId;
    const urls = [entry.image ? `${entry.image}/high.webp` : null,
      productId ? `https://tcgplayer-cdn.tcgplayer.com/product/${productId}_in_1000x1000.jpg` : null];
    for (const url of urls.filter(Boolean)) {
      try {
        const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (response.ok && /^image\//.test(response.headers.get("content-type") || "")) return Buffer.from(await response.arrayBuffer());
      } catch { /* try the next picture source */ }
    }
    return null;
  }

  /** Fill prices TCGdex left empty from TCGCSV, matched by TCGplayer's own product number. */
  async function withPrices(entry) {
    const missing = entry.finishes.filter((finish) => finish.market == null && finish.productId);
    if (!missing.length || !entry.set) return entry;
    try {
      groups = groups || await csv.getGroups(POKEMON_CATEGORY);
      const rows = (await Promise.all(groupsForSet(groups, entry.set).map((group) => csv.getPrices(POKEMON_CATEGORY, group.groupId)))).flat();
      return {
        ...entry,
        finishes: entry.finishes.map((finish) => {
          if (!missing.includes(finish)) return finish;
          const names = finish.firstEdition ? ["1st edition", "1st edition holofoil"] : CSV_NAMES[finish.type] || [];
          const hits = rows.filter((row) => Number(row.productId) === finish.productId && names.includes(normalizeName(row.subTypeName)));
          const market = hits.length === 1 ? marketPrice(hits[0]) : null;
          return market == null ? finish : { ...finish, market, source: "TCGplayer market price, from TCGCSV" };
        }),
      };
    } catch {
      return entry; // no price is an honest answer; the card is still identified
    }
  }

  /** Cards by exact TCGdex IDs (used to turn picture-memory top-10 IDs into full catalog entries). */
  async function byIds(ids) {
    const clean = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))].slice(0, 10);
    return clean.length ? details(clean, 10) : [];
  }

  return { find, sameName, byIds, picture, withPrices };
}

module.exports = { createCatalog, finishesOf, toEntry, SAME_NUMBER_REPRINT_SETS };
