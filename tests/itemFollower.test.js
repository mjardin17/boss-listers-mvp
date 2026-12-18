const test = require('node:test');
const assert = require('node:assert/strict');
const {
  initialSteps,
  followerState,
  runItemFollower,
  retryFollowerStep,
  stopSoldFollowers,
  isSold,
} = require('../lib/itemFollower');
const { csvRows, priceAndQuantityMatch, captionWithLink } = require('../lib/itemFollowerRunner');

function baseFollower(steps = initialSteps()) {
  return {
    id: 'follower-id', tenant_id: 'tenant-a', approved_by: 'owner-a', approved_at: new Date().toISOString(),
    approval_scope: 'all_connected', state: 'active', sku: 'SKU-REAL-1', expected_price: 12.5,
    expected_quantity: 1, steps, alert_sent_at: null,
  };
}
function depsFor(follower, { processStep, product = { price: 12.5, quantity: 1, status: 'active' }, storeConnections = [], socialConnections = [] } = {}) {
  const saved = [];
  return {
    saved,
    getFollower: async () => follower,
    getProduct: async () => product,
    listRecords: async () => [],
    listStoreConnections: async () => storeConnections,
    listSocialConnections: async () => socialConnections,
    saveFollower: async (_id, fields) => { Object.assign(follower, fields); saved.push(fields); return follower; },
    listActiveFollowers: async () => [],
    processStep: processStep || (async () => ({ status: 'done', detail: 'Real result verified.' })),
    sleep: async () => {},
  };
}

test('follower starts with all requested store, video, social, and feed steps and exact statuses', () => {
  const steps = initialSteps();
  assert.deepEqual(steps.map((row) => row.key), [
    'store:ebay', 'store:etsy', 'store:amazon', 'store:tiktok', 'store:bonanza', 'store:shopify', 'store:whatnot',
    'commercial', 'social:facebook', 'social:instagram', 'social:youtube', 'social:tiktok', 'social:pinterest', 'social:threads', 'social:twitter', 'shopping_feed',
  ]);
  assert.ok(steps.filter((row) => row.group === 'store' || row.group === 'social').every((row) => row.status === 'not_connected'));
  assert.equal(steps.find((row) => row.key === 'commercial').status, 'waiting');
  assert.equal(steps.find((row) => row.key === 'shopping_feed').status, 'waiting');
});

test('follower uses existing retry helper three times, preserves exact error, and sends one alert', async () => {
  const steps = initialSteps();
  steps.find((row) => row.key === 'commercial').status = 'waiting';
  steps.find((row) => row.key === 'shopping_feed').status = 'waiting';
  const follower = baseFollower(steps);
  let commercialCalls = 0;
  const deps = depsFor(follower, { processStep: async ({ step }) => {
    if (step.key === 'commercial') { commercialCalls += 1; throw new Error('commercial verification: ffmpeg executable unavailable'); }
    return { status: 'done', detail: 'feed row matched' };
  } });
  const result = await runItemFollower(follower.id, deps);
  assert.equal(commercialCalls, 3);
  const failed = result.steps.find((row) => row.key === 'commercial');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.attempts, 3);
  assert.equal(failed.detail, 'commercial verification: ffmpeg executable unavailable');
  assert.ok(result.alert);
  assert.ok(follower.alert_sent_at);
});

test('a failed step is not retried by later scheduled passes after the alert', async () => {
  const steps = initialSteps();
  steps.find((row) => row.key === 'commercial').status = 'failed';
  const follower = baseFollower(steps);
  follower.alert_sent_at = new Date().toISOString();
  let calls = 0;
  const result = await runItemFollower(follower.id, depsFor(follower, { processStep: async () => { calls += 1; return { status: 'done' }; } }));
  assert.equal(calls, 1); // only shopping_feed was still waiting
  assert.equal(result.alert, null);
});

test('retry requires the explicit owner token, same approving owner, and a failed step', async () => {
  const steps = initialSteps();
  steps.find((row) => row.key === 'commercial').status = 'failed';
  const follower = baseFollower(steps);
  follower.alert_sent_at = new Date().toISOString();
  const deps = depsFor(follower);
  await assert.rejects(() => retryFollowerStep({ followerId: follower.id, stepKey: 'commercial', confirm: 'yes', requestUserId: 'owner-a' }, deps), /approval/i);
  await assert.rejects(() => retryFollowerStep({ followerId: follower.id, stepKey: 'commercial', confirm: 'PUBLISH_LIVE', requestUserId: 'member-b' }, deps), /Only the owner/i);
  const result = await retryFollowerStep({ followerId: follower.id, stepKey: 'commercial', confirm: 'PUBLISH_LIVE', requestUserId: 'owner-a' }, deps);
  assert.equal(result.steps.find((row) => row.key === 'commercial').status, 'done');
  assert.equal(follower.alert_sent_at, null);
});

test('follower stops permanently when live stock says the item sold out', async () => {
  const follower = baseFollower();
  let processed = false;
  const deps = depsFor(follower, { product: { price: 12.5, quantity: 0, status: 'active' }, processStep: async () => { processed = true; return { status: 'done' }; } });
  const result = await runItemFollower(follower.id, deps);
  assert.equal(result.state, 'stopped');
  assert.equal(result.stop_reason, 'item_sold');
  assert.equal(processed, false);
  assert.equal(isSold({ quantity: 1, status: 'active' }, [{ status: 'sold' }]), true);
});

test('stock-sync sold-item pass stops sold followers without running publishing steps', async () => {
  const sold = baseFollower();
  sold.sku = 'SOLD-1';
  const live = baseFollower();
  live.id = 'live-follower'; live.sku = 'LIVE-1';
  const saved = [];
  const deps = {
    listActiveFollowers: async () => [sold, live],
    getProduct: async (_tenantId, sku) => sku === 'SOLD-1' ? { quantity: 0, status: 'active' } : { quantity: 1, status: 'active' },
    listRecords: async () => [],
    saveFollower: async (id, fields) => { saved.push({ id, fields }); return fields; },
  };
  const result = await stopSoldFollowers(deps);
  assert.deepEqual(result, { checked: 2, stopped: 1 });
  assert.equal(saved[0].id, sold.id);
  assert.equal(saved[0].fields.state, 'stopped');
  assert.equal(saved[0].fields.stop_reason, 'item_sold');
});

test('follower price/stock comparator and CSV parser use exact values only', () => {
  assert.equal(priceAndQuantityMatch(12.5, 1, 12.5, 1), true);
  assert.equal(priceAndQuantityMatch(12.51, 1, 12.5, 1), false);
  assert.equal(priceAndQuantityMatch(12.5, 2, 12.5, 1), false);
  const rows = csvRows('id,title,price\nSKU-1,"Lamp, blue","12.50 USD"\nSKU-2,"A ""quoted"" title",9.99 USD\n');
  assert.equal(rows[0].title, 'Lamp, blue');
  assert.equal(rows[0].price, '12.50 USD');
  assert.equal(rows[1].title, 'A "quoted" title');
  assert.equal(captionWithLink('A long caption', 'https://shop.example/item', 40), 'A long caption\nhttps://shop.example/item');
});

test('complete follower requires every connected step to finish or be explicitly not connected', () => {
  assert.equal(followerState([{ status: 'done' }, { status: 'not_connected' }]), 'complete');
  assert.equal(followerState([{ status: 'done' }, { status: 'waiting' }]), 'active');
  assert.equal(followerState([{ status: 'done' }, { status: 'failed' }]), 'active');
});
