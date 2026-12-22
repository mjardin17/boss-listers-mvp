const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = path.join(os.tmpdir(), `card-brain-tests-${crypto.randomUUID()}`);
const fsSync = require('node:fs');
fsSync.mkdirSync(DATA_DIR, { recursive: true });
// Fresh credit state for every test run so sold-comps lookups are not blocked by prior usage.
fsSync.writeFileSync(path.join(DATA_DIR, 'soldcomps-credits.json'), JSON.stringify({ used: 0, lastReset: new Date().toISOString() }));
process.env.CARD_BRAIN_DATA_DIR = DATA_DIR;
process.env.INTAKE_FILE = path.join(DATA_DIR, 'intake.json');
process.env.CARDBRAIN_SOLD_COMPS_API_KEY = '';
process.env.CARDBRAIN_SOLD_COMPS_API_URL = '';
process.env.PRICECHARTING_API_TOKEN = '';
process.env.SOLDCOMPS_API_KEY = '';
const { tcgdexPrice, robustMedian, withoutOutliers, getCardSourcePrices, GRADERS, GRADES } = require('../lib/cardBrainPricing');
const { soldCompsGrade, creditStatus, attribution, psaPriceGuideNote } = require('../lib/intake/soldComps');
const { validateRules, calculateOfferItem } = require('../lib/cardBrainOffers');
const { isProhibitedForSale } = require('../lib/cardSaleSafety');
const { createBatch, startBatchUpload, appendBatchUpload, completeBatchUpload, getBatch, getBatchImage } = require('../lib/cardBrainBatch');
const { emptyCardFields } = require('../lib/cardFields');

test('TCGdex raw price uses the exact visible variant and never picks another foil tier', () => {
  const source = { pricing: { tcgplayer: { normal: { marketPrice: 1.25 }, holofoil: { marketPrice: 8 }, reverseHolofoil: { marketPrice: 3.5 } } } };
  assert.equal(tcgdexPrice(source, { variant: 'reverse holo' }), 3.5);
  assert.equal(tcgdexPrice(source, { variant: 'holo' }), 8);
  assert.equal(tcgdexPrice(source, { variant: 'normal' }), 1.25);
  assert.equal(tcgdexPrice(source, { variant: null }), null);
});

test('TCGdex parser rejects missing, zero, and malformed price data', () => {
  assert.equal(tcgdexPrice({}, { variant: 'normal' }), null);
  assert.equal(tcgdexPrice({ pricing: { tcgplayer: { normal: { marketPrice: 0 } } } }, { variant: 'normal' }), null);
  assert.equal(tcgdexPrice({ pricing: { tcgplayer: { normal: { marketPrice: 'not a price' } } } }, { variant: 'normal' }), null);
});

test('robust median trims extreme outliers only when enough completed sales exist', () => {
  assert.equal(robustMedian([10, 11, 10, 500]), 10);
  assert.deepEqual(withoutOutliers([10, 11, 10, 500]), [10, 11, 10]);
  assert.equal(robustMedian([10, 20, 30]), 20);
  assert.equal(robustMedian([]), null);
});

test('offer percentage validation enforces complete ranges and bounds', () => {
  assert.deepEqual(validateRules({ rawLowPercent: 60, rawHighPercent: 75, gradedLowPercent: 50, gradedHighPercent: 70, bulkLowPercent: 20, bulkHighPercent: 35 }), { rawLowPercent: 60, rawHighPercent: 75, gradedLowPercent: 50, gradedHighPercent: 70, bulkLowPercent: 20, bulkHighPercent: 35 });
  assert.throws(() => validateRules({ rawLowPercent: 80, rawHighPercent: 70, gradedLowPercent: 1, gradedHighPercent: 2, bulkLowPercent: 1, bulkHighPercent: 2 }), /low not greater/);
  assert.throws(() => validateRules({ rawLowPercent: 0, rawHighPercent: 101, gradedLowPercent: 1, gradedHighPercent: 2, bulkLowPercent: 1, bulkHighPercent: 2 }), /between 0 and 100/);
});

test('buy offer uses configured percentages on actual low value and flags condition', () => {
  const item = { id: 'i-1', ordinal: 1, filename: 'front.png', identification: { status: 'confirmed', fields: { ...emptyCardFields(), set: 'Example Set', cardNumber: '7', variant: 'normal', graded: false } }, prices: { combined: { lowConfidenceValue: 10, sources: ['tcgdex'] } } };
  const rules = { rawLowPercent: 60, rawHighPercent: 75, gradedLowPercent: 50, gradedHighPercent: 70, bulkLowPercent: 20, bulkHighPercent: 35 };
  const offer = calculateOfferItem(item, rules, 'raw');
  assert.equal(offer.status, 'range_only');
  assert.equal(offer.offerLow, 6);
  assert.equal(offer.offerHigh, 7.5);
  assert.equal(offer.conditionReviewRequired, true);
  assert.equal(offer.possibleFake, null);
});

test('graded offer requires an exact grade, and raw price is not used as a graded value', () => {
  const rules = { rawLowPercent: 50, rawHighPercent: 60, gradedLowPercent: 40, gradedHighPercent: 50, bulkLowPercent: 20, bulkHighPercent: 30 };
  const item = { id: 'g', ordinal: 1, identification: { status: 'confirmed', fields: { set: 'Set', cardNumber: '1', graded: false } }, prices: { combined: { lowConfidenceValue: 100 } } };
  assert.equal(calculateOfferItem(item, rules, 'graded').status, 'grade_review_required');
  item.identification.fields = { set: 'Set', cardNumber: '1', graded: true, gradingCompany: 'PSA', grade: '9' };
  assert.equal(calculateOfferItem(item, rules, 'raw').status, 'grade_review_required');
});

test('buy offer refuses unknown identity or missing source prices and never fabricates a number', () => {
  const rules = { rawLowPercent: 50, rawHighPercent: 60, gradedLowPercent: 50, gradedHighPercent: 60, bulkLowPercent: 20, bulkHighPercent: 30 };
  const unknown = calculateOfferItem({ id: 'u', ordinal: 1, identification: { status: 'needs_review', fields: emptyCardFields() } }, rules, 'raw');
  assert.equal(unknown.status, 'review_required');
  assert.equal(unknown.offerLow, null);
  const noPrice = calculateOfferItem({ id: 'n', ordinal: 2, identification: { status: 'confirmed', fields: { set: 'X', cardNumber: '1', graded: false } }, prices: null }, rules, 'raw');
  assert.equal(noPrice.status, 'price_unavailable');
  assert.equal(noPrice.offerHigh, null);
});

test('Base Set 2 Charizard 4/130 is categorically excluded from sale calculations', () => {
  assert.equal(isProhibitedForSale({ set: 'Base Set 2', cardNumber: '4' }), true);
  assert.equal(isProhibitedForSale({ set: 'base2', cardNumber: '4/130' }), true);
  assert.equal(isProhibitedForSale({ set: 'Base Set', cardNumber: '4' }), false);
  const blocked = calculateOfferItem({ id: 'c', ordinal: 1, identification: { status: 'confirmed', cardId: 'base2-4', fields: { set: 'Base Set 2', cardNumber: '4', name: 'Charizard' } }, prices: { combined: { lowConfidenceValue: 100 } } }, {}, 'raw');
  assert.equal(blocked.excluded, true);
  assert.equal(blocked.offerLow, null);
});

test('source-price bundle does not mix raw and graded sold comps', async () => {
  const result = await getCardSourcePrices({ set: 'Missing Set', cardNumber: '404', variant: 'normal', graded: false }, null, { fetchImpl: async () => ({ ok: false, status: 404 }) });
  assert.equal(result.combined.market, null);
  assert.equal(result.combined.lowConfidenceValue, null);
  assert.deepEqual(result.combined.sources, []);
  for (const grader of GRADERS) {
    for (const grade of GRADES) {
      assert.equal(result.soldComps.all[grader][grade].status, 'unavailable');
      assert.equal(result.soldComps.all[grader][grade].market, null);
    }
  }
});

test('sold-comp aggregation uses exact raw/grade slot and outlier-trimmed low basis', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'unit-test-key';
  const calls = [];
  const response = await getCardSourcePrices({ set: 'Set', cardNumber: '4', variant: 'normal', graded: true, gradingCompany: 'PSA', grade: '10' }, 'set-4', { fetchImpl: async (input) => {
    const url = new URL(input); calls.push(url.searchParams.get('q'));
    return { ok: true, json: async () => ({ items: [1, 2, 3, 1000].map((price) => ({ sold_price: { value: price, currency: 'USD' }, sold_at: '2026-01-01', flags: [] })), credits: { charged: 40 }, count: 4, stats: {}, window_days: 90 }) };
  } });
  if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  assert.deepEqual(response.combined.sources, ['soldcomps']);
  assert.equal(response.combined.market, 2);
  assert.equal(response.combined.lowConfidenceValue, 2);
  assert.equal(response.soldComps.selected?.status, 'price_available');
  assert.equal(response.soldComps.selected.market, 2);
  assert.ok(calls.some((q) => String(q).includes('PSA 10')), `SoldComps keyword query made: ${JSON.stringify(calls)}`);
  assert.deepEqual(GRADERS, ['PSA', 'BGS', 'CGC', 'SGC']);
  assert.deepEqual(GRADES, ['10', '9', '8', '7']);
  assert.equal(GRADERS.length * GRADES.length, 16);
  for (const grader of GRADERS) {
    assert.equal(Object.keys(response.soldComps.all[grader]).length, GRADES.length);
    assert.equal(Object.keys(response.pricecharting[grader]).length, GRADES.length);
    for (const grade of GRADES) {
      assert.ok(calls.some((q) => String(q).includes(`${grader} ${grade}`)), `SoldComps requested ${grader} ${grade}`);
      assert.equal(response.soldComps.all[grader][grade].status, 'price_available', `${grader} ${grade} mock sales are surfaced`);
      assert.equal(response.soldComps.all[grader][grade].count, 4);
      assert.equal(response.soldComps.all[grader][grade].credits_charged, 40);
    }
  }
  assert.ok(response.creditStatus.used > 0, 'credits are tracked');
});

test('grade 7 sold-comp selection stays on the exact confirmed grader and grade', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'unit-test-key';
  try {
    const result = await getCardSourcePrices({ set: 'Set', cardNumber: '4', variant: 'normal', graded: true, gradingCompany: 'BGS', grade: '7' }, 'set-4', { fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.hostname === 'api.tcgdex.net') return { ok: false, status: 404 };
      return { ok: true, json: async () => ({ items: [{ sold_price: { value: 77, currency: 'USD' }, sold_at: '2026-01-01', flags: [] }], credits: { charged: 21 }, count: 1, stats: {}, window_days: 90 }) };
    } });
    assert.equal(result.soldComps.all.BGS['7'].market, 77);
    assert.equal(result.combined.market, 77);
    assert.deepEqual(result.combined.sources, ['soldcomps']);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('soldCompsGrade success: returns median of sold sales with count and source', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'test-key-success';
  try {
    const result = await soldCompsGrade({
      fields: { set: 'Base Set', cardNumber: '4', name: 'Charizard' },
      grader: 'PSA',
      grade: '10',
      fetchImpl: async () => ({ ok: true, json: async () => ({ items: [{ sold_price: { value: 125, currency: 'USD' }, sold_at: '2026-01-15', flags: [] }], credits: { charged: 21 }, count: 1, stats: {}, window_days: 90 }) }),
    });
    assert.equal(result.status, 'price_available');
    assert.equal(result.market, 125);
    assert.equal(result.count, 1);
    assert.equal(result.source, 'soldcomps');
    assert.equal(result.grader, 'PSA');
    assert.equal(result.grade, '10');
    assert.equal(result.credits_charged, 21);
    assert.match(result.explanation, /completed sale/);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('soldCompsGrade empty: no completed sales returns unavailable', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'test-key-empty';
  try {
    const result = await soldCompsGrade({
      fields: { set: 'Base Set', cardNumber: '4', name: 'Charizard' },
      grader: 'PSA',
      grade: '10',
      fetchImpl: async () => ({ ok: true, json: async () => ({ items: [], credits: { charged: 20 }, count: 0, stats: {}, window_days: 90 }) }),
    });
    assert.equal(result.status, 'unavailable');
    assert.equal(result.market, null);
    assert.equal(result.count, 0);
    assert.equal(result.credits_charged, 20);
    assert.match(result.explanation, /No completed sales found/);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('soldCompsGrade bad key: 401 returns invalid key message', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'bad-key';
  try {
    const result = await soldCompsGrade({
      fields: { set: 'Base Set', cardNumber: '4', name: 'Charizard' },
      grader: 'PSA',
      grade: '10',
      fetchImpl: async () => ({ ok: false, status: 401 }),
    });
    assert.equal(result.status, 'unavailable');
    assert.match(result.explanation, /Invalid SoldComps API key/);
    assert.equal(result.credits_charged, 0);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('soldCompsGrade no key: returns unavailable with setup message', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  delete process.env.SOLDCOMPS_API_KEY;
  try {
    const result = await soldCompsGrade({ fields: { set: 'Set', cardNumber: '1' }, grader: 'PSA', grade: '10' });
    assert.equal(result.status, 'unavailable');
    assert.match(result.explanation, /SOLDCOMPS_API_KEY is not configured/);
    assert.equal(result.credits_charged, 0);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('soldCompsGrade over-limit: stops before monthly credit limit', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'test-key-overlimit';
  const fetchMock = async () => ({ ok: true, json: async () => ({ items: [{ sold_price: { value: 10, currency: 'USD' }, sold_at: '2026-01-01', flags: [] }], credits: { charged: 21 }, count: 1, stats: {}, window_days: 90 }) });
  try {
    // Consume enough credits to trigger the over-limit guard (used >= 1760 of 1800 usable).
    // Each lookup charges 21 credits; 90 lookups = 1890 credits, well past the 1760 threshold.
    for (let i = 0; i < 90; i++) {
      await soldCompsGrade({ fields: { set: 'Set', cardNumber: '1' }, grader: 'PSA', grade: '10', fetchImpl: fetchMock });
    }
    const result = await soldCompsGrade({ fields: { set: 'Set', cardNumber: '1' }, grader: 'PSA', grade: '10', fetchImpl: fetchMock });
    assert.equal(result.status, 'unavailable');
    assert.match(result.explanation, /Monthly SoldComps credit limit reached/);
    assert.equal(result.credits_charged, 0);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('attribution and psaPriceGuideNote return required strings', () => {
  assert.match(attribution(), /Sold data by SoldComps.io/);
  assert.match(attribution(), /soldcomps\.io/);
  assert.match(psaPriceGuideNote(), /public API/);
});

test('creditStatus returns used, limit, remaining', () => {
  const status = creditStatus();
  assert.equal(status.limit, 2000);
  assert.equal(status.usable, 1800);
  assert.ok(typeof status.used === 'number');
  assert.ok(typeof status.remaining === 'number');
  assert.ok(typeof status.pctUsed === 'number');
});

test('Card Brain price grid renders grades 10, 9, 8, 7 in that order', async () => {
  const page = await fs.readFile(path.join(__dirname, '..', 'app/card-brain/page.tsx'), 'utf8');
  assert.match(page, /CARD_BRAIN_GRADES = \["10", "9", "8", "7"\]/);
  assert.match(page, /CARD_BRAIN_GRADES\.map\(\(grade\)/);
});

test('PriceCharting Grade 7-7.5 tier stays blank for every grader with the same non-substitution explanation', async () => {
  const oldToken = process.env.PRICECHARTING_API_TOKEN;
  const oldKey = process.env.CARDBRAIN_SOLD_COMPS_API_KEY;
  const oldUrl = process.env.CARDBRAIN_SOLD_COMPS_API_URL;
  process.env.PRICECHARTING_API_TOKEN = 'unit-test-pricecharting-token';
  delete process.env.CARDBRAIN_SOLD_COMPS_API_KEY;
  delete process.env.CARDBRAIN_SOLD_COMPS_API_URL;
  try {
    const result = await getCardSourcePrices({}, null, { fetchImpl: async () => { throw new Error('No provider call expected without card identity.'); } });
    const explanation = result.pricecharting.PSA['7'].explanation;
    assert.match(explanation, /intentionally left blank rather than substituting another grade/i);
    for (const grader of GRADERS) {
      assert.equal(result.pricecharting[grader]['7'].status, 'unavailable');
      assert.equal(result.pricecharting[grader]['7'].market, null);
      assert.equal(result.pricecharting[grader]['7'].explanation, explanation);
    }
  } finally {
    if (oldToken === undefined) delete process.env.PRICECHARTING_API_TOKEN; else process.env.PRICECHARTING_API_TOKEN = oldToken;
    if (oldKey === undefined) delete process.env.CARDBRAIN_SOLD_COMPS_API_KEY; else process.env.CARDBRAIN_SOLD_COMPS_API_KEY = oldKey;
    if (oldUrl === undefined) delete process.env.CARDBRAIN_SOLD_COMPS_API_URL; else process.env.CARDBRAIN_SOLD_COMPS_API_URL = oldUrl;
  }
});

test('durable upload stages bounded chunks, resumes by index, and isolates tenants', async (t) => {
  t.after(async () => { await fs.rm(DATA_DIR, { recursive: true, force: true }); });
  const started = await startBatchUpload({ tenantId: 'tenant-a', total: 2, purpose: 'buy_offer' });
  const first = await appendBatchUpload({ tenantId: 'tenant-a', uploadId: started.uploadId, files: [{ index: 0, name: 'front-1.png', mime: 'image/png', bytes: Buffer.from('first') }] });
  assert.equal(first.received, 1);
  await assert.rejects(() => completeBatchUpload({ tenantId: 'tenant-a', uploadId: started.uploadId }), /incomplete/);
  await appendBatchUpload({ tenantId: 'tenant-a', uploadId: started.uploadId, files: [{ index: 1, name: 'front-2.png', mime: 'image/png', bytes: Buffer.from('second'), backMime: 'image/png', backBytes: Buffer.from('back') }] });
  const batch = await completeBatchUpload({ tenantId: 'tenant-a', uploadId: started.uploadId });
  assert.equal((await completeBatchUpload({ tenantId: 'tenant-a', uploadId: started.uploadId })).id, batch.id);
  assert.equal(batch.purpose, 'buy_offer');
  assert.equal(batch.total, 2);
  assert.equal('imagePath' in batch.items[0], false);
  assert.equal(await getBatch('tenant-b', batch.id), null);
  const image = await getBatchImage('tenant-a', batch.id, batch.items[1].id, 'back');
  assert.equal(image.mime, 'image/png');
  assert.equal(image.bytes.toString(), 'back');
});

test('small direct batch queue is tenant isolated and hides storage paths', async () => {
  const batch = await createBatch({ tenantId: 'tenant-c', files: [{ name: 'one.jpg', mime: 'image/jpeg', bytes: Buffer.from('photo-bytes') }] });
  assert.equal(batch.status, 'queued');
  assert.equal(batch.total, 1);
  assert.equal('imagePath' in batch.items[0], false);
  assert.equal('backPath' in batch.items[0], false);
  assert.equal(await getBatch('tenant-d', batch.id), null);
  assert.equal((await getBatch('tenant-c', batch.id)).items[0].filename, 'one.jpg');
});
