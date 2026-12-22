// lib/priceSources/index.js
// Source registry for the price consensus layer. Sources are plugins (see
// pluginShape.js); the finder iterates this registry and never imports a
// source by name, so adding a source is a one-file plugin.
//
// Defaults: commercial-safe sources on, optional/non-commercial sources OFF.
// Joshua flips optional sources on in settings after reading their terms.

const fs = require("node:fs");
const path = require("node:path");
const { offResult, unavailableResult, priceResult, parseUSD } = require("./pluginShape");
const { soldCompsGrade } = require("../intake/soldComps");
const { readCachedGrade, writeCachedGrade, DEFAULT_REFRESH_AGE_MS } = require("../intake/soldCompsCache");

const { createTcgCsvClient } = require("../cardValue/source");
const { groupsForSet, productNameMatches, productNumber, marketPrice: csvMarketPrice } = require("../cardValue/match");

function cardId(fields) {
  return String(fields.cardId || `${String(fields.set || "")}-${String(fields.cardNumber || "")}`).toLowerCase();
}

function norm(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// SoldComps.io — completed eBay sales, graded slots (PSA 10 / 9 / 8).
// Commercial use allowed on the free tier; attribution required.
// ---------------------------------------------------------------------------
function soldCompsPlugin() {
  return {
    name: "soldcomps",
    label: "SoldComps.io completed sales",
    kind: "graded",
    terms: {
      commercialUse: true,
      automatedReading: true,
      attribution: '<a href="https://www.soldcomps.io/">Sold data by SoldComps.io</a>',
      note: "Free tier: 2,000 credits/month (~21 per graded lookup). Commercial use allowed. Attribution required.",
    },
    weight: 3,
    enabled: Boolean(process.env.SOLDCOMPS_API_KEY),
    async fetch({ fields, slot, fetchImpl, settings }) {
      if (!process.env.SOLDCOMPS_API_KEY) {
        return offResult("SoldComps.io is off: SOLDCOMPS_API_KEY is not configured. Joshua types the key himself.");
      }
      const [grader, grade] = String(slot).split(" ");
      if (!grader || !grade) return unavailableResult(`Slot ${slot} is not a graded slot.`);
      const id = cardId(fields);
      const cached = readCachedGrade({ cardId: id, grader, grade, maxAgeMs: (settings && settings.soldcompsCacheDays ? Number(settings.soldcompsCacheDays) : 30) * 86400000 || DEFAULT_REFRESH_AGE_MS });
      if (cached.hit && !cached.stale) {
        const result = cached.result;
        return {
          ...result,
          status: "price_available",
          explanation: `Cached ${cached.ageDays} day${cached.ageDays === 1 ? "" : "s"} old — price from ${cached.fetchedAt.slice(0, 10)}. No credits spent.`,
          creditsCharged: 0,
        };
      }
      let result;
      try {
        result = await soldCompsGrade({
          fields: { set: fields.set, cardNumber: fields.cardNumber, name: fields.name },
          grader,
          grade,
          fetchImpl,
        });
      } catch (error) {
        return unavailableResult(`SoldComps lookup failed: ${String(error && error.message ? error.message : error).slice(0, 180)}`);
      }
      if (result.status !== "price_available") {
        return { ...result, creditsCharged: result.credits_charged || null };
      }
      writeCachedGrade({
        cardId: id, grader, grade,
        result: { value: result.market, date: result.newest_sale || null, salesCount: result.count },
        fetchedAt: result.newest_sale || new Date().toISOString(),
        creditsCharged: result.credits_charged || null,
      });
      return priceResult(result.market, {
        date: result.newest_sale || null,
        salesCount: result.count,
        windowDays: result.window_days || 90,
        explanation: `${result.count} completed sale${result.count !== 1 ? "s" : ""} in the last 90 days via SoldComps.io (median of all matching sales; junk sales excluded).${result.credits_charged != null ? ` ${result.credits_charged} credits.` : ""}`,
        creditsCharged: result.credits_charged || null,
      });
    },
  };
}

// ---------------------------------------------------------------------------
// TCGdex — raw market price, exact variant (holo / reverse holo / normal).
// Free, no key, ~1,000 requests/day. Market data, not a sale ledger.
// ---------------------------------------------------------------------------
function tcgdexPlugin() {
  return {
    name: "tcgdex",
    label: "TCGdex raw market price",
    kind: "raw",
    terms: {
      commercialUse: true,
      automatedReading: true,
      attribution: "TCGdex (api.tcgdex.net)",
      note: "Free, no key. Variant-keyed prices: we never price across foil variants.",
    },
    weight: 2,
    enabled: true,
    async fetch({ fields, slot, fetchImpl }) {
      if (slot !== "raw") return unavailableResult("TCGdex supplies raw prices only.");
      const id = fields.tcgdexId || `${String(fields.set || "")}-${String(fields.cardNumber || "")}`;
      const variant = String(fields.variant || "").toLowerCase();
      const variantKey = /reverse\s*holo/.test(variant) || fields.reverseHolo === true ? "reverseHolofoil"
        : /(^|\b)holo(?!.*reverse)/.test(variant) || fields.holo === true ? "holofoil"
          : /normal|non[- ]?holo/.test(variant) || fields.normal === true ? "normal" : null;
      if (!variantKey) {
        return unavailableResult("TCGdex raw price needs the confirmed variant (normal / holo / reverse holo).");
      }
      try {
        const response = await fetchImpl(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) return unavailableResult(`TCGdex returned HTTP ${response.status}.`);
        const data = await response.json();
        const market = Number(data && data.pricing && data.pricing.tcgplayer && data.pricing.tcgplayer[variantKey] && data.pricing.tcgplayer[variantKey].marketPrice);
        if (!Number.isFinite(market) || market <= 0) return unavailableResult("TCGdex has no raw price for this variant.");
        return priceResult(market, {
          date: new Date().toISOString(),
          explanation: `TCGdex TCGplayer ${variantKey.replace(/([A-Z])/, " $1").trim()} market price for ${fields.name || id} — guide/market data, not a completed sale.`,
        });
      } catch (error) {
        return unavailableResult(`TCGdex lookup unavailable: ${String(error && error.message ? error.message : error).slice(0, 180)}`);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// TCGCSV — free daily TCGplayer mirror (Pokemon categoryId 3). Raw prices.
// No key. Group → product → price lookups; best effort.
// ---------------------------------------------------------------------------
function tcgcsvPlugin() {
  return {
    name: "tcgcsv",
    label: "TCGCSV / TCGplayer market price",
    kind: "raw",
    terms: {
      commercialUse: true,
      automatedReading: true,
      attribution: "TCGCSV (tcgcsv.com)",
      note: "Free daily mirror of TCGplayer data (Pokemon category 3). Check current terms before enabling at scale.",
    },
    weight: 2,
    enabled: true,
    async fetch({ fields, slot, fetchImpl }) {
      if (slot !== "raw") return unavailableResult("TCGCSV supplies raw prices only.");
      if (!fields.set || !fields.cardNumber) return unavailableResult("TCGCSV needs a confirmed set and card number.");
      const client = createTcgCsvClient({ fetchImpl });
      try {
        const groups = await client.getGroups(3);
        const group = (groups || []).find((g) => groupsForSet([g], fields.set).length === 1) || (groups || []).find((g) => norm(g.name).includes(norm(fields.set).split(" ")[0]));
        if (!group) return unavailableResult("TCGCSV: no group matches this set.");
        const products = await client.getProducts(3, group.id);
        const product = (products || []).find((p) => productNameMatches(fields.name || fields.cardNumber, p) && numbersMatchUsed(fields.cardNumber, p));
        if (!product) return unavailableResult("TCGCSV: no product matches this card number.");
        const prices = await client.getPrices(3, group.id);
        const priceRow = (prices || []).find((row) => String(row.productId || row.product_id || row.id) === String(product.id));
        const market = csvMarketPrice(priceRow);
        if (market == null) return unavailableResult("TCGCSV has no market price for this product.");
        return priceResult(market, {
          date: priceRow.updated || priceRow.date || new Date().toISOString(),
          explanation: `TCGCSV TCGplayer market price (daily mirror) for ${fields.name || fields.cardNumber} — market data, not a completed sale.`,
        });
      } catch (error) {
        return unavailableResult(`TCGCSV lookup unavailable: ${String(error && error.message ? error.message : error).slice(0, 180)}`);
      }
    },
  };
}

function numbersMatchUsed(wanted, product) {
  const actual = productNumber(product);
  if (!wanted || !actual) return false;
  if (wanted === actual) return true;
  return !wanted.includes("/") && actual.split("/")[0] === wanted;
}

// ---------------------------------------------------------------------------
// Own sold orders — Joshua's own eBay sales, parsed for grader/grade from
// titles/SKUs. Permanent local archive (OWN_SALES_ARCHIVE). Most trusted.
// ---------------------------------------------------------------------------
function ownSalesPlugin() {
  return {
    name: "ownSales",
    label: "Your own eBay sold orders",
    kind: "both",
    terms: {
      commercialUse: true,
      automatedReading: true,
      attribution: "Your own eBay sold order history (local archive)",
      note: "Permanent local archive of your sold orders. Free, no limit, complies with eBay since it is your own data.",
    },
    weight: 3,
    enabled: true,
    async fetch({ fields, slot, fetchImpl, settings, now = Date.now() }) {
      const archivePath = settings && settings.ownSalesArchive ? String(settings.ownSalesArchive) : process.env.OWN_SALES_ARCHIVE;
      let sales;
      try {
        if (!archivePath || !fs.existsSync(archivePath)) return unavailableResult("Own sales archive not connected. Add OWN_SALES_ARCHIVE (a JSON array of your sold orders) to use your own sales as a price source.");
        sales = JSON.parse(fs.readFileSync(archivePath, "utf8"));
      } catch (error) {
        return unavailableResult(`Could not read own sales archive: ${String(error.message).slice(0, 180)}`);
      }
      if (!Array.isArray(sales)) return unavailableResult("Own sales archive must be a JSON array of sale records.");
      const windowMs = 90 * 86400000;
      const targetSlot = String(slot).toLowerCase();
      const matched = [];
      for (const sale of sales) {
        const title = String(sale.title || sale.item_title || sale.itemTitle || "").trim();
        const sku = String(sale.sku || sale.item_sku || "").trim();
        const price = parseUSD(sale.price || sale.sold_price || sale.totalPrice);
        const soldAt = sale.sold_at || sale.soldAt || sale.createdAt || sale.orderDate;
        const soldMs = soldAt ? new Date(soldAt).getTime() : 0;
        if (!title || !price || !Number.isFinite(soldMs) || now - soldMs > windowMs) continue;
        const text = `${title} ${sku}`;
        const parsedGrade = parseGraderGrade(text);
        const slotLabel = parsedGrade ? `${parsedGrade.grader} ${parsedGrade.grade}` : "raw";
        if (slotLabel.toLowerCase() !== targetSlot) continue;
        if (!cardMatchesTitle(fields, title)) continue;
        matched.push({ price, soldAt: new Date(soldMs).toISOString() });
      }
      matched.sort((a, b) => new Date(b.soldAt) - new Date(a.soldAt));
      if (matched.length < 3) {
        return unavailableResult(`Your own sales: ${matched.length} matching sale${matched.length !== 1 ? "s" : ""} in the last 90 days (need 3+).`);
      }
      const prices = matched.map((m) => m.price).sort((a, b) => a - b);
      const median = prices.length % 2 ? prices[Math.floor(prices.length / 2)] : (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2;
      return priceResult(Math.round(median * 100) / 100, {
        date: matched[0].soldAt,
        salesCount: matched.length,
        windowDays: 90,
        explanation: `${matched.length} of your own completed eBay sales in the last 90 days (median of sold titles/SKUs parsed locally — verify the match).`,
      });
    },
  };
}

const GRADER_RE = /\b(psa|bgs|cgc|sgc)\s*([1-9]\.?[0-9]?)\b/i;
function parseGraderGrade(text) {
  const m = text.match(GRADER_RE);
  if (!m) return null;
  let grade = String(m[2]).replace(".", "").trim();
  if (grade === "10") grade = "10";
  else if (grade === "9" || grade === "9.0") grade = "9";
  else if (grade === "8" || grade === "8.0") grade = "8";
  else return null;
  return { grader: String(m[1]).toUpperCase(), grade };
}

function cardMatchesTitle(fields, title) {
  const t = norm(title);
  const numberOk = !fields.cardNumber || t.includes(norm(fields.cardNumber).replace(/\s/g, "")) || t.includes(String(fields.cardNumber).replace(/\//g, ""));
  const nameOk = !fields.name || norm(fields.name).split(" ").filter((w) => w.length > 2).every((w) => t.includes(w));
  const setOk = !fields.set || norm(fields.set).split(" ").filter((w) => w.length > 2).some((w) => t.includes(w));
  return numberOk && nameOk && setOk;
}

// ---------------------------------------------------------------------------
// pokemontcg.io — ids/metadata (1,000 requests/day, no key). Prices were
// removed from this API, so it contributes metadata only here.
// ---------------------------------------------------------------------------
function pokemonTcgIoPlugin() {
  return {
    name: "pokemonTcgIo",
    label: "pokemontcg.io",
    kind: "raw",
    terms: {
      commercialUse: true,
      automatedReading: true,
      attribution: "pokemontcg.io",
      note: "1,000 requests/day, no key. Used for set/release/rarity metadata; this API no longer publishes card prices.",
    },
    weight: 1,
    enabled: true,
    async fetch({ fields, slot, fetchImpl }) {
      if (slot !== "raw") return unavailableResult("pokemontcg.io contributes raw-card metadata only.");
      const id = fields.pokemonTcgIoId || fields.cardId;
      if (!id) return unavailableResult("pokemontcg.io needs a card id.");
      try {
        const response = await fetchImpl(`https://api.pokemontcg.io/v2/cards/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) return unavailableResult(`pokemontcg.io returned HTTP ${response.status}.`);
        const data = await response.json();
        const tcgplayer = data && data.tcgplayer && data.tcgplayer.prices;
        const market = tcgplayer && (tcgplayer.normal?.market ?? tcgplayer.holofoil?.market ?? tcgplayer.reverseHolofoil?.market);
        if (market != null) return priceResult(Number(market), { date: new Date().toISOString(), explanation: "pokemontcg.io TCGplayer market price." });
        return unavailableResult("pokemontcg.io has no price for this card (ids/metadata only — not a price source).");
      } catch (error) {
        return unavailableResult(`pokemontcg.io lookup unavailable: ${String(error && error.message ? error.message : error).slice(0, 180)}`);
      }
    },
    async fetchMeta({ fields, fetchImpl }) {
      const id = fields.pokemonTcgIoId || fields.cardId;
      if (!id) return null;
      try {
        const response = await fetchImpl(`https://api.pokemontcg.io/v2/cards/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) return null;
        const data = await response.json();
        return { set: data.set?.name || null, releaseDate: data.set?.releaseDate || null, rarity: data.rarity || null };
      } catch {
        return null;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// PSA price guide — no public API for automated reading. Skipped by design.
// ---------------------------------------------------------------------------
function psaPriceGuidePlugin() {
  return {
    name: "psaPriceGuide",
    label: "PSA price guide (guide values)",
    kind: "graded",
    terms: {
      commercialUse: false,
      automatedReading: false,
      attribution: "PSA price guide (psacard.com)",
      note: "PSA's price guide is a web interface with no public API for automated reading, and its terms do not cover automated redistribution. Skipped — never mixed into sold medians. Enter guide values manually if you want them.",
    },
    weight: 0.5,
    enabled: false,
    async fetch() {
      return offResult("PSA price guide: skipped. No public API for automated reading, and automated scraping is not permitted. Not mixed into sold-median consensus.");
    },
  };
}

// ---------------------------------------------------------------------------
// Optional non-commercial sources — OFF by default, terms shown in settings.
// PokemonPriceTracker, CardTrack, JustTCG, CompsAPI are non-commercial on
// their free tiers: never enabled silently, Joshua decides.
// ---------------------------------------------------------------------------
function optionalNonCommercialPlugins() {
  return [
    {
      name: "pokemonPriceTracker",
      label: "PokemonPriceTracker",
      kind: "graded",
      terms: {
        commercialUse: false,
        automatedReading: true,
        attribution: "PokemonPriceTracker",
        note: "Free tier: 100 credits/day — NON-COMMERCIAL. Off by default; Joshua must opt in after reading the terms.",
      },
      weight: 1,
      enabled: false,
      async fetch() { return offResult("PokemonPriceTracker is off: free tier is non-commercial. Enable only if you accept the terms in settings."); },
    },
    {
      name: "cardTrack",
      label: "CardTrack",
      kind: "graded",
      terms: {
        commercialUse: false,
        automatedReading: true,
        attribution: "CardTrack",
        note: "Free tier: 1,000/month — NON-COMMERCIAL. Off by default.",
      },
      weight: 1,
      enabled: false,
      async fetch() { return offResult("CardTrack is off: free tier is non-commercial. Enable only if you accept the terms in settings."); },
    },
    {
      name: "justTcg",
      label: "JustTCG",
      kind: "graded",
      terms: {
        commercialUse: false,
        automatedReading: true,
        attribution: "JustTCG",
        note: "Free tier: 100/day — NON-COMMERCIAL. Off by default.",
      },
      weight: 1,
      enabled: false,
      async fetch() { return offResult("JustTCG is off: free tier is non-commercial. Enable only if you accept the terms in settings."); },
    },
    {
      name: "compsAPI",
      label: "CompsAPI",
      kind: "graded",
      terms: {
        commercialUse: false,
        automatedReading: true,
        attribution: "CompsAPI",
        note: "Free tier: 100/month — NON-COMMERCIAL. Off by default.",
      },
      weight: 1,
      enabled: false,
      async fetch() { return offResult("CompsAPI is off: free tier is non-commercial. Enable only if you accept the terms in settings."); },
    },
  ];
}

const PLUGINS = [
  soldCompsPlugin(),
  tcgdexPlugin(),
  tcgcsvPlugin(),
  ownSalesPlugin(),
  pokemonTcgIoPlugin(),
  psaPriceGuidePlugin(),
  ...optionalNonCommercialPlugins(),
];

function getPlugins({ kind, enabledOnly = false } = {}) {
  let list = PLUGINS;
  if (kind) list = list.filter((p) => p.kind === kind || p.kind === "both");
  if (enabledOnly) list = list.filter((p) => p.enabled);
  return list;
}

function pluginByName(name) {
  return PLUGINS.find((p) => p.name === name) || null;
}

module.exports = { PLUGINS, getPlugins, pluginByName, cardId };
