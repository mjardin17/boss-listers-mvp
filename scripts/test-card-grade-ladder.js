const test = require("node:test");
const assert = require("node:assert/strict");

const { tierQuotesFromProducts } = require("../lib/cardPricing");
const { ebayQuotesFromListings, tcgQuotesFromCards, collectGradeLadder, pokemonMatches, numberKey } = require("../lib/cardGradeLadder");

const fields = {
  player: "Kyogre",
  set: "Base Set",
  cardNumber: "36",
  holo: true,
  reverseHolo: false,
  graded: false,
  gradingCompany: null,
  grade: null,
};

const product = {
  id: "pc-1",
  "product-name": "Pokemon Base Set Kyogre #36",
  "console-name": "Pokemon Cards",
  "loose-price": 174,
  "new-price": 800,
  "graded-price": 1200,
  "manual-only-price": 4000,
};

function listing(title, price) {
  return { title, price: { value: String(price), currency: "USD" }, buyingOptions: ["FIXED_PRICE"] };
}

test("PriceCharting tiers stay in cents-to-dollars and a missing tier stays empty", () => {
  const quotes = tierQuotesFromProducts([product], fields);
  const byId = Object.fromEntries(quotes.map((row) => [row.id, row]));
  assert.equal(byId.raw.amount, 1.74);
  assert.equal(byId.raw.kind, "estimate");
  assert.match(byId.raw.note, /not a verified sale/);
  assert.equal(byId.psa8.amount, 8);
  assert.match(byId.psa8.note, /8-8.5/);
  assert.equal(byId.psa9.amount, 12);
  assert.equal(byId.psa10.amount, 40);
  assert.equal(byId.psa10.source, "PriceCharting");
  const missing = tierQuotesFromProducts([{ ...product, "manual-only-price": 0 }], fields);
  assert.equal(missing.find((row) => row.id === "psa10").amount, null);
});

test("conflicting PriceCharting prices are not picked", () => {
  const quotes = tierQuotesFromProducts([product, { ...product, id: "pc-2", "loose-price": 999 }], fields);
  const raw = quotes.find((row) => row.id === "raw");
  assert.equal(raw.amount, null);
  assert.match(raw.note, /conflicting/);
  assert.equal(quotes.find((row) => row.id === "psa10").amount, 40);
});

test("eBay quotes are asking prices, split by grade, and lots are ignored", () => {
  const listings = [
    listing("Pokemon Base Set Kyogre #36 PSA 10", 40),
    listing("Pokemon Base Set Kyogre #36 PSA 10", 50),
    listing("Pokemon Base Set Kyogre #36 Holo", 2),
    listing("Pokemon Base Set Kyogre #36 Lot of 3", 9),
  ];
  const quotes = ebayQuotesFromListings(listings, fields, null);
  const psa10 = quotes.find((row) => row.id === "psa10");
  const raw = quotes.find((row) => row.id === "raw");
  assert.equal(psa10.kind, "asking");
  assert.equal(psa10.amount, 45);
  assert.match(psa10.note, /not a sold price/);
  assert.equal(raw.kind, "asking");
  assert.equal(raw.amount, 2);
  assert.equal(quotes.find((row) => row.id === "psa9").amount, null);
});

test("TCGplayer raw prices are not copied onto PSA grades, and the finish is not swapped", () => {
  const card = {
    name: "Kyogre",
    number: "36",
    rarity: "Holo Rare",
    set: { name: "Base Set" },
    tcgplayer: { prices: { holofoil: { market: 4.5, low: 3 }, normal: { market: 1 } } },
    cardmarket: { prices: { averageSellPrice: 2, reverseHoloSell: 9, reverseHoloLow: 7 } },
  };
  const rows = tcgQuotesFromCards([card], fields, null);
  assert.equal(rows.find((row) => row.id === "psa10" && row.source === "TCGplayer").amount, null);
  assert.match(rows.find((row) => row.id === "psa10" && row.source === "TCGplayer").note, /raw/);
  const sold = rows.find((row) => row.id === "raw" && row.source === "TCGplayer" && row.kind === "sold");
  assert.equal(sold.amount, 4.5);
  assert.equal(sold.currency, "USD");
  const asking = rows.find((row) => row.id === "raw" && row.source === "TCGplayer" && row.kind === "asking");
  assert.equal(asking.amount, 3);
  assert.equal(asking.kind, "asking");
  const cardmarket = rows.find((row) => row.id === "raw" && row.source === "Cardmarket");
  assert.equal(cardmarket.amount, null);
  assert.match(cardmarket.note, /not labeled holofoil/);

  const reverse = tcgQuotesFromCards([card], { ...fields, holo: false, reverseHolo: true }, null);
  const reverseSold = reverse.find((row) => row.id === "raw" && row.source === "Cardmarket" && row.kind === "sold");
  assert.equal(reverseSold.amount, 9);
  assert.equal(reverseSold.currency, "EUR");
  assert.match(reverseSold.note, /euros/);

  const unknownFinish = tcgQuotesFromCards([card], { ...fields, holo: null, reverseHolo: null }, null);
  assert.equal(unknownFinish.find((row) => row.source === "TCGplayer" && row.id === "raw").amount, null);
  assert.match(unknownFinish.find((row) => row.source === "TCGplayer" && row.id === "raw").note, /not confirmed/);
});

test("036 and 36 are the same card number, and 136 is not", () => {
  assert.equal(numberKey("036/159"), numberKey("36"));
  const card = { name: "Kyogre", number: "36", set: { name: "Base Set" } };
  assert.equal(pokemonMatches(card, { ...fields, cardNumber: "036/159" }), true);
  assert.equal(pokemonMatches({ ...card, number: "136" }, fields), false);
  const two = tcgQuotesFromCards([card, { ...card, id: "b" }], fields, null);
  assert.equal(two.find((row) => row.id === "raw" && row.source === "TCGplayer").amount, null);
  assert.match(two.find((row) => row.id === "raw" && row.source === "TCGplayer").note, /More than one/);
});

test("an unconfirmed card is not priced, and 130point never supplies a number", async () => {
  let calls = 0;
  const blocked = await collectGradeLadder({
    fields,
    identityStatus: "needs_review",
    fetchImpl: async () => { calls += 1; throw new Error("must not be called"); },
  });
  assert.equal(calls, 0);
  for (const grade of blocked.grades) {
    for (const row of grade.quotes) assert.equal(row.amount, null);
  }

  const ladder = await collectGradeLadder({
    fields,
    identityStatus: "confirmed",
    ebayToken: null,
    priceCharting: { disabledReason: "PriceCharting is not enabled for this account." },
    fetchImpl: async (url) => {
      assert.match(String(url), /pokemontcg\.io/);
      assert.doesNotMatch(String(url), /api-key|token/i);
      return { ok: true, json: async () => ({ data: [] }) };
    },
  });
  for (const grade of ladder.grades) {
    const point = grade.quotes.find((row) => row.source === "130point");
    assert.equal(point.amount, null);
    assert.equal(point.kind, "unavailable");
    assert.match(point.note, /public price API/);
    const ebay = grade.quotes.find((row) => row.source === "eBay");
    assert.equal(ebay.amount, null);
    const chart = grade.quotes.find((row) => row.source === "PriceCharting");
    assert.equal(chart.amount, null);
    assert.match(chart.note, /not enabled/);
  }
  assert.match(ladder.notes.join(" "), /130point/);
});
