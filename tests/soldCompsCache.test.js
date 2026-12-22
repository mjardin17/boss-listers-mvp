const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const CACHE_DIR = path.join(os.tmpdir(), `soldcomps-cache-tests-${crypto.randomUUID()}`);
fs.mkdirSync(CACHE_DIR, { recursive: true });
process.env.SOLDCOMPS_CACHE_DIR = CACHE_DIR;

const { readCachedGrade, writeCachedGrade, clearCachedGrade, listCachedGrades, DEFAULT_REFRESH_AGE_MS } = require('../lib/intake/soldCompsCache');

test('30-day default refresh age', () => {
  assert.equal(DEFAULT_REFRESH_AGE_MS, 30 * 24 * 60 * 60 * 1000);
});

test('miss on empty cache, hit on fresh entry with fetched date', () => {
  const before = readCachedGrade({ cardId: 'set-1', grader: 'PSA', grade: '10' });
  assert.equal(before.hit, false);
  assert.equal(before.stale, false);

  const entry = writeCachedGrade({
    cardId: 'set-1', grader: 'PSA', grade: '10',
    result: { status: 'price_available', market: 125 },
    fetchedAt: new Date().toISOString(),
    creditsCharged: 21,
  });
  assert.equal(entry.cardId, 'set-1');
  assert.ok(fs.existsSync(path.join(CACHE_DIR, crypto.createHash('sha256').update('set-1|PSA|10').digest('hex') + '.json')));

  const hit = readCachedGrade({ cardId: 'set-1', grader: 'PSA', grade: '10' });
  assert.equal(hit.hit, true);
  assert.equal(hit.stale, false);
  assert.equal(hit.result.market, 125);
  assert.equal(hit.creditsCharged, 21);
  assert.ok(hit.fetchedAt);
  assert.equal(typeof hit.ageDays, 'number');
  assert.ok(hit.ageDays < 1);
});

test('entry goes stale after the refresh age', () => {
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  writeCachedGrade({ cardId: 'set-2', grader: 'SGC', grade: '8', result: { market: 3 }, fetchedAt: old });
  const hit = readCachedGrade({ cardId: 'set-2', grader: 'SGC', grade: '8' });
  assert.equal(hit.hit, true);
  assert.equal(hit.stale, true);
  assert.equal(Math.round(hit.ageDays), 31);
});

test('custom maxAgeMs and stale boundary', () => {
  const ms = 7 * 24 * 60 * 60 * 1000;
  const sixDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
  writeCachedGrade({ cardId: 'set-3', grader: 'PSA', grade: '9', result: { market: 4 }, fetchedAt: sixDaysAgo });
  assert.equal(readCachedGrade({ cardId: 'set-3', grader: 'PSA', grade: '9', maxAgeMs: ms }).stale, false);
  assert.equal(readCachedGrade({ cardId: 'set-3', grader: 'PSA', grade: '9', maxAgeMs: 24 * 60 * 60 * 1000 }).stale, true);
});

test('clearCachedGrade removes the entry', () => {
  writeCachedGrade({ cardId: 'set-4', grader: 'BGS', grade: '7', result: { market: 9 }, fetchedAt: new Date().toISOString() });
  assert.equal(readCachedGrade({ cardId: 'set-4', grader: 'BGS', grade: '7' }).hit, true);
  assert.equal(clearCachedGrade({ cardId: 'set-4', grader: 'BGS', grade: '7' }), true);
  assert.equal(readCachedGrade({ cardId: 'set-4', grader: 'BGS', grade: '7' }).hit, false);
  assert.equal(clearCachedGrade({ cardId: 'set-4', grader: 'BGS', grade: '7' }), false);
});

test('listCachedGrades returns all cached entries', () => {
  writeCachedGrade({ cardId: 'set-a', grader: 'PSA', grade: '10', result: {}, fetchedAt: new Date().toISOString() });
  writeCachedGrade({ cardId: 'set-b', grader: 'PSA', grade: '9', result: {}, fetchedAt: new Date().toISOString() });
  const listed = listCachedGrades();
  const keys = listed.map((e) => `${e.cardId}|${e.grader}|${e.grade}`).sort();
  assert.ok(keys.includes('set-a|PSA|10'));
  assert.ok(keys.includes('set-b|PSA|9'));
});
