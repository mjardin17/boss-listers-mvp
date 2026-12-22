const test = require('node:test');
const assert = require('node:assert/strict');
const { consensusForSlot, weightedMedian } = require('../lib/priceConsensus');

function source(name, value, date, salesCount, weight = 1) {
  return { name, label: name, value, date, salesCount, weight, terms: {}, explanation: '', status: 'price_available' };
}

test('weighted median honors weights', () => {
  assert.equal(weightedMedian([{ value: 10, weight: 1 }, { value: 20, weight: 1 }]), 15);
  assert.equal(weightedMedian([{ value: 10, weight: 9 }, { value: 20, weight: 1 }]), 10);
  assert.equal(weightedMedian([]), null);
  assert.equal(weightedMedian([{ value: 5, weight: 0 }]), null);
});

test('no sources → None confidence, blank value, never guesses', () => {
  const out = consensusForSlot({ sources: [], slot: 'PSA 10' });
  assert.equal(out.value, null);
  assert.equal(out.confidence, 'None');
  assert.equal(out.spread, null);
  assert.equal(out.disagree, false);
  assert.equal(out.count, 0);
  assert.match(out.methodology, /No usable sources/);
});

test('one source → Low confidence', () => {
  const out = consensusForSlot({ sources: [source('soldcomps', 100, '2026-12-01', 40, 3)], slot: 'PSA 10' });
  assert.equal(out.value, 100);
  assert.equal(out.confidence, 'Low');
  assert.equal(out.count, 1);
});

test('two sources → Medium confidence with spread', () => {
  const out = consensusForSlot({
    sources: [source('soldcomps', 100, '2026-12-01', 40, 3), source('ownSales', 110, '2026-12-05', 4, 3)],
    slot: 'PSA 10',
  });
  assert.equal(out.confidence, 'Medium');
  assert.deepEqual(out.spread, [100, 110]);
  assert.equal(out.disagree, false);
  assert.equal(out.spreadPct, 9.5); // (110-100) / weighted median 105
  assert.equal(out.value, 105);
});

test('three agreeing sources → High confidence', () => {
  const out = consensusForSlot({
    sources: [
      source('soldcomps', 100, '2026-12-01', 40, 3),
      source('ownSales', 105, '2026-12-05', 4, 3),
      source('tcgdex', 98, null, null, 2),
    ],
    slot: 'PSA 10',
  });
  assert.equal(out.confidence, 'High');
  assert.deepEqual(out.spread, [98, 105]);
});

test('three sources disagreeing over 30% → Medium and flagged', () => {
  const out = consensusForSlot({
    sources: [source('soldcomps', 100, '2026-12-01', 40, 5), source('ownSales', 150, '2026-12-05', 4, 3), source('tcgdex', 140, null, null, 1)],
    slot: 'PSA 10',
  });
  assert.equal(out.confidence, 'Medium');
  assert.equal(out.disagree, true);
  assert.equal(out.spreadPct, 50);
  assert.match(out.confidenceReason, /30%/);
});

test('sources older than 90 days are dropped', () => {
  const out = consensusForSlot({
    sources: [
      source('soldcomps', 100, '2026-08-01', 40, 3),
      source('ownSales', 105, '2026-12-05', 4, 3),
    ],
    slot: 'PSA 10',
    now: new Date('2026-12-22').getTime(),
  });
  assert.equal(out.count, 1);
  assert.equal(out.value, 105);
  assert.equal(out.dropped.length, 1);
  assert.match(out.dropped[0].reason, /older than 90/);
});

test('sources with fewer than 3 sales are dropped', () => {
  const out = consensusForSlot({
    sources: [source('soldcomps', 100, '2026-12-01', 2, 3), source('ownSales', 105, '2026-12-05', 4, 3)],
    slot: 'PSA 10',
  });
  assert.equal(out.count, 1);
  assert.equal(out.value, 105);
  assert.match(out.dropped[0].reason, /only 2 sale/);
});

test('guide sources with no sales count are not dropped by the sales rule', () => {
  const out = consensusForSlot({
    sources: [source('tcgdex', 90, null, null, 2), source('soldcomps', 100, '2026-12-01', 40, 3)],
    slot: 'PSA 10',
  });
  assert.equal(out.count, 2);
});

test('spread sentence renders min to max across N sources', () => {
  const out = consensusForSlot({
    sources: [source('a', 40, '2026-12-01', 10, 1), source('b', 55, '2026-12-01', 10, 1)],
    slot: 'raw',
  });
  assert.deepEqual(out.spread, [40, 55]);
  assert.equal(out.spreadPct, 31.6);
});
