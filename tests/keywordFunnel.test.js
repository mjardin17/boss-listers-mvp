"use strict";
// tests/keywordFunnel.test.js — keyword funnel: per-post switch, caps, no
// double replies, abuse skips, rule citations, mocked Graph API (mocks only
// in tests).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bl-funnel-"));
process.env.DATA_DIR = tmp;
delete process.env.KEYWORD_FUNNEL_MAX_PER_HOUR;

const log = require("../lib/keywordFunnel/log");
const funnel = require("../lib/keywordFunnel/funnel");
const { reportPerPlatform, RULES } = require("../lib/keywordFunnel/rules");

function graphMock({ comments = [], replyFail = null, dmFail = null } = {}) {
  const calls = [];
  const impl = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (opts.method === "GET" && /\/comments\?/.test(url)) {
      return new Response(JSON.stringify({ data: comments }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (opts.method === "POST" && /\/replies$/.test(url)) {
      if (replyFail) return new Response(JSON.stringify({ error: { message: replyFail } }), { status: 400, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ id: "reply-1" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (opts.method === "POST" && /\/messages$/.test(url)) {
      if (dmFail) return new Response(JSON.stringify({ error: { message: dmFail } }), { status: 400, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ recipient_id: "dm-1" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: { message: "unexpected call" } }), { status: 400, headers: { "content-type": "application/json" } });
  };
  return { impl, calls };
}

const envBase = {
  ...process.env,
  IG_ACCESS_TOKEN: "ig-token",
  FB_ACCESS_TOKEN: "fb-token",
  IG_MESSAGING_ENABLED: "false",
  FB_MESSAGING_ENABLED: "false",
};

test("every platform's rule report carries the rule text and an official URL", () => {
  const report = reportPerPlatform();
  const platforms = report.map((r) => r.platform);
  assert.deepEqual(platforms.sort(), ["facebook", "instagram", "tiktok"]);
  for (const r of report) {
    for (const cap of [r.publicReply, r.privateReply, r.dmOutsideWindow]) {
      assert.ok(cap.rule && cap.rule.length > 30, `${r.platform} rule text present`);
      assert.match(cap.sourceUrl, /^https:\/\/(developers\.|www\.tiktok\.com)/, `${r.platform} official URL`);
    }
  }
  assert.equal(RULES.instagram.privateReply.allowed, "conditional");
  assert.equal(RULES.tiktok.privateReply.allowed, false);
});

test("keyword matching is word-boundary and case-insensitive", () => {
  assert.equal(funnel.matchesKeyword("LINK please", "LINK"), true);
  assert.equal(funnel.matchesKeyword("i want the LINK!", "LINK"), true);
  assert.equal(funnel.matchesKeyword("linkedin is great", "LINK"), false);
  assert.equal(funnel.matchesKeyword("", "LINK"), false);
});

test("abuse filter skips links, spam words, shouting and repeated authors", () => {
  assert.match(funnel.abuseReason({ text: "check http://spam.example" }), /link/);
  assert.match(funnel.abuseReason({ text: "free followers now" }), /spam/);
  assert.match(funnel.abuseReason({ text: "PLEASE GIVE ME THE LINK RIGHT NOW THANKS" }), /all-caps/);
  assert.match(funnel.abuseReason({ text: "LINK", username: "bot" }, { bot: 3 }), /too many times/);
  assert.equal(funnel.abuseReason({ text: "LINK please", username: "normal" }), null);
});

test("nothing happens while the post is OFF — even with the token configured", async () => {
  const graph = graphMock({ comments: [{ id: "c1", text: "LINK", username: "fan" }] });
  const report = await funnel.scanAndReply({ platform: "instagram", postId: "post-1", dryRun: false, env: envBase, fetchImpl: graph.impl });
  assert.equal(report.enabled, false);
  assert.match(report.note, /OFF/);
  assert.equal(graph.calls.length, 0);
});

test("dry run matches keyword comments, sends nothing, and records no replies", async () => {
  await log.setPostEnabled("instagram", "post-2", true);
  const graph = graphMock({ comments: [{ id: "c2", text: "send the LINK", username: "fan" }, { id: "c3", text: "nice car", username: "other" }] });
  const report = await funnel.scanAndReply({ platform: "instagram", postId: "post-2", dryRun: true, env: envBase, fetchImpl: graph.impl });
  assert.equal(report.matched, 1);
  assert.equal(report.replied, 0);
  const r = report.results.find((x) => x.commentId === "c2");
  assert.equal(r.outcome, "matched-dry-run");
  assert.ok(r.reason.includes("Dry run"));
  assert.equal(graph.calls.filter((c) => c.opts.method === "POST").length, 0);
  const view = await log.readLog({});
  assert.equal(view.replies.length, 0);
});

test("with the post ON and dryRun off, one public reply is sent and logged with a tracked link", async () => {
  await log.setPostEnabled("instagram", "post-3", true);
  const graph = graphMock({ comments: [{ id: "c4", text: "LINK", username: "buyer1" }] });
  const report = await funnel.scanAndReply({ platform: "instagram", postId: "post-3", dryRun: false, env: envBase, fetchImpl: graph.impl });
  assert.equal(report.replied, 1);
  const r = report.results[0];
  assert.equal(r.outcome, "replied-public");
  const view = await log.readLog({});
  const sent = view.replies[view.replies.length - 1];
  assert.equal(sent.commentId, "c4");
  assert.match(sent.replyText, /utm_source=instagram/);
  assert.match(sent.replyText, /utm_medium=keyword-funnel/);
  // The Graph call carried the message text.
  const postCall = graph.calls.find((c) => c.opts.method === "POST");
  assert.match(JSON.parse(postCall.opts.body).message, /utm_source=instagram/);
});

test("the same comment is never replied to twice", async () => {
  await log.setPostEnabled("instagram", "post-4", true);
  const graph = graphMock({ comments: [{ id: "c4", text: "LINK", username: "buyer1" }] });
  const report = await funnel.scanAndReply({ platform: "instagram", postId: "post-4", dryRun: false, env: envBase, fetchImpl: graph.impl });
  const r = report.results[0];
  assert.equal(r.outcome, "already-replied");
  assert.equal(report.replied, 0);
});

test("hourly cap blocks further replies and says so", async () => {
  await log.setPostEnabled("facebook", "post-5", true);
  // Reset the shared hourly counter so this test starts from zero.
  const state = JSON.parse(fs.readFileSync(log.DB_PATH, "utf8"));
  state.hourly = {};
  fs.writeFileSync(log.DB_PATH, JSON.stringify(state, null, 2));
  const envCap = { ...envBase, KEYWORD_FUNNEL_MAX_PER_HOUR: "2" };
  const comments = [
    { id: "f1", text: "LINK", username: "a" },
    { id: "f2", text: "link please", username: "b" },
    { id: "f3", text: "LINK", username: "c" },
  ];
  const graph = graphMock({ comments });
  const report = await funnel.scanAndReply({ platform: "facebook", postId: "post-5", dryRun: false, env: envCap, fetchImpl: graph.impl });
  assert.equal(report.replied, 2);
  const capped = report.results.find((x) => x.commentId === "f3");
  assert.equal(capped.outcome, "skipped-cap");
  assert.match(capped.reason, /Hourly cap of 2/);
});

test("private reply only fires when the messaging permission flag is on, one per comment", async () => {
  await log.setPostEnabled("instagram", "post-6", true);
  const envDm = { ...envBase, IG_MESSAGING_ENABLED: "true", IG_USER_ID: "ig-user-1" };
  const graph = graphMock({ comments: [{ id: "c6", text: "LINK", username: "dm-fan" }] });
  const report = await funnel.scanAndReply({ platform: "instagram", postId: "post-6", dryRun: false, env: envDm, fetchImpl: graph.impl });
  const r = report.results[0];
  assert.equal(r.outcome, "replied-public-and-private");
  const view = await log.readLog({});
  const modes = view.replies.filter((x) => x.commentId.startsWith("c6")).map((x) => x.mode);
  assert.deepEqual(modes.sort(), ["private", "public"]);
  // Second scan: the comment is already answered, nothing sends again.
  const again = await funnel.scanAndReply({ platform: "instagram", postId: "post-6", dryRun: false, env: envDm, fetchImpl: graph.impl });
  assert.equal(again.replied, 0);
  assert.equal(again.results[0].outcome, "already-replied");
});

test("TikTok is refused with the plain reason, even when enabled is requested", async () => {
  const graph = graphMock();
  const report = await funnel.scanAndReply({ platform: "tiktok", postId: "tt-1", dryRun: false, env: envBase, fetchImpl: graph.impl });
  assert.match(report.note, /no automated reply path|no comment API|manual/i);
  assert.equal(graph.calls.length, 0);
});

test("disabling the post stops everything again", async () => {
  await log.setPostEnabled("instagram", "post-7", true);
  await log.setPostEnabled("instagram", "post-7", false);
  const graph = graphMock({ comments: [{ id: "c7", text: "LINK", username: "x" }] });
  const report = await funnel.scanAndReply({ platform: "instagram", postId: "post-7", dryRun: false, env: envBase, fetchImpl: graph.impl });
  assert.equal(report.enabled, false);
  assert.equal(graph.calls.length, 0);
});

test("MCP recent_comments reads the real funnel log once it exists", async () => {
  const tools = require("../lib/publishMcp/tools");
  const r = await tools.runTool("recent_comments", { limit: 10 }, { env: process.env, loungeImpl: async () => ({ ok: true }) });
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.comments));
  assert.ok(Array.isArray(r.repliesSent));
  assert.ok(r.repliesSent.length >= 1);
});

test("cleanup temp dir", () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});
