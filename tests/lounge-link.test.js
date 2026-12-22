"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const { postLoungeActivity, readLoungeActivity, scrubText } = require("../lib/buddy/loungeActivity");

test("postLoungeActivity posts sanitized payload with X-Activity-Token", async () => {
  let captured = null;
  const fakeFetch = async (url, opts) => {
    captured = { url, opts };
    return { ok: true, status: 201, json: async () => ({ id: 42, stored: true }) };
  };

  const res = await postLoungeActivity(
    {
      source: "bosslisters-stock-sync",
      kind: "stock_sync",
      title: "Stock sync: 92 checked",
      text: "Buyer alice@example.com token sk-1234567890abcdef",
      outcome: "worked",
      link: "/stock",
    },
    { env: { BUDDY_LOUNGE_URL: "http://127.0.0.1:3300", ACTIVITY_TOKEN: "secret-tok" }, fetchImpl: fakeFetch },
  );

  assert.equal(res.ok, true);
  assert.equal(res.id, 42);
  assert.equal(captured.url, "http://127.0.0.1:3300/api/activity");
  assert.equal(captured.opts.headers["X-Activity-Token"], "secret-tok");
  const body = JSON.parse(captured.opts.body);
  assert.equal(body.outcome, "worked");
  assert.doesNotMatch(body.text, /alice@example\.com/);
  assert.doesNotMatch(body.text, /sk-1234567890abcdef/);
});

test("postLoungeActivity skips quietly when Lounge is unreachable", async () => {
  const res = await postLoungeActivity(
    { title: "Test event", outcome: "worked" },
    { fetchImpl: async () => { throw new Error("ECONNREFUSED"); } },
  );
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
});

test("readLoungeActivity fetches /api/activity/notes and handles offline gracefully", async () => {
  const okRes = await readLoungeActivity(
    { limit: 10 },
    {
      env: { ACTIVITY_TOKEN: "tok" },
      fetchImpl: async (url, opts) => {
        assert.match(url, /\/api\/activity\/notes\?limit=10$/);
        assert.equal(opts.headers["X-Activity-Token"], "tok");
        return {
          ok: true,
          json: async () => ({ activity: [{ id: 1, title: "Sync" }], notes: [{ id: 2, text: "Rule" }], unprocessed: 1 }),
        };
      },
    },
  );
  assert.equal(okRes.available, true);
  assert.equal(okRes.activity.length, 1);
  assert.equal(okRes.notes.length, 1);

  const downRes = await readLoungeActivity({}, { fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  assert.equal(downRes.available, false);
  assert.deepEqual(downRes.activity, []);
  assert.deepEqual(downRes.notes, []);
});

test("scrubText strips Bearer and token formats", () => {
  const cleaned = scrubText("Authorization: Bearer abc.def.ghi sk-secret123456");
  assert.doesNotMatch(cleaned, /abc\.def\.ghi/);
  assert.doesNotMatch(cleaned, /sk-secret123456/);
});
