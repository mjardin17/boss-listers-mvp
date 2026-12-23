"use strict";
// tests/publishMcp.test.js — Publish MCP tools: drafts only, Joshua-only
// approval flag, lounge on every call. Platform calls are mocked here (mocks
// only in tests); scripts/prove-publish-mcp.js proves every tool for real.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bl-pubmcp-"));
process.env.DATA_DIR = tmp;
delete process.env.SHELFLINE_URL;
delete process.env.SHELFLINE_KEY;
delete process.env.BUDDY_LOUNGE_URL;
delete process.env.LOUNGE_URL;

const store = require("../lib/publishMcp/store");
const tools = require("../lib/publishMcp/tools");

// Lounge recorded in-memory so tests can assert "every call posts activity".
const loungeCalls = [];
const deps = {
  env: process.env,
  loungeImpl: async (payload) => {
    loungeCalls.push(payload);
    return { ok: true, id: "lounge-1" };
  },
};

function makeShelflineFetch() {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify({ ok: true, id: "vd-mcp-1", status: "draft" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { impl, calls };
}

test("publish_post creates an unapproved draft queue item and posts to the Lounge", async () => {
  loungeCalls.length = 0;
  const r = await tools.runTool("publish_post", { title: "Binder short", sites: ["youtube", "instagram"], caption: "hi" }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.published, false);
  assert.equal(r.status, "draft");
  assert.match(r.note, /only after Joshua approves/i);
  const item = await store.getItem(r.itemId);
  assert.equal(item.approved, false);
  assert.equal(item.status, "draft");
  assert.deepEqual(item.sites, ["youtube", "instagram"]);
  assert.equal(loungeCalls.length, 1);
  assert.equal(loungeCalls[0].source, "publish-mcp");
});

test("an unapproved item never publishes even when publish_post is called with its itemId", async () => {
  const shelf = makeShelflineFetch();
  const r = await tools.runTool("publish_post", { itemId: "pm-nonexistent" }, { ...deps, fetchImpl: shelf.impl });
  assert.equal(r.ok, false);
  const r2 = await tools.runTool(
    "publish_post",
    { itemId: (await store.listItems({ limit: 1 }))[0].id },
    { ...deps, fetchImpl: shelf.impl, env: { ...process.env, SHELFLINE_URL: "https://shelfline.example", SHELFLINE_KEY: "k" } }
  );
  assert.equal(r2.ok, true);
  assert.equal(r2.published, false);
  assert.match(r2.note, /has not approved/i);
  assert.equal(shelf.calls.length, 0); // no platform call at all
});

test("only Joshua's approval flag lets an item run — and then YouTube goes to Shelfline", async () => {
  loungeCalls.length = 0;
  const created = await tools.runTool("publish_post", { title: "Approved short", sites: ["youtube"] }, deps);
  const approved = await store.approveItem(created.itemId, { approved: true, by: "joshua" });
  assert.equal(approved.approved, true);
  assert.equal(approved.approval.by, "joshua");

  const shelf = makeShelflineFetch();
  const env = { ...process.env, SHELFLINE_URL: "https://shelfline.example", SHELFLINE_KEY: "k" };
  const r = await tools.runTool("publish_post", { itemId: created.itemId }, { ...deps, fetchImpl: shelf.impl, env });
  assert.equal(r.ok, true);
  assert.equal(r.published, true);
  assert.equal(shelf.calls.length, 1);
  assert.ok(shelf.calls[0].url.includes("/api/drafts"));
  const item = await store.getItem(created.itemId);
  assert.equal(item.status, "published");
  assert.equal(loungeCalls.length, 2); // one for create, one for the run
});

test("schedule_post queues unapproved, list_scheduled shows it, dueScheduled only returns approved ones", async () => {
  const r = await tools.runTool(
    "schedule_post",
    { title: "Friday short", sites: ["instagram"], scheduledFor: "2026-12-26T23:00:00Z" },
    deps
  );
  assert.equal(r.ok, true);
  assert.equal(r.status, "scheduled");
  const listed = await tools.runTool("list_scheduled", {}, deps);
  assert.equal(listed.ok, true);
  const row = listed.items.find((i) => i.id === r.itemId);
  assert.equal(row.approved, false);
  const due = await store.dueScheduled(new Date("2026-12-27T00:00:00Z"));
  assert.equal(due.some((i) => i.id === r.itemId), false); // unapproved never runs
  const bad = await tools.runTool("schedule_post", { title: "x", sites: ["instagram"], scheduledFor: "not-a-date" }, deps);
  assert.equal(bad.ok, false);
});

test("schedule_post rejects unknown sites; tools can never set the approval flag", async () => {
  const r = await tools.runTool("publish_post", { title: "x", sites: ["myspace"] }, deps);
  assert.equal(r.ok, false);
  assert.match(r.error, /Unknown destination sites/);
  // The TOOLS list contains no approval-capable tool at all.
  const names = tools.TOOLS.map((t) => t.name);
  assert.deepEqual(names, ["publish_post", "schedule_post", "list_scheduled", "post_analytics", "recent_comments"]);
  assert.ok(!names.some((n) => n.toLowerCase().includes("approv")));
});

test("post_analytics and recent_comments answer honestly before any data exists", async () => {
  const a = await tools.runTool("post_analytics", {}, deps);
  assert.equal(a.ok, false);
  assert.match(a.error, /No analytics collected yet/);
  const c = await tools.runTool("recent_comments", {}, deps);
  assert.equal(c.ok, false);
  assert.match(c.error, /No comments collected yet/);
  assert.equal(loungeCalls.length > 0, true); // these calls also hit the Lounge
});

test("executeApprovedItem reports package-only sites honestly", async () => {
  const item = await store.insertItem({ tool: "publish_post", title: "Multi", sites: ["instagram", "outpost-card-vault"] });
  await store.approveItem(item.id, { approved: true });
  const fresh = await store.getItem(item.id);
  const exec = await tools.executeApprovedItem(fresh, { env: process.env });
  const ig = exec.results.find((r) => r.site === "instagram");
  assert.equal(ig.queued, true);
  assert.match(ig.reason, /poster flow/);
  const vault = exec.results.find((r) => r.site === "outpost-card-vault");
  assert.match(vault.reason, /does not exist yet/);
});

test("cleanup temp dir", () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});
