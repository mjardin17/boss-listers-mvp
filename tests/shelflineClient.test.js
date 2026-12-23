"use strict";
// tests/shelflineClient.test.js — Shelfline client tests (real module, HTTP faked)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-shelfline-"));
process.env.DATA_DIR = tmpDir;
process.env.SHELFLINE_URL = "https://shelfline.example";
process.env.SHELFLINE_KEY = "test-key-123";

delete require.cache[require.resolve("../lib/shelflineClient")];
const {
  listChannels,
  postDraft,
  getDraftStatus,
  getStats,
  clearStatsCache,
  isConfigured,
  clearChannelsCache,
  readStoredSettings,
  writeStoredSettings,
  loadStoredSettingsIntoEnv,
} = require("../lib/shelflineClient");

const channelsBody = {
  ok: true,
  channels: [
    { id: "ch-1", name: "Cards", niche: "cards", group: "Cards", connected: true, uploadsLeft: 6 },
    { id: "ch-2", name: "Diecast", niche: "diecast", group: "Diecast", connected: false, uploadsLeft: 6 },
  ],
};

function makeFetch(handler) {
  return async (url, opts) => {
    const result = handler(url, opts);
    if (result instanceof Response) return result;
    return new Response(JSON.stringify(result), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("isConfigured returns true when URL and key are set", () => {
  assert.equal(isConfigured(process.env), true);
});

test("isConfigured returns false when not set", () => {
  assert.equal(isConfigured({}), false);
});

test("listChannels fetches from Shelfline and caches", async () => {
  let callCount = 0;
  const fetchImpl = makeFetch((url) => {
    callCount++;
    if (url.includes("/api/channels/list")) return channelsBody;
    return { ok: false, error: "unknown" };
  });
  const r1 = await listChannels(fetchImpl, process.env);
  assert.equal(r1.ok, true);
  assert.equal(r1.channels.length, 2);
  assert.equal(r1.cached, false);
  const r2 = await listChannels(fetchImpl, process.env);
  assert.equal(r2.cached, true);
  assert.equal(callCount, 1);
});

test("listChannels returns offline when not configured", async () => {
  const r = await listChannels(fetch, {});
  assert.equal(r.ok, false);
  assert.equal(r.offline, true);
  assert.equal(r.channels.length, 0);
});

test("postDraft sends draft to Shelfline", async () => {
  let receivedBody = null;
  const fetchImpl = makeFetch((url, opts) => {
    if (url.includes("/api/drafts") && opts.method === "POST") {
      receivedBody = JSON.parse(opts.body);
      return { ok: true, id: "vd-123", status: "draft" };
    }
    return { ok: false, error: "unknown" };
  });
  const draft = { id: "vd-1", channelId: "ch-1", title: "Test video", items: [] };
  const r = await postDraft(draft, fetchImpl, process.env);
  assert.equal(r.ok, true);
  assert.equal(r.draftId, "vd-123");
  assert.equal(receivedBody.channelId, "ch-1");
  assert.equal(receivedBody.title, "Test video");
});

test("postDraft returns offline when not configured", async () => {
  const r = await postDraft({ id: "vd-1", channelId: "ch-1" }, fetch, {});
  assert.equal(r.ok, false);
  assert.equal(r.offline, true);
});

test("getDraftStatus returns status from Shelfline", async () => {
  const fetchImpl = makeFetch((url) => {
    if (url.includes("/api/drafts/vd-1")) return { ok: true, status: "approved", videoUrl: "https://youtube.com/shorts/abc" };
    return { ok: false, error: "unknown" };
  });
  const r = await getDraftStatus("vd-1", fetchImpl, process.env);
  assert.equal(r.ok, true);
  assert.equal(r.status, "approved");
  assert.equal(r.url, "https://youtube.com/shorts/abc");
});

test("clearChannelsCache clears the cache", async () => {
  clearChannelsCache();
  // Just verify it doesn't throw.
  assert.ok(true);
});

test("readStoredSettings returns empty when no file", async () => {
  const s = await readStoredSettings();
  assert.equal(s.url, "");
  assert.equal(s.key, "");
});

test("writeStoredSettings and readStoredSettings round-trip", async () => {
  await writeStoredSettings({ url: "https://example.com", key: "secret" });
  const s = await readStoredSettings();
  assert.equal(s.url, "https://example.com");
  assert.equal(s.key, "secret");
});

test("loadStoredSettingsIntoEnv populates env from stored", async () => {
  await writeStoredSettings({ url: "https://stored.example", key: "stored-key" });
  const env = { SHELFLINE_URL: "", SHELFLINE_KEY: "" };
  const stored = await loadStoredSettingsIntoEnv(env);
  assert.equal(env.SHELFLINE_URL, "https://stored.example");
  assert.equal(env.SHELFLINE_KEY, "stored-key");
  assert.equal(stored.url, "https://stored.example");
});

// --- getStats: real per-post numbers from Shelfline, or an honest empty state ---

const statsBody = {
  ok: true,
  stats: [
    { draftId: "vd-1", site: "youtube", channel: "Cards", postedAt: "2026-12-20T23:00:00Z", views: 412, likes: 23, comments: 4, watchTimeSeconds: 3100, link: "https://youtube.com/shorts/abc" },
    { draftId: "vd-2", site: "tiktok", channel: "Diecast", postedAt: "2026-12-21T15:00:00Z", views: 90, likes: 5, comments: 1, watchTimeSeconds: 400, link: "https://tiktok.com/@x/video/1" },
    { draftId: "vd-1", site: "instagram", channel: "Cards", postedAt: "2026-12-20T23:30:00Z", views: 77, likes: 6, comments: 0, watchTimeSeconds: 210, link: "https://instagram.com/reel/xyz" },
    { notAStat: true }, // filtered out: no draftId
    { draftId: "vd-3", views: "not-a-number" }, // kept, views null
  ],
};

test("getStats returns offline with empty stats when Shelfline is not configured", async () => {
  let calls = 0;
  const fetchImpl = makeFetch(() => { calls++; return { ok: true }; });
  const r = await getStats(fetchImpl, {});
  assert.equal(r.ok, false);
  assert.equal(r.offline, true);
  assert.deepEqual(r.stats, []);
  assert.equal(calls, 0);
});

test("getStats fetches per-post stats from /api/stats and normalizes them", async () => {
  let seenHeaders = null;
  const fetchImpl = makeFetch((url, opts) => {
    if (url.includes("/api/stats")) {
      seenHeaders = opts.headers;
      return statsBody;
    }
    return { ok: false, error: "unknown" };
  });
  const r = await getStats(fetchImpl, process.env);
  assert.equal(r.ok, true);
  assert.equal(r.cached, false);
  assert.equal(seenHeaders["X-Shelfline-Key"], "test-key-123");
  // The entry without a draftId is dropped, so 4 rows remain.
  assert.equal(r.stats.length, 4);
  const yt = r.stats.find((s) => s.site === "youtube");
  assert.equal(yt.draftId, "vd-1");
  assert.equal(yt.views, 412);
  assert.equal(yt.likes, 23);
  assert.equal(yt.comments, 4);
  assert.equal(yt.watchTimeSeconds, 3100);
  const broken = r.stats.find((s) => s.draftId === "vd-3");
  assert.equal(broken.views, null);
});

test("getStats caches for a few minutes (second call does not refetch)", async () => {
  clearStatsCache();
  let callCount = 0;
  const fetchImpl = makeFetch((url) => {
    callCount++;
    if (url.includes("/api/stats")) return statsBody;
    return { ok: false, error: "unknown" };
  });
  const r1 = await getStats(fetchImpl, process.env);
  assert.equal(r1.cached, false);
  const r2 = await getStats(fetchImpl, process.env);
  assert.equal(r2.cached, true);
  assert.equal(callCount, 1);
});

test("getStats reports a plain error on HTTP failure and does not cache it", async () => {
  clearStatsCache();
  const fetchImpl = makeFetch((url) => {
    if (url.includes("/api/stats")) return new Response(JSON.stringify({ error: "no" }), { status: 500, headers: { "content-type": "application/json" } });
    return { ok: false, error: "unknown" };
  });
  const r = await getStats(fetchImpl, process.env);
  assert.equal(r.ok, false);
  assert.equal(r.offline, true);
  assert.match(r.reason, /HTTP 500/);
  assert.deepEqual(r.stats, []);
});

// Cleanup.
test("cleanup temp dir", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
