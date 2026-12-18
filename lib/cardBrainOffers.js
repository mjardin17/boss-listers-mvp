const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { getBatch } = require('./cardBrainBatch');
const { isProhibitedForSale } = require('./cardSaleSafety');
const ROOT = path.resolve(process.env.CARD_BRAIN_DATA_DIR || path.join(os.tmpdir(), 'boss-listers-card-brain'));
const DEFAULT_RULES = Object.freeze({ rawLowPercent: null, rawHighPercent: null, gradedLowPercent: null, gradedHighPercent: null, bulkLowPercent: null, bulkHighPercent: null });
function tenantDir(tenantId) { return path.join(ROOT, crypto.createHash('sha256').update(String(tenantId)).digest('hex')); }
function rulesPath(tenantId) { return path.join(tenantDir(tenantId), 'buy-offer-rules.json'); }
function isBase2Charizard(fields, cardId) {
  const set = String(fields?.set || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const number = String(fields?.cardNumber || '').toLowerCase().replace(/^0+/, '').replace(/\s/g, '');
  const identifier = String(cardId || '').toLowerCase();
  return (set === 'base set 2' || set === 'base2' || /(^|\b)base2(\b|-)/.test(identifier)) && (number === '4' || number === '4/130');
}
function validateRules(input) {
  const rules = {};
  for (const kind of ['raw', 'graded', 'bulk']) {
    const low = Number(input?.[`${kind}LowPercent`]);
    const high = Number(input?.[`${kind}HighPercent`]);
    if (!Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high > 100 || low > high) throw new Error(`${kind} offer percentages must be between 0 and 100, with low not greater than high.`);
    rules[`${kind}LowPercent`] = Math.round(low * 100) / 100;
    rules[`${kind}HighPercent`] = Math.round(high * 100) / 100;
  }
  return rules;
}
async function getOfferRules(tenantId) {
  try { return { ...DEFAULT_RULES, ...JSON.parse(await fs.readFile(rulesPath(tenantId), 'utf8')) }; }
  catch (error) { if (error.code === 'ENOENT') return { ...DEFAULT_RULES }; throw error; }
}
async function saveOfferRules(tenantId, input) {
  const rules = validateRules(input);
  await fs.mkdir(tenantDir(tenantId), { recursive: true, mode: 0o700 });
  const destination = rulesPath(tenantId);
  const temp = `${destination}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(rules), { mode: 0o600 });
  await fs.rename(temp, destination);
  return rules;
}
function possibleFakeFlag(item) {
  const evidence = [item.identification?.fields?.frontOcrText, item.identification?.fields?.backOcrText].filter(Boolean).join(' ');
  const marked = /\b(proxy|replica|reprint|custom card|not for resale|counterfeit)\b/i.test(evidence);
  return { possibleFake: marked ? true : null, reason: marked ? 'Image OCR contains wording associated with proxy, replica, custom, or reprint cards; this is a warning, not an authenticity determination.' : 'Not assessed by an authenticity verifier; inspect the physical card before any purchase.' };
}
function calculateOfferItem(item, rules, categoryOverride) {
  const fields = item.identification?.fields || {};
  const prohibited = isBase2Charizard(fields, item.identification?.cardId);
  const category = ['raw', 'graded', 'bulk'].includes(categoryOverride) ? categoryOverride : fields.graded ? 'graded' : 'raw';
  const possibleFake = possibleFakeFlag(item);
  if (prohibited) return { itemId: item.id, ordinal: item.ordinal, status: 'excluded', excluded: true, reason: 'Excluded by the Base Set 2 Charizard 4/130 sale restriction.', category, offerLow: null, offerHigh: null, conditionReviewRequired: true, ...possibleFake };
  if (item.identification?.status !== 'confirmed') return { itemId: item.id, ordinal: item.ordinal, status: 'review_required', excluded: false, reason: 'Identity is not confirmed; no offer value calculated.', category, offerLow: null, offerHigh: null, conditionReviewRequired: true, ...possibleFake };
  if ((category === 'graded' && fields.graded !== true) || (category === 'raw' && fields.graded !== false) || (category === 'bulk' && fields.graded == null) || (fields.graded === true && (!fields.gradingCompany || !fields.grade))) {
    return { itemId: item.id, ordinal: item.ordinal, status: 'grade_review_required', excluded: false, reason: 'Raw/graded status and exact grading company/grade must be confirmed before calculating an offer.', category, offerLow: null, offerHigh: null, conditionReviewRequired: true, ...possibleFake };
  }
  const lowValue = item.prices?.combined?.lowConfidenceValue;
  if (typeof lowValue !== 'number' || !Number.isFinite(lowValue) || lowValue <= 0) return { itemId: item.id, ordinal: item.ordinal, status: 'price_unavailable', excluded: false, reason: 'No actual provider price is available; no offer value calculated.', category, providerLowValue: null, offerLow: null, offerHigh: null, conditionReviewRequired: true, ...possibleFake };
  const lowPercent = rules[`${category}LowPercent`];
  const highPercent = rules[`${category}HighPercent`];
  if (typeof lowPercent !== 'number' || typeof highPercent !== 'number') return { itemId: item.id, ordinal: item.ordinal, status: 'rules_incomplete', excluded: false, reason: `Owner has not configured ${category} offer percentages.`, category, providerLowValue: lowValue, offerLow: null, offerHigh: null, conditionReviewRequired: true, ...possibleFake };
  return { itemId: item.id, ordinal: item.ordinal, status: 'range_only', excluded: false, category, providerLowValue: lowValue, offerLow: Math.round(lowValue * lowPercent) / 100, offerHigh: Math.round(lowValue * highPercent) / 100, appliedPercentRange: [lowPercent, highPercent], priceBasis: item.prices.combined.sources, conditionReviewRequired: true, conditionNote: fields.conditionNotes || 'Condition is not professionally graded; inspect physical card.', ...possibleFake };
}
async function calculateBuyOffer({ tenantId, batchId, categoryByItem = {} }) {
  const batch = await getBatch(tenantId, batchId);
  if (!batch) return null;
  const rules = await getOfferRules(tenantId);
  const items = batch.items.map((item) => calculateOfferItem(item, rules, categoryByItem[item.id]));
  const priced = items.filter((item) => item.status === 'range_only');
  const low = priced.reduce((sum, item) => sum + item.offerLow, 0);
  const high = priced.reduce((sum, item) => sum + item.offerHigh, 0);
  return {
    type: 'draft_buy_offer',
    batchId,
    status: 'draft_only',
    currency: 'USD',
    offerRange: priced.length ? { low: Math.round(low * 100) / 100, high: Math.round(high * 100) / 100 } : null,
    items,
    rules,
    disclaimer: 'Non-binding estimate only, not a purchase commitment. Final offer requires in-person identity, authenticity, and condition review. Cards without actual provider prices and unresolved identities are excluded from the total.',
    publication: 'Draft only. No listing, offer transmission, or marketplace post is created.',
  };
}
module.exports = { DEFAULT_RULES, validateRules, getOfferRules, saveOfferRules, calculateBuyOffer, calculateOfferItem, isBase2Charizard };
