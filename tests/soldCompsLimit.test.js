const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// Fresh, isolated credit state so other test files (which exhaust the shared
// data/ credit file) cannot block these lookups.
const TMP_DIR = path.join(os.tmpdir(), `soldcomps-limit-tests-${crypto.randomUUID()}`);
fs.mkdirSync(TMP_DIR, { recursive: true });
process.env.INTAKE_FILE = path.join(TMP_DIR, 'intake.json');
process.env.SOLDCOMPS_CACHE_DIR = path.join(TMP_DIR, 'cache');
fs.mkdirSync(process.env.SOLDCOMPS_CACHE_DIR, { recursive: true });

const { soldCompsGrade, creditStatus, usageStatus, DEFAULT_LIMIT, MAX_CREDITS_PER_SEARCH } = require('../lib/intake/soldComps');

test('DEFAULT_LIMIT is 1 so each lookup costs about 21 credits (20 search + 1 sale returned)', () => {
  assert.equal(DEFAULT_LIMIT, 1);
  assert.equal(MAX_CREDITS_PER_SEARCH, 21);
  const status = creditStatus();
  assert.equal(status.limit, 2000);
  assert.equal(status.usable, 1800);
});

test('soldCompsGrade sends limit=1 and reads median/low/high/count from stats, never from items', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'test-key-stats';
  const calls = [];
  // Stats cover all 140 matching sales; only 1 item is returned priced at 999.
  // If items were used, market would be 999 — asserting 55 proves stats win.
  try {
    const result = await soldCompsGrade({
      fields: { set: 'Base Set', cardNumber: '4', name: 'Charizard' },
      grader: 'PSA',
      grade: '10',
      fetchImpl: async (input) => {
        const url = new URL(input);
        calls.push(url);
        return {
          ok: true,
          json: async () => ({
            items: [{ sold_price: { value: 999, currency: 'USD' }, sold_at: '2026-06-01', flags: [] }],
            credits: { charged: 21 },
            count: 1,
            stats: { median: 55, low: 45, high: 70, count: 140 },
            window_days: 90,
          }),
        };
      },
    });
    assert.equal(result.status, 'price_available');
    assert.equal(result.source, 'soldcomps');
    assert.equal(result.grader, 'PSA');
    assert.equal(result.grade, '10');
    assert.equal(result.market, 55);
    assert.equal(result.low, 45);
    assert.equal(result.high, 70);
    assert.equal(result.count, 140);
    assert.equal(result.credits_charged, 21);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].searchParams.get('q'), 'Charizard Base Set 4 PSA 10');
    assert.equal(calls[0].searchParams.get('limit'), '1');
    assert.equal(calls[0].searchParams.get('days'), '90');
    assert.match(result.explanation, /140 total/);
    assert.match(result.explanation, /Stats from SoldComps.io/);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('soldCompsGrade falls back to items only when stats are absent', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'test-key-legacy';
  try {
    const result = await soldCompsGrade({
      fields: { set: 'Set', cardNumber: '1' },
      grader: 'BGS',
      grade: '9',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          items: [{ sold_price: { value: 10, currency: 'USD' }, sold_at: '2026-02-01', flags: [] }],
          credits: { charged: 21 },
          count: 0,
          stats: {},
          window_days: 90,
        }),
      }),
    });
    assert.equal(result.status, 'price_available');
    assert.equal(result.market, 10);
    assert.equal(result.count, 1);
    assert.match(result.explanation, /legacy items fallback/);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('usageStatus reads the free GET /v1/usage balance', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  process.env.SOLDCOMPS_API_KEY = 'test-key-usage';
  try {
    const usage = await usageStatus({
      fetchImpl: async (input) => {
        const url = new URL(input);
        assert.equal(url.pathname, '/v1/usage');
        assert.equal(url.hostname, 'www.soldcomps.io');
        return { ok: true, json: async () => ({ used: 420, limit: 2000 }) };
      },
    });
    assert.equal(usage.ok, true);
    assert.equal(usage.used, 420);
    assert.equal(usage.limit, 2000);
    assert.equal(usage.remaining, 1580);
    assert.equal(usage.pctUsed, 21);
    assert.equal(usage.error, null);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});

test('usageStatus with no key is off and free', async () => {
  const oldKey = process.env.SOLDCOMPS_API_KEY;
  delete process.env.SOLDCOMPS_API_KEY;
  try {
    const usage = await usageStatus();
    assert.equal(usage.ok, false);
    assert.equal(usage.used, 0);
    assert.equal(usage.remaining, 0);
    assert.match(usage.error, /SOLDCOMPS_API_KEY/);
  } finally {
    if (oldKey === undefined) delete process.env.SOLDCOMPS_API_KEY; else process.env.SOLDCOMPS_API_KEY = oldKey;
  }
});
