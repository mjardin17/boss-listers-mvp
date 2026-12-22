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

// Cleanup.
test("cleanup temp dir", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
