// lib/cardPricing.js
// Server-side PriceCharting valuation adapter for trading cards.
//
// API shape verified against the live docs at
// https://www.pricecharting.com/api-documentation (2026-08-12) — this is
// NOT a guess. Key facts that shape this file:
//   - API access requires a paid subscription tier; verify current plan and licensing terms with PriceCharting before enabling it.
//   - PriceCharting has NO structured card-number/set/parallel/grading
//     fields. A product is identified only by free-text `product-name`
//     and `console-name` (e.g. console-name might be "Pokemon Cards",
//     product-name carries the player/set/number as one string) — same
//     model as their video-game catalog. This means "exact match" can
//     only be done via token matching against those two text fields, not
//     structured field comparison. That's a real precision limit, which
//     is exactly why the insufficient-evidence fallback below matters:
//     a fuzzy text match is treated as NOT a match unless every identity
//     token we have is actually present in the returned text.
//   - Grade/condition is NOT a separate field either — it's encoded by
//     WHICH price field you read. Cards use the same price-tier field
//     names as PriceCharting's game catalog, but with card-specific
//     meanings (see GRADE_TO_PRICE_FIELD below, taken directly from
//     their "Description of Keys" table).
//   - Prices are integer cents ("1732" = $17.32).
//   - `/api/product` returns their single best-guess match only;
//     `/api/products` returns up to 20 candidates for us to filter
//     ourselves — we always use the latter so we can apply our own
//     strict matching instead of trusting their "best match" pick.
//
// SAFETY CONTRACT (do not weaken this):
//   - No PRICECHARTING_API_TOKEN, an API failure, a malformed response, or
//     no confident text match → returns VALUATION_STATUS.INSUFFICIENT with
//     low/market/high all null and confidenceScore 0. Never a guessed
//     number, never a fallback to a "typical" price.
//   - Always labeled "provider market estimate," never "verified sold
//     value" — PriceCharting's headline prices track market/asking data,
//     not a verified completed-sale ledger.
//   - Raw cards are never compared against graded prices, and one grading
//     company/grade is never substituted for another.

const { VALUATION_STATUS } = require('./cardFields');
const { createHash } = require('crypto');

const PRICE_CHARTING_MIN_INTERVAL_MS = 1100;
const PRICE_CHARTING_CACHE_TTL_MS = 5 * 60 * 1000;
const PRICE_CHARTING_CACHE_MAX_ENTRIES = 500;
const priceChartingCache = new Map();
let priceChartingQueue = Promise.resolve();
let lastPriceChartingRequestAt = 0;

const API_BASE = 'https://www.pricecharting.com/api';

// Card-specific meaning of each PriceCharting price-tier field, per their
// published "Description of Keys" table. Ordered roughly loose -> highest.
const GRADE_TO_PRICE_FIELD = [
  { test: (f) => f.graded === false, field: 'loose-price', label: 'Ungraded' },
  { test: (f) => matchesGrade(f, null, ['7', '7.5']), field: 'cib-price', label: 'Grade 7-7.5' },
  { test: (f) => matchesGrade(f, null, ['8', '8.5']), field: 'new-price', label: 'Grade 8-8.5' },
  { test: (f) => matchesGrade(f, null, ['9']), field: 'graded-price', label: 'Grade 9' },
  { test: (f) => matchesGrade(f, null, ['9.5']), field: 'box-only-price', label: 'Grade 9.5' },
  { test: (f) => matchesGrade(f, 'PSA', ['10']), field: 'manual-only-price', label: 'PSA 10' },
  { test: (f) => matchesGrade(f, 'BGS', ['10']), field: 'bgs-10-price', label: 'BGS 10' },
  { test: (f) => matchesGrade(f, 'CGC', ['10']), field: 'condition-17-price', label: 'CGC 10' },
  { test: (f) => matchesGrade(f, 'SGC', ['10']), field: 'condition-18-price', label: 'SGC 10' },
];

function matchesGrade(fields, company, grades) {
  if (!fields.graded) return false;
  if (company && String(fields.gradingCompany || '').toUpperCase() !== company) return false;
  const g = String(fields.grade || '').trim();
  return grades.includes(g);
}

// Picks which PriceCharting price field corresponds to this card's actual
// condition/grade. Returns null if the grade doesn't map to any of
// PriceCharting's supported card price tiers (e.g. an unsupported grading
// company or a grade like "6" that isn't in their card tier list) — that's
// treated as insufficient evidence, not approximated to a nearby tier.
function priceFieldForGrade(fields) {
  const match = GRADE_TO_PRICE_FIELD.find((rule) => rule.test(fields));
  return match || null;
}

function insufficientResult(reason) {
  return {
    status: VALUATION_STATUS.INSUFFICIENT,
    low: null,
    market: null,
    high: null,
    confidenceScore: 0,
    provider: 'pricecharting',
    matchedProduct: null,
    fetchedAt: new Date().toISOString(),
    explanation: reason,
  };
}

function buildSearchQuery(fields) {
  const parts = [fields.year, fields.manufacturer, fields.set, fields.subset, fields.series, fields.player, fields.cardNumber ? `#${fields.cardNumber}` : null, fields.parallel, fields.variant].filter(Boolean);
  return parts.join(' ');
}

function normalizeText(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// A product is only a match if every identity token we actually have
// (card number, set name, player name) appears in its product-name or
// console-name text. This is strict on purpose: PriceCharting has no
// structured fields to compare, so token presence is the only signal
// available, and a partial/fuzzy match is not good enough to price
// against — see module-level safety contract.
function textMatchesIdentity(fields, product) {
  if (!fields || !product || typeof product !== 'object' || Array.isArray(product)) return false;
  const haystack = normalizeText(`${product['product-name'] || ''} ${product['console-name'] || ''}`);
  const available = new Set(haystack.split(' ').filter(Boolean));
  if (!available.size) return false;

  const required = [];
  const addTokens = (value, minLength = 2) => {
    const tokens = normalizeText(value).split(' ').filter((token) => token.length >= minLength);
    required.push(...tokens);
  };

  // Require every identity-bearing token as a whole token. Substring
  // matching can incorrectly match card #12 against #123.
  if (fields.cardNumber) addTokens(fields.cardNumber, 1);
  if (fields.set) addTokens(fields.set, 3);
  if (fields.player) addTokens(fields.player, 2);
  // Require the parallel/variant when the model extracted one; never
  // silently value a base version when the photographed card is a parallel.
  if (fields.parallel) addTokens(fields.parallel, 3);
  if (fields.variant) addTokens(fields.variant, 3);

  return required.length > 0 && required.every((token) => available.has(token));
}

/**
 * Looks up a valuation for an identified card. Only called after identification status is CONFIRMED — callers must not
 * call this for LIKELY/NEEDS_REVIEW/UNKNOWN identities (there is no
 * confirmed card to price).
 */
async function fetchCardValuation({ fields, apiToken, fetchImpl = fetch }) {
  if (!apiToken) {
    return insufficientResult(
      'PRICECHARTING_API_TOKEN not configured — no pricing provider connected. Confirm the card identity or connect an approved pricing-data provider.'
    );
  }

  if (!fields.cardNumber && !fields.set && !fields.player) {
    return insufficientResult('Not enough confirmed card identity to search for a price match.');
  }

  const gradeRule = priceFieldForGrade(fields);
  if (!gradeRule) {
    return insufficientResult(
      `This card's grade (${fields.graded ? `${fields.gradingCompany || '?'} ${fields.grade || '?'}` : 'unknown'}) does not map to a supported PriceCharting card price tier.`
    );
  }

  const query = buildSearchQuery(fields);
  if (!query.trim()) {
    return insufficientResult('No searchable identity fields available for this card.');
  }

  let res;
  try {
    res = await fetchImpl(`${API_BASE}/products?t=${encodeURIComponent(apiToken)}&q=${encodeURIComponent(query)}`);
  } catch (err) {
    return insufficientResult(`Pricing provider request failed: ${err.message}`);
  }

  if (!res.ok) {
    return insufficientResult(`Pricing provider returned an error (HTTP ${res.status}). No fallback value substituted.`);
  }

  let data;
  try {
    data = await res.json();
  } catch (err) {
    return insufficientResult('Pricing provider returned a response that could not be parsed. No fallback value substituted.');
  }

  if (data.status === 'error') {
    return insufficientResult(`Pricing provider error: ${data['error-message'] || 'unknown error'}. No fallback value substituted.`);
  }

  const rawProducts = Array.isArray(data.products) ? data.products.filter((product) => product && typeof product === 'object' && !Array.isArray(product)) : [];
  const matches = rawProducts.filter((p) => textMatchesIdentity(fields, p));

  if (!matches.length) {
    return insufficientResult(
      `BossLister could not establish a reliable value for this exact card. Searched ${rawProducts.length} similar listing(s) but none matched this card's set, number, and player as text.`
    );
  }

  // If multiple text matches disagree on price, that's itself evidence of
  // ambiguity — surface it as lower confidence rather than silently
  // picking the first one.
  const priced = matches
    .map((p) => ({ product: p, cents: Number(p[gradeRule.field]) }))
    .filter((m) => Number.isFinite(m.cents) && m.cents > 0);

  if (!priced.length) {
    return insufficientResult(`Matched the exact card, but the provider has no ${gradeRule.label} price data for it.`);
  }

  const distinctPrices = new Set(priced.map((item) => Math.round(item.cents)));
  if (distinctPrices.size > 1) {
    return insufficientResult("Multiple exact text matches returned conflicting prices. No value was selected.");
  }

  const cents = priced[0].cents;
  const market = Math.round(cents) / 100;

  return {
    status: VALUATION_STATUS.PROVIDER_ESTIMATE, // PriceCharting tracks market pricing, not a verified-sale ledger
    low: null,
    market,
    high: null,
    confidenceScore: priced.length === 1 ? 80 : 55, // lower confidence when multiple text matches found
    provider: 'pricecharting',
    matchedProduct: { id: priced[0].product.id, name: priced[0].product['product-name'], priceTier: gradeRule.label },
    fetchedAt: new Date().toISOString(),
    explanation: `Provider market estimate from PriceCharting (${gradeRule.label} tier) — not a verified completed-sale value.`,
  };
}

async function getCardValuation(args) {
  const apiToken = args?.apiToken;
  if (!apiToken) return fetchCardValuation(args);

  const fields = args.fields || {};
  const gradeRule = priceFieldForGrade(fields);
  if (!gradeRule) return fetchCardValuation(args);

  const query = buildSearchQuery(fields);
  const cacheKey = createHash('sha256')
    .update(String(apiToken))
    .update('|')
    .update(query)
    .update('|')
    .update(gradeRule.field)
    .digest('hex');
  const now = Date.now();
  const cached = priceChartingCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return { ...cached.value, cached: true };
  if (cached) priceChartingCache.delete(cacheKey);

  const fetchImpl = args.fetchImpl || fetch;
  const limitedFetch = (url, options) => {
    const run = async () => {
      const waitMs = Math.max(0, PRICE_CHARTING_MIN_INTERVAL_MS - (Date.now() - lastPriceChartingRequestAt));
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      lastPriceChartingRequestAt = Date.now();
      return fetchImpl(url, options);
    };
    const current = priceChartingQueue.then(run, run);
    priceChartingQueue = current.then(() => undefined, () => undefined);
    return current;
  };

  const value = await fetchCardValuation({ ...args, fetchImpl: limitedFetch });
  if (priceChartingCache.size >= PRICE_CHARTING_CACHE_MAX_ENTRIES) {
    const firstKey = priceChartingCache.keys().next().value;
    if (firstKey) priceChartingCache.delete(firstKey);
  }
  priceChartingCache.set(cacheKey, { value, expiresAt: Date.now() + PRICE_CHARTING_CACHE_TTL_MS });
  return value;
}

// All four guide tiers from one PriceCharting product search. Prices are
// integer cents in the API. A missing or conflicting tier is left empty —
// it is never filled from a neighbouring grade.
const LADDER_TIERS = [
  { id: 'psa10', field: 'manual-only-price', note: 'PriceCharting PSA 10 tier (manual-only-price). Market guide, not a verified sale and not an asking price.' },
  { id: 'psa9', field: 'graded-price', note: 'PriceCharting Grade 9 tier (graded-price). It is not labeled as a specific grading company. Market guide, not a verified sale.' },
  { id: 'psa8', field: 'new-price', note: 'PriceCharting Grade 8-8.5 tier (new-price), so this is not a PSA 8-only price. Market guide, not a verified sale.' },
  { id: 'raw', field: 'loose-price', note: 'PriceCharting ungraded tier (loose-price). Market guide, not a verified sale.' },
];

function tierQuote(id, kind, amount, note) {
  return { id, source: 'PriceCharting', kind, amount, currency: amount == null ? null : 'USD', note };
}

function tierQuotesFromProducts(products, fields) {
  const raw = Array.isArray(products) ? products.filter((product) => product && typeof product === 'object' && !Array.isArray(product)) : [];
  const matches = raw.filter((product) => textMatchesIdentity(fields, product));
  if (!matches.length) {
    return LADDER_TIERS.map((tier) => tierQuote(tier.id, 'unavailable', null, 'No PriceCharting product matched this card\'s name, set, and number. No price was guessed.'));
  }
  return LADDER_TIERS.map((tier) => {
    const cents = matches.map((product) => Number(product[tier.field])).filter((n) => Number.isFinite(n) && n > 0);
    const distinct = new Set(cents.map((n) => Math.round(n)));
    if (!cents.length) return tierQuote(tier.id, 'unavailable', null, `PriceCharting matched the card but has no ${tier.field} price. No price was guessed.`);
    if (distinct.size > 1) return tierQuote(tier.id, 'unavailable', null, 'PriceCharting returned conflicting prices for this card. None was chosen.');
    return tierQuote(tier.id, 'estimate', Math.round(cents[0]) / 100, tier.note);
  });
}

async function getCardGradeLadder({ fields, apiToken, fetchImpl = fetch }) {
  if (!apiToken) {
    return {
      available: false,
      reason: 'PriceCharting is not configured (no API token). No PriceCharting price was fetched.',
      quotes: LADDER_TIERS.map((tier) => tierQuote(tier.id, 'unavailable', null, 'PriceCharting is not configured. No price was fetched.')),
    };
  }
  if (!fields || (!fields.cardNumber && !fields.set && !fields.player)) {
    return {
      available: false,
      reason: 'Not enough of a name, set, or number to search PriceCharting.',
      quotes: LADDER_TIERS.map((tier) => tierQuote(tier.id, 'unavailable', null, 'Not enough card identity to search PriceCharting.')),
    };
  }
  const query = buildSearchQuery(fields);
  const cacheKey = createHash('sha256').update(String(apiToken)).update('|ladder|').update(query).digest('hex');
  const now = Date.now();
  const cached = priceChartingCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return { ...cached.value, cached: true };

  const limitedFetch = (url, options) => {
    const run = async () => {
      const waitMs = Math.max(0, PRICE_CHARTING_MIN_INTERVAL_MS - (Date.now() - lastPriceChartingRequestAt));
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      lastPriceChartingRequestAt = Date.now();
      return fetchImpl(url, options);
    };
    const current = priceChartingQueue.then(run, run);
    priceChartingQueue = current.then(() => undefined, () => undefined);
    return current;
  };

  let res;
  try {
    res = await limitedFetch(`${API_BASE}/products?t=${encodeURIComponent(apiToken)}&q=${encodeURIComponent(query)}`);
  } catch (err) {
    return {
      available: false,
      reason: `PriceCharting request failed: ${err.message}`,
      quotes: LADDER_TIERS.map((tier) => tierQuote(tier.id, 'unavailable', null, `PriceCharting could not be reached. No price was guessed.`)),
    };
  }
  if (!res.ok) {
    return {
      available: false,
      reason: `PriceCharting returned HTTP ${res.status}.`,
      quotes: LADDER_TIERS.map((tier) => tierQuote(tier.id, 'unavailable', null, `PriceCharting returned HTTP ${res.status}. No price was guessed.`)),
    };
  }
  let data;
  try {
    data = await res.json();
  } catch {
    return {
      available: false,
      reason: 'PriceCharting returned a response that could not be parsed.',
      quotes: LADDER_TIERS.map((tier) => tierQuote(tier.id, 'unavailable', null, 'PriceCharting returned a response that could not be parsed. No price was guessed.')),
    };
  }
  if (data.status === 'error') {
    const message = data['error-message'] || 'unknown error';
    return {
      available: false,
      reason: `PriceCharting error: ${message}`,
      quotes: LADDER_TIERS.map((tier) => tierQuote(tier.id, 'unavailable', null, `PriceCharting error: ${message}. No price was guessed.`)),
    };
  }
  const quotes = tierQuotesFromProducts(data.products, fields);
  const value = { available: quotes.some((quote) => quote.amount != null), reason: null, quotes };
  if (priceChartingCache.size >= PRICE_CHARTING_CACHE_MAX_ENTRIES) {
    const firstKey = priceChartingCache.keys().next().value;
    if (firstKey) priceChartingCache.delete(firstKey);
  }
  priceChartingCache.set(cacheKey, { value, expiresAt: Date.now() + PRICE_CHARTING_CACHE_TTL_MS });
  return value;
}

module.exports = { getCardValuation, getCardGradeLadder, tierQuotesFromProducts, textMatchesIdentity, priceFieldForGrade, buildSearchQuery, GRADE_TO_PRICE_FIELD };
