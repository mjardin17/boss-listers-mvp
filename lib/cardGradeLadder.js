// lib/cardGradeLadder.js
// PSA 10, PSA 9, PSA 8, and raw prices for one identified Pokémon card.
// Each number comes from a real source and is labeled with that source and
// whether it is a sold price, an asking price, or a market guide.
// A source that is off, unmatched, or unreachable is labeled unavailable.
// Nothing here fills a gap with a guessed number or with a different grade.

const { getCardGradeLadder } = require("./cardPricing");
const { listingMatchesIdentity, searchActiveListings, usablePrice } = require("./cardPricingEbay");

const GRADES = [
  { id: "psa10", label: "PSA 10", graded: true, company: "PSA", grade: "10" },
  { id: "psa9", label: "PSA 9", graded: true, company: "PSA", grade: "9" },
  { id: "psa8", label: "PSA 8", graded: true, company: "PSA", grade: "8" },
  { id: "raw", label: "Raw (ungraded)", graded: false, company: null, grade: null },
];

const POKEMON_API = "https://api.pokemontcg.io/v2/cards";

function quote(id, source, kind, amount, currency, note) {
  const number = Number(amount);
  const usable = kind !== "unavailable" && Number.isFinite(number) && number > 0;
  return {
    id,
    source,
    kind: usable ? kind : "unavailable",
    amount: usable ? Math.round(number * 100) / 100 : null,
    currency: usable ? currency || "USD" : null,
    note,
  };
}

function unavailable(id, source, note, currency = null) {
  return { id, source, kind: "unavailable", amount: null, currency, note };
}

function median(values) {
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

function fieldsForGrade(fields, grade) {
  if (!grade.graded) return { ...fields, graded: false, gradingCompany: null, grade: null };
  return { ...fields, graded: true, gradingCompany: grade.company, grade: grade.grade };
}

/** Bucket one eBay search into the four grades. Asking prices only. */
function ebayQuotesFromListings(listings, fields, error) {
  if (error) return GRADES.map((grade) => unavailable(grade.id, "eBay", error));
  const rows = Array.isArray(listings) ? listings : [];
  return GRADES.map((grade) => {
    const wanted = fieldsForGrade(fields, grade);
    const matches = rows.filter((listing) => listingMatchesIdentity(wanted, listing));
    const prices = matches.map((listing) => usablePrice(listing)).filter((n) => n != null).sort((a, b) => a - b);
    if (!prices.length) {
      const note = matches.length
        ? "Matching eBay listings had no fixed asking price. No price was guessed. eBay's free API does not return sold prices."
        : "No live eBay listing matched this card at this grade. No price was guessed. eBay's free API does not return sold prices.";
      return unavailable(grade.id, "eBay", note);
    }
    const amount = Math.round(median(prices) * 100) / 100;
    return quote(grade.id, "eBay", "asking", amount, "USD", `Median asking price from ${prices.length} live eBay listing(s). This is not a sold price.`);
  });
}

function numberKey(value) {
  const head = String(value || "").trim().toLowerCase().split("/")[0];
  const cleaned = head.replace(/[^a-z0-9]/g, "").replace(/^0+/, "");
  return cleaned;
}

function words(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function pokemonMatches(card, fields) {
  if (!card || typeof card !== "object") return false;
  if (fields.cardNumber && numberKey(card.number) !== numberKey(fields.cardNumber)) return false;
  if (fields.player && words(card.name) !== words(fields.player)) return false;
  if (fields.set) {
    const setName = words(card.set && card.set.name);
    const tokens = words(fields.set).split(" ").filter((word) => word.length >= 3);
    if (!tokens.length || !tokens.every((token) => setName.split(" ").includes(token))) return false;
  }
  if (fields.cardNumber) return true;
  return Boolean(fields.player && fields.set);
}

function finishKey(fields) {
  const edition = String(fields.edition || "").toLowerCase();
  if (edition.includes("1st") && fields.holo === true) return "1stEditionHolofoil";
  if (fields.reverseHolo === true && fields.holo !== true) return "reverseHolofoil";
  if (fields.holo === true) return "holofoil";
  if (fields.holo === false && fields.reverseHolo !== true) return "normal";
  return null;
}

const FINISH_LABEL = {
  holofoil: "holofoil",
  reverseHolofoil: "reverse holofoil",
  normal: "non-holo",
  "1stEditionHolofoil": "1st edition holofoil",
};

/** Raw prices from one Pokémon TCG API card. Graded rows stay empty on purpose. */
function tcgQuotesFromCards(cards, fields, error) {
  const gradedNote = "The public Pokémon TCG API publishes raw TCGplayer and Cardmarket prices only. No PSA 10, PSA 9, or PSA 8 price was available, and none was guessed.";
  const graded = ["psa10", "psa9", "psa8"].flatMap((id) => [
    unavailable(id, "TCGplayer", gradedNote),
    unavailable(id, "Cardmarket", gradedNote),
  ]);
  if (error) {
    return [
      ...graded,
      unavailable("raw", "TCGplayer", error),
      unavailable("raw", "Cardmarket", error),
    ];
  }
  const matches = (Array.isArray(cards) ? cards : []).filter((card) => pokemonMatches(card, fields));
  if (matches.length !== 1) {
    const note = matches.length > 1
      ? "More than one Pokémon card matched this name, set, and number. No TCGplayer or Cardmarket price was chosen."
      : "No Pokémon TCG API card matched this name, set, and number. No TCGplayer or Cardmarket price was fetched.";
    return [...graded, unavailable("raw", "TCGplayer", note), unavailable("raw", "Cardmarket", note)];
  }
  const card = matches[0];
  const finish = finishKey(fields);
  const raw = [];
  if (!finish) {
    raw.push(unavailable("raw", "TCGplayer", "Holo finish was not confirmed, so a TCGplayer price was not chosen."));
    raw.push(unavailable("raw", "Cardmarket", "Holo finish was not confirmed, so a Cardmarket price was not chosen."));
  } else {
    const bucket = card.tcgplayer && card.tcgplayer.prices ? card.tcgplayer.prices[finish] : null;
    const label = FINISH_LABEL[finish] || finish;
    if (!bucket || (!(Number(bucket.market) > 0) && !(Number(bucket.low) > 0))) {
      raw.push(unavailable("raw", "TCGplayer", `The matched card has no TCGplayer ${label} price. No other finish was substituted.`));
    } else {
      if (Number(bucket.market) > 0) {
        raw.push(quote("raw", "TCGplayer", "sold", bucket.market, "USD", `TCGplayer market price for a raw ${label} copy, from recent sales via the Pokémon TCG API.`));
      }
      if (Number(bucket.low) > 0) {
        raw.push(quote("raw", "TCGplayer", "asking", bucket.low, "USD", `Lowest current TCGplayer listing for a raw ${label} copy, via the Pokémon TCG API.`));
      }
    }
    const market = card.cardmarket && card.cardmarket.prices ? card.cardmarket.prices : null;
    if (finish === "reverseHolofoil") {
      if (market && Number(market.reverseHoloSell) > 0) {
        raw.push(quote("raw", "Cardmarket", "sold", market.reverseHoloSell, "EUR", "Cardmarket average sell price for a raw reverse holo, in euros, via the Pokémon TCG API."));
      } else {
        raw.push(unavailable("raw", "Cardmarket", "Cardmarket has no reverse-holo sell price for this card. The regular sell price was not used in its place."));
      }
      if (market && Number(market.reverseHoloLow) > 0) {
        raw.push(quote("raw", "Cardmarket", "asking", market.reverseHoloLow, "EUR", "Cardmarket lowest listing for a raw reverse holo, in euros, via the Pokémon TCG API."));
      }
    } else if (finish === "normal") {
      if (market && Number(market.averageSellPrice) > 0) {
        raw.push(quote("raw", "Cardmarket", "sold", market.averageSellPrice, "EUR", "Cardmarket average sell price for a raw non-holo copy, in euros, via the Pokémon TCG API."));
      } else {
        raw.push(unavailable("raw", "Cardmarket", "Cardmarket has no average sell price for this card."));
      }
      if (market && Number(market.lowPrice) > 0) {
        raw.push(quote("raw", "Cardmarket", "asking", market.lowPrice, "EUR", "Cardmarket lowest listing for a raw non-holo copy, in euros, via the Pokémon TCG API."));
      }
    } else {
      raw.push(unavailable("raw", "Cardmarket", "Cardmarket's public prices are not labeled holofoil, so no holofoil price was taken. No price was guessed."));
    }
  }
  return [
    ...graded,
    ...raw,
    { id: "raw", source: "catalog", kind: "unavailable", amount: null, currency: null, note: `Matched ${card.name || "card"} ${card.number || ""} from ${card.set && card.set.name ? card.set.name : "the Pokémon TCG API"}.${card.rarity ? ` Catalog rarity: ${card.rarity}.` : ""}`.replace(/\s+/g, " ").trim(), catalog: true, rarity: card.rarity || null },
  ];
}

function point130Quotes() {
  return GRADES.map((grade) => unavailable(
    grade.id,
    "130point",
    "130point does not offer a public price API, so sold comps were not fetched. No price was guessed.",
  ));
}

function blockedLadder(note) {
  const quotes = ["PriceCharting", "eBay", "TCGplayer", "Cardmarket", "130point"].flatMap((source) =>
    GRADES.map((grade) => unavailable(grade.id, source, note)),
  );
  return assemble(quotes, [note], null);
}

function assemble(quotes, notes, catalog) {
  return {
    grades: GRADES.map((grade) => ({
      id: grade.id,
      label: grade.label,
      quotes: quotes.filter((row) => row.id === grade.id && row.source !== "catalog"),
    })),
    notes,
    catalog,
    fetchedAt: new Date().toISOString(),
  };
}

async function fetchPokemonCards(fields, fetchImpl) {
  const parts = [];
  if (fields.player) parts.push(`name:"${String(fields.player).replace(/"/g, "")}"`);
  const number = numberKey(fields.cardNumber);
  if (number) parts.push(`number:${number}`);
  if (!parts.length) return { cards: [], error: "Not enough of a name or number to search the Pokémon TCG API." };
  const url = `${POKEMON_API}?q=${encodeURIComponent(parts.join(" "))}&pageSize=20`;
  try {
    const headers = { Accept: "application/json" };
    if (process.env.POKEMON_TCG_API_KEY) headers["X-Api-Key"] = process.env.POKEMON_TCG_API_KEY;
    const res = await fetchImpl(url, { headers });
    if (!res.ok) return { cards: [], error: `Pokémon TCG API returned HTTP ${res.status}. No TCGplayer or Cardmarket price was fetched.` };
    const data = await res.json();
    return { cards: Array.isArray(data && data.data) ? data.data : [], error: null };
  } catch (err) {
    return { cards: [], error: `Pokémon TCG API could not be reached (${err.message}). No TCGplayer or Cardmarket price was fetched.` };
  }
}

/**
 * @param {{ fields: object, identityStatus: string, fetchImpl?: Function, ebayToken?: string|null, priceCharting?: { token?: string, disabledReason?: string }|null }} args
 */
async function collectGradeLadder({ fields, identityStatus, fetchImpl = fetch, ebayToken = null, priceCharting = null }) {
  const identifiable = fields && (fields.player || fields.cardNumber || fields.set);
  if (!identifiable || !["confirmed", "likely"].includes(identityStatus)) {
    return blockedLadder("This card is not confirmed, so no pricing source was called and no price was guessed.");
  }
  const likelyNote = identityStatus === "likely"
    ? "Identity is likely, not fully confirmed. Check the name, set, and number before you trust a price."
    : null;

  let pcQuotes;
  if (priceCharting && priceCharting.token) {
    try {
      const result = await getCardGradeLadder({ fields, apiToken: priceCharting.token, fetchImpl });
      pcQuotes = result.quotes;
    } catch (err) {
      pcQuotes = GRADES.map((grade) => unavailable(grade.id, "PriceCharting", `PriceCharting could not be reached (${err.message}). No price was guessed.`));
    }
  } else {
    const reason = (priceCharting && priceCharting.disabledReason)
      || "PriceCharting is not enabled for this account. No PriceCharting price was fetched.";
    pcQuotes = GRADES.map((grade) => unavailable(grade.id, "PriceCharting", reason));
  }

  let ebayQuotes;
  try {
    const search = await searchActiveListings({ fields, apiToken: ebayToken, fetchImpl });
    ebayQuotes = ebayQuotesFromListings(search.listings, fields, search.error);
  } catch (err) {
    ebayQuotes = GRADES.map((grade) => unavailable(grade.id, "eBay", `eBay could not be reached (${err.message}). No price was guessed.`));
  }

  const pokemon = await fetchPokemonCards(fields, fetchImpl);
  const tcgQuotes = tcgQuotesFromCards(pokemon.cards, fields, pokemon.error);
  const catalogRow = tcgQuotes.find((row) => row.catalog);
  const notes = [
    likelyNote,
    "These rows are prices for this card at each grade. They are not a grade of the copy in the photos.",
    "130point has no public price API, so none of these numbers came from 130point.",
  ].filter(Boolean);
  return assemble([...pcQuotes, ...ebayQuotes, ...tcgQuotes, ...point130Quotes()], notes, catalogRow ? { rarity: catalogRow.rarity || null } : null);
}

module.exports = {
  GRADES,
  collectGradeLadder,
  ebayQuotesFromListings,
  tcgQuotesFromCards,
  pokemonMatches,
  finishKey,
  numberKey,
  point130Quotes,
};
