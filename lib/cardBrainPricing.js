const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { getCardValuation } = require('./cardPricing');
const { soldCompsAllGrades, creditStatus, attribution, psaPriceGuideNote } = require('./intake/soldComps');
const CACHE_DIR = path.join(process.env.CARD_BRAIN_DATA_DIR || path.join(os.tmpdir(), 'boss-listers-card-brain'), 'price-cache');
const TTL_MS = 24 * 60 * 60 * 1000;
const GRADERS = ['PSA', 'BGS', 'CGC', 'SGC'];
const GRADES = ['10', '9', '8', '7'];
const PRICECHARTING_SUPPORTED = new Set(['PSA:10', 'BGS:10', 'CGC:10', 'SGC:10']);

function validPrice(value) {
  const price = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : null;
}
function getNested(object, dottedPath) { return dottedPath.split('.').reduce((value, key) => value?.[key], object); }
function tcgdexPrice(data, fields = {}) {
  // Do not price across foil variants. TCGdex TCGplayer prices are variant
  // keyed; if the seller has not confirmed a matching variant, no raw value
  // is safe to substitute.
  const variant = String(fields.variant || '').toLowerCase();
  const variantKey = /reverse\s*holo/.test(variant) || fields.reverseHolo === true ? 'reverseHolofoil'
    : /(^|\b)holo(?!.*reverse)/.test(variant) || fields.holo === true ? 'holofoil'
      : /normal|non[- ]?holo/.test(variant) ? 'normal' : null;
  if (!variantKey) return null;
  return validPrice(getNested(data, `pricing.tcgplayer.${variantKey}.marketPrice`))
    ?? validPrice(getNested(data, `pricing.tcgplayer.${variantKey}.midPrice`));
}
function cacheFile(cardId) {
  const safe = require('node:crypto').createHash('sha256').update(String(cardId)).digest('hex');
  return path.join(CACHE_DIR, `${safe}.json`);
}
async function fetchTcgdex(fields, cardId, fetchImpl = fetch) {
  if (!cardId && !(fields.set && fields.cardNumber)) return unavailable('tcgdex', 'A catalog card id or exact set and number is required.');
  const id = cardId || `${fields.set}-${fields.cardNumber}`;
  const variantCacheKey = fields.variant || (fields.reverseHolo ? 'reverse holo' : fields.holo ? 'holo' : 'unknown');
  const file = cacheFile(`${fields.language || 'en'}:${id}:${variantCacheKey}`);
  try {
    const cached = JSON.parse(await fs.readFile(file, 'utf8'));
    if (Date.now() - cached.cachedAt < TTL_MS) return cached.result;
  } catch { /* cache miss */ }
  try {
    const response = await fetchImpl(`https://api.tcgdex.net/v2/${encodeURIComponent(fields.language || 'en')}/cards/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return unavailable('tcgdex', `TCGdex returned HTTP ${response.status}.`);
    const data = await response.json();
    const market = tcgdexPrice(data);
    const result = market === null
      ? unavailable('tcgdex', 'TCGdex has no raw price for this card.')
      : { provider: 'tcgdex', status: 'price_available', currency: 'USD', market, low: null, high: null, fetchedAt: new Date().toISOString(), explanation: 'Raw market price read from TCGdex card data; not a sale or guaranteed value.' };
    await fs.mkdir(CACHE_DIR, { recursive: true, mode: 0o700 });
    await fs.writeFile(file, JSON.stringify({ cachedAt: Date.now(), result }), { mode: 0o600 });
    return result;
  } catch (error) { return unavailable('tcgdex', `TCGdex lookup unavailable: ${String(error.message).slice(0, 180)}`); }
}
function unavailable(provider, explanation) { return { provider, status: 'unavailable', currency: 'USD', market: null, low: null, high: null, fetchedAt: null, explanation }; }
function priceChartingSlot(slot, fields, apiToken, fetchImpl = fetch) {
  if (!apiToken) return unavailable('pricecharting', 'Off: PRICECHARTING_API_TOKEN is not configured.');
  const [gradingCompany, grade] = slot.split(':');
  if (!PRICECHARTING_SUPPORTED.has(slot)) return unavailable('pricecharting', 'PriceCharting field mapping is not specific to this grader and grade; intentionally left blank rather than substituting another grade.');
  return getCardValuation({ fields: { ...fields, graded: true, gradingCompany, grade }, apiToken, fetchImpl }).then((result) => ({
    provider: 'pricecharting', slot: `${gradingCompany} ${grade}`, status: result.status === 'insufficient' ? 'unavailable' : 'price_available', currency: 'USD', market: validPrice(result.market), low: validPrice(result.low), high: validPrice(result.high), fetchedAt: result.fetchedAt, explanation: result.explanation, matchedProduct: result.matchedProduct || null,
  }));
}
function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function withoutOutliers(input) {
  const values = input.map(validPrice).filter((value) => value !== null);
  if (values.length < 4) return values;
  const center = median(values);
  const mad = median(values.map((value) => Math.abs(value - center)));
  if (mad === 0) return values.filter((value) => value === center);
  const limit = 3 * 1.4826 * mad;
  const inliers = values.filter((value) => Math.abs(value - center) <= limit);
  return inliers.length ? inliers : values;
}
function robustMedian(input) {
  const values = withoutOutliers(input);
  return values.length ? median(values) : null;
}
async function getCardSourcePrices(fields, cardId, { confirmed = true, fetchImpl = fetch } = {}) {
  const blank = { tcgdex: unavailable('tcgdex', 'Identity must be confirmed before prices are requested.'), pricecharting: {}, soldComps: {}, combined: { market: null, lowConfidenceValue: null, sources: [], methodology: 'No confirmed provider prices available.' } };
  if (!confirmed) return blank;
  const rawPromise = fetchTcgdex(fields, cardId, fetchImpl);
  const priceKey = process.env.PRICECHARTING_API_TOKEN;
  const slots = GRADERS.flatMap((grader) => GRADES.map((grade) => `${grader}:${grade}`));
  const soldAll = await soldCompsAllGrades({ fields, fetchImpl });
  const [tcgdex, ...slotResults] = await Promise.all([rawPromise, ...slots.flatMap((slot) => [priceChartingSlot(slot, fields, priceKey, fetchImpl)])]);
  const pricecharting = {};
  const soldComps = { all: soldAll };
  slots.forEach((slot, index) => {
    const [grader, grade] = slot.split(':');
    pricecharting[grader] ||= {};
    pricecharting[grader][grade] = slotResults[index];
  });
  const selectedGrade = fields.graded ? `${String(fields.gradingCompany || '').toUpperCase()}:${String(fields.grade || '')}` : null;
  const selectedSold = fields.graded
    ? soldComps.all[String(fields.gradingCompany || '').toUpperCase()]?.[String(fields.grade || '')]
    : null;
  const selectedMarket = fields.graded
    ? pricecharting[String(fields.gradingCompany || '').toUpperCase()]?.[String(fields.grade || '')]
    : tcgdex;
  // Source order: SoldComps.io sold comps → PriceCharting → tcgdex → blank.
  const sold = selectedSold?.status === 'price_available' && selectedSold.market != null ? [selectedSold.market] : [];
  const providerPrices = [selectedMarket?.market].filter((price) => typeof price === 'number' && price > 0);
  const values = sold.length ? sold : providerPrices;
  const combined = {
    market: robustMedian(values),
    lowConfidenceValue: withoutOutliers(values).length ? Math.min(...withoutOutliers(values)) : null,
    sources: sold.length ? ['soldcomps'] : values.length ? [selectedMarket.provider] : [],
    methodology: sold.length ? `Median of ${selectedSold.count} completed eBay sales for ${selectedGrade || 'raw cards'} in the last 90 days via SoldComps.io (junk sales excluded; median of middle half). ${selectedSold.explanation}` : values.length ? `Exact ${selectedGrade || 'raw'} provider market estimate only (not a completed sale); no graded/raw substitution. The lowest available exact-match provider value is the conservative offer basis.` : 'No actual source price for this exact raw/graded identity; no synthetic fallback.',
  };
  return { tcgdex, pricecharting, soldComps: { all: soldAll, selected: selectedSold || null }, combined, creditStatus: creditStatus(), attribution: attribution(), psaPriceGuideNote: psaPriceGuideNote() };
}
module.exports = { getCardSourcePrices, tcgdexPrice, robustMedian, withoutOutliers, median, validPrice, unavailable, GRADERS, GRADES };
