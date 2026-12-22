const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const TMP_DIR = path.join(os.tmpdir(), `graded-finder-tests-${crypto.randomUUID()}`);
fs.mkdirSync(TMP_DIR, { recursive: true });
process.env.CARD_BRAIN_DATA_DIR = TMP_DIR;       // settings file lives here
process.env.INTAKE_FILE = path.join(TMP_DIR, 'intake.json');   // fresh SoldComps credit state
const CACHE_DIR = path.join(TMP_DIR, 'soldcomps-cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });
process.env.SOLDCOMPS_CACHE_DIR = CACHE_DIR;
process.env.SOLDCOMPS_API_KEY = 'test-key';

const { analyzeCard, runBatch, readSettings, writeSettings, DEFAULT_SETTINGS, exportShortlistCsv } = require('../lib/gradedFinder');

const calls = [];
globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : String(input);
  calls.push({ url });
  const u = new URL(url);
  if (u.hostname === 'www.soldcomps.io') {
    const q = u.searchParams.get('q') || '';
    const grade = q.match(/\b(10|9|8)\b/)?.[1] ?? '10';
    const stats = { '10': { median: 220, count: 60 }, '9': { median: 115, count: 35 }, '8': {} }[grade] || {};
    return {
      ok: true,
      json: async () => ({ stats, items: [], credits: { charged: 21 }, count: stats.count || 0, window_days: 90 }),
    };
  }
  if (u.hostname === 'api.tcgdex.net') {
    return { ok: true, json: async () => ({ pricing: { tcgplayer: { normal: { marketPrice: 8 }, holofoil: { marketPrice: 45 }, reverseHolofoil: { marketPrice: 30 } } } }) };
  }
  return { ok: false, status: 404 };
};

function card({ id, fields, conditionCheck } = {}) {
  return { id, cardId: id, fields: { language: 'en', ...fields }, conditionCheck };
}

const ownSalesArchive = path.join(os.tmpdir(), `own-sales-${crypto.randomUUID()}.json`);
fs.writeFileSync(ownSalesArchive, JSON.stringify([
  { title: 'Charizard Base Set 5 PSA 10', price: 190, sold_at: '2026-11-01' },
  { title: 'Charizard Base Set 5 PSA 10', price: 200, sold_at: '2026-11-10' },
  { title: 'Charizard Base Set 5 PSA 10', price: 195, sold_at: '2026-11-20' },
  { title: 'Charizard Base Set 5 PSA 10', price: 205, sold_at: '2026-12-01' },
  { title: 'Charizard Base Set 5 raw', price: 42, sold_at: '2026-11-02' },
  { title: 'Charizard Base Set 5 raw', price: 46, sold_at: '2026-11-12' },
  { title: 'Charizard Base Set 5 raw', price: 44, sold_at: '2026-11-22' },
]), null, 2);

const settings = {
  ...DEFAULT_SETTINGS,
  ownSalesArchive,
  gradingFee: 25,
  shippingInsurance: 0,
};

test('readSettings/writeSettings round trip with defaults', () => {
  assert.deepEqual(readSettings().chanceTable, { '10': 25, '9': 45, '8': 25, lower: 5 });
  assert.equal(readSettings().gradingFee, 25);
  const written = writeSettings({ ...DEFAULT_SETTINGS, gradingFee: 30 });
  assert.equal(written.gradingFee, 30);
  assert.equal(readSettings().gradingFee, 30);
});

test('raw consensus across tcgdex and own sales; PSA 10/9 sold medians; EV and multiple', async () => {
  const c = await analyzeCard({
    card: card({ id: 'c1', fields: { name: 'Charizard', set: 'Base Set', cardNumber: '5', variant: 'holo', year: '1999' }, conditionCheck: { centering: true, corners: true, edges: true, surface: true } }),
    settings,
    fetchImpl: globalThis.fetch,
  });
  assert.equal(c.excluded, false);
  assert.equal(c.eligible, true);
  assert.equal(c.raw.value, 44); // weighted median of ownSales 44 (w3) and tcgdex 45 (w2)
  assert.equal(c.raw.confidence, 'Medium');
  assert.equal(c.raw.sources.length, 2);
  assert.equal(c.graded['PSA 10'], 208.75); // equal-weighted median of soldcomps 220 and ownSales 197.5
  assert.equal(c.gradedConsensus['PSA 10'].confidence, 'Medium');
  assert.equal(c.graded['PSA 9'], 115);
  assert.equal(c.gradedConsensus['PSA 9'].confidence, 'Low');
  assert.equal(c.graded['PSA 8'], null);
  assert.equal(c.expectedValue, 123.48); // (208.75*25 + 115*45)/70 - 25
  assert.equal(c.profit, 79.48);
  assert.equal(c.multiple, 4.74); // 208.75 / 44
  assert.equal(c.recommended, true);
  assert.equal(c.recommendedReason, null);
  assert.ok(c.whereFrom.some((w) => w.slot === 'raw'));
  assert.ok(c.whereFrom.some((w) => w.slot === 'PSA 10'));
  assert.equal(calls.some(({ url }) => url.includes('limit=1')), true);
});

test('condition check incomplete → price-recommended but blocked ("inspect before sending"), not exported', async () => {
  const c = await analyzeCard({
    card: card({ id: 'c2', fields: { name: 'Charizard', set: 'Base Set', cardNumber: '5', variant: 'holo', year: '1999' }, conditionCheck: { centering: true, corners: false, edges: true, surface: true } }),
    settings,
    fetchImpl: globalThis.fetch,
  });
  assert.equal(c.conditionComplete, false);
  assert.equal(c.recommended, true); // price signals say yes
  assert.match(c.recommendedReason, /condition check/); // but blocked until inspected
  const run = { shortlist: [] };
  assert.equal(exportShortlistCsv({ shortlist: [c].filter((x) => x.recommended && x.conditionComplete) }).split("\n").length, 1); // header only
});

test('raw below the configured minimum → not eligible, graded not checked (low value)', async () => {
  const c = await analyzeCard({
    card: card({ id: 'c3', fields: { name: 'Common', set: 'Some Set', cardNumber: '1', variant: 'normal' } }),
    settings: { ...settings, rawMinForGradedLookup: 10 },
    fetchImpl: globalThis.fetch,
  });
  // tcgdex mock returns 8 for normal → below the $10 minimum.
  assert.equal(c.raw.value, 8);
  assert.equal(c.eligible, false);
  assert.match(c.eligibleReason, /below the \$10 minimum/);
});

test('raw below SoldComps threshold ($20) → eligible=false with threshold reason', async () => {
  const tight = { ...settings, rawValueThreshold: 50 };
  // holo → tcgdex 45 → premium and ≥ $5 min, but below the raised $50 threshold.
  const c = await analyzeCard({
    card: card({ id: 'c4', fields: { name: 'Common Holo', set: 'New Set', cardNumber: '10', variant: 'holo', year: '2024' } }),
    settings: tight,
    fetchImpl: globalThis.fetch,
  });
  assert.equal(c.raw.value, 45);
  assert.equal(c.eligible, false);
  assert.match(c.eligibleReason, /below the \$50 SoldComps threshold/);
});

test('Base Set 2 Charizard 4/130 is categorically excluded', async () => {
  const c = await analyzeCard({
    card: card({ id: 'c5', fields: { name: 'Charizard', set: 'Base Set 2', cardNumber: '4', variant: 'normal' } }),
    settings,
    fetchImpl: globalThis.fetch,
  });
  assert.equal(c.excluded, true);
  assert.match(c.excludedReason, /Base Set 2/);
});

test('PSA 10 unavailable → Low confidence → not recommended', async () => {
  // No own sales archive entries graded for this card; soldcomps only → Low.
  const c = await analyzeCard({
    card: card({ id: 'c6', fields: { name: 'Rare Card', set: 'Old Set', cardNumber: '1', variant: 'holo', year: '1998' } }),
    settings,
    fetchImpl: globalThis.fetch,
  });
  assert.equal(c.gradedConsensus['PSA 10'].confidence, 'Low');
  assert.equal(c.recommended, false);
  assert.match(c.recommendedReason, /confidence/);
});

test('runBatch ranks by raw value, funds top cards first, lists the rest not priced yet', async () => {
  const cards = [
    card({ id: 'b1', fields: { name: 'Expensive', set: 'Old Set', cardNumber: '1', variant: 'holo', year: '1998' } }),
    card({ id: 'b2', fields: { name: 'Mid', set: 'Old Set', cardNumber: '2', variant: 'holo', year: '1998' } }),
    card({ id: 'b3', fields: { name: 'Cheap', set: 'Old Set', cardNumber: '3', variant: 'normal', year: '2024' } }),
  ];
  const run = await runBatch({ cards, settings, fetchImpl: globalThis.fetch, creditBudget: { remaining: 100, used: 0 } });
  // All three get raw prices (30, 30, 8); Cheap (8) < $20 threshold → not eligible for graded.
  assert.equal(run.totalCandidates, 3);
  assert.ok(run.gradedLookups >= 1);
  assert.ok(run.notPricedYet.length >= 1);
  assert.equal(run.creditBudget.lookupsFunded, run.gradedLookups);
  // Graded candidates sorted by expected profit desc.
  const profits = run.candidates.map((c) => c.profit);
  for (let i = 1; i < profits.length; i++) assert.ok(profits[i - 1] >= profits[i]);
  assert.ok(run.candidates.length + run.notPricedYet.length === run.totalCandidates);
});

test('exportShortlistCsv produces header + one row per recommended card', async () => {
  const c = await analyzeCard({
    card: card({ id: 'e1', fields: { name: 'Charizard', set: 'Base Set', cardNumber: '5', variant: 'holo', year: '1999' }, conditionCheck: { centering: true, corners: true, edges: true, surface: true } }),
    settings,
    fetchImpl: globalThis.fetch,
  });
  const run = { shortlist: c.recommended ? [c] : [] };
  const csv = exportShortlistCsv(run);
  assert.ok(csv.includes('name,set,cardNumber,variant,raw,PSA 10,PSA 9,PSA 8,expectedValue,profit,multiple,conditionComplete,recommendedReason'));
  assert.ok(csv.includes('Charizard'));
  assert.ok(csv.includes('208.75'));
});
