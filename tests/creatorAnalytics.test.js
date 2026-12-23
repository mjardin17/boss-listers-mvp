"use strict";
// tests/creatorAnalytics.test.js — one local analytics list: Shelfline stats
// reused, direct APIs where connected, honest blanks otherwise. Network
// mocked (mocks only in tests).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bl-analytics-"));
process.env.DATA_DIR = tmp;
delete process.env.SHELFLINE_URL;
delete process.env.SHELFLINE_KEY;
delete process.env.IG_ACCESS_TOKEN;
delete process.env.FB_ACCESS_TOKEN;
delete process.env.YOUTUBE_ACCESS_TOKEN;
delete process.env.PINTEREST_ACCESS_TOKEN;

const analytics = require("../lib/creatorAnalytics");
const tools = require("../lib/publishMcp/tools");

function makeFetch({ shelflineStats = null, shelflineConfigured = false, igMedia = null, fbPosts = null, ytVideos = null, pins = null } = {}) {
  return async (url, opts = {}) => {
    if (url.includes("/api/stats")) {
      if (!shelflineConfigured) return new Response("{}", { status: 401, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ stats: shelflineStats || [] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("graph.instagram.com") && url.includes("/me/media")) {
      return new Response(JSON.stringify({ data: igMedia }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("graph.facebook.com") && url.includes("/me/posts")) {
      return new Response(JSON.stringify({ data: fbPosts }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("youtube/v3/channels")) {
      return new Response(JSON.stringify({ items: [{ contentDetails: { relatedPlaylists: { uploads: "UU-uploads" } } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("playlistItems")) {
      return new Response(JSON.stringify({ items: [{ contentDetails: { videoId: "vid-1" } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("youtube/v3/videos")) {
      return new Response(JSON.stringify(ytVideos), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("api.pinterest.com/v5/pins")) {
      return new Response(JSON.stringify({ items: pins }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  };
}

test("with nothing connected, every source returns an honest blank row with the reason", async () => {
  const saved = await analytics.gatherAnalytics({ env: {}, fetchImpl: makeFetch() });
  const sites = saved.rows.map((r) => r.site);
  assert.ok(sites.includes("youtube")); // shelfline blank + youtube-api blank
  const yt = saved.rows.find((r) => r.site === "youtube" && r.source === "youtube-api");
  assert.match(yt.error, /not connected/);
  const ig = saved.rows.find((r) => r.site === "instagram");
  assert.match(ig.error, /not connected/);
  const savedView = await analytics.readStore();
  assert.ok(savedView.rows.length >= 4);
});

test("with tokens set, direct rows carry real numbers from the mocked APIs", async () => {
  const env = {
    IG_ACCESS_TOKEN: "ig",
    FB_ACCESS_TOKEN: "fb",
    YOUTUBE_ACCESS_TOKEN: "yt",
    PINTEREST_ACCESS_TOKEN: "pin",
  };
  const fetchImpl = makeFetch({
    igMedia: [{ id: "ig-1", permalink: "https://instagram.com/p/1", like_count: 12, comments_count: 3 }],
    fbPosts: [{ id: "fb-1", permalink_url: "https://facebook.com/1", likes: { summary: { total_count: 30 } }, comments: { summary: { total_count: 5 } } }],
    ytVideos: { items: [{ id: "vid-1", statistics: { viewCount: "1500", likeCount: "90", commentCount: "7" } }] },
    pins: [{ id: "pin-1", metrics: { impression: 900 }, link: "https://pinterest.com/pin/1" }],
  });
  const saved = await analytics.gatherAnalytics({ env, fetchImpl });
  const ig = saved.rows.find((r) => r.postId === "ig-1");
  assert.equal(ig.likes, 12);
  assert.equal(ig.comments, 3);
  assert.equal(ig.views, null); // IG basic read has no view count; honest blank
  const fb = saved.rows.find((r) => r.postId === "fb-1");
  assert.equal(fb.likes, 30);
  assert.equal(fb.comments, 5);
  const yt = saved.rows.find((r) => r.postId === "vid-1");
  assert.equal(yt.views, 1500);
  assert.equal(yt.comments, 7);
  const pin = saved.rows.find((r) => r.postId === "pin-1");
  assert.equal(pin.views, 900);
});

test("Shelfline stats are reused with the draftId join intact", async () => {
  const env = { SHELFLINE_URL: "https://shelfline.example", SHELFLINE_KEY: "k" };
  const fetchImpl = makeFetch({
    shelflineConfigured: true,
    shelflineStats: [{ draftId: "vd-77", site: "youtube", views: 2200, likes: 45, comments: 9, watchTimeSeconds: 3100, link: "https://youtube.com/shorts/x" }],
    igMedia: [],
    fbPosts: [],
    ytVideos: { items: [] },
    pins: [],
  });
  // The shelfline client caches per process; clear before this run.
  const shelfline = require("../lib/shelflineClient");
  shelfline.clearStatsCache();
  const saved = await analytics.gatherAnalytics({ env, fetchImpl });
  const shelfRow = saved.rows.find((r) => r.source === "shelfline" && r.draftId === "vd-77");
  assert.ok(shelfRow, "shelfline row present");
  assert.equal(shelfRow.views, 2200);
  assert.equal(shelfRow.watchTimeSeconds, 3100);
});

test("the MCP post_analytics tool reads the local list", async () => {
  const r = await tools.runTool("post_analytics", {}, { env: process.env, loungeImpl: async () => ({ ok: true }) });
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.analytics));
  assert.ok(r.analytics.some((row) => row.source === "shelfline" || row.source === "youtube-api"));
});

test("listAnalytics filters by draftId", async () => {
  const rows = await analytics.listAnalytics({ draftId: "vd-77" });
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((r) => r.draftId === "vd-77"));
});

test("cleanup temp dir", () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});
