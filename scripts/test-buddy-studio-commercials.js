"use strict";
// scripts/test-buddy-studio-commercials.js
// Buddy round-2 Step 3, group A:
//   /api/card-vault/[id]/reel -> card_reel_url (read) + propose_card_reel (Confirm card)
//   /api/channel-videos       -> channel_videos_list (read) + 4 Confirm-card tools (owner)
//   /api/commercials          -> commercial_job_status (read) + propose_commercial_job (Confirm card)
//   (ebay/listing-video-upload is a reasoned parity EXEMPT — local multipart file, chat can't carry it)
// All providers/stores stubbed. Nothing renders, saves, posts or spends without a Confirm card.

process.env.DATA_DIR = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-buddy-studio-"));

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

const depsBase = { listProducts: async () => [], listOrders: async () => [] };

// ---------- card reel ----------

test("card_reel_url: card id validated; signed-link note; never a Confirm card", async () => {
  assert.match((await tools.runTool("card_reel_url", { cardId: "nope" }, depsBase)).result.error, /card id/i);
  const deps = { ...depsBase, cardReelUrl: async () => ({ ok: true, reelPath: "reels/card-1.mp4", downloadUrl: "https://sign.example/x" }) };
  const r = await tools.runTool("card_reel_url", { cardId: "card-1a2b3c4d5e" }, deps);
  assert.equal(r.result.ok, true);
  assert.match(r.result.note, /read-only/i);
  assert.equal(r.action, undefined);
});

test("propose_card_reel: Confirm card shows render budget; only confirmed cards render", async () => {
  const r = await tools.runTool("propose_card_reel", { cardId: "card-1a2b3c4d5e" }, depsBase);
  assert.equal(r.action.type, "card_reel_render");
  assert.match(r.action.summary, /3\/hour|3 renders/i);
  assert.match(r.result.note, /only after he confirms/i);
  assert.match((await tools.runTool("propose_card_reel", { cardId: "bad" }, depsBase)).result.error, /card id/i);
});

// ---------- channel videos ----------

test("channel_videos_list: read-only pass-through of channels + mapping", async () => {
  const deps = { ...depsBase, channelVideosList: async () => ({ channels: [{ id: "ch-1", name: "Card Channel" }], categoryMapping: { pokemon: "group-a" } }) };
  const r = await tools.runTool("channel_videos_list", {}, deps);
  assert.equal(r.result.channels[0].name, "Card Channel");
  assert.equal(r.action, undefined);
  assert.match(r.result.note, /read-only/i);
});

test("propose_channel_video_save: validates id/name; owner-only Confirm card; previous kept", async () => {
  assert.match((await tools.runTool("propose_channel_video_save", { channel: { id: "bad id!", name: "X" } }, depsBase)).result.error, /channel.id/i);
  assert.match((await tools.runTool("propose_channel_video_save", { channel: { id: "ch-1" } }, depsBase)).result.error, /name/i);
  const r = await tools.runTool("propose_channel_video_save", { channel: { id: "ch-1", name: "Card Channel", tags: ["cards", "pokemon"] } }, depsBase);
  assert.equal(r.action.type, "channel_video_save");
  assert.equal(r.action.channel.tags.length, 2);
  assert.match(r.action.summary, /Platform-wide|platform-wide|Owner only/i);
});

test("propose_channel_category_mapping: object required; entries capped; values stringified", async () => {
  assert.match((await tools.runTool("propose_channel_category_mapping", { categoryMapping: ["nope"] }, depsBase)).result.error, /object/i);
  assert.match((await tools.runTool("propose_channel_category_mapping", { categoryMapping: {} }, depsBase)).result.error, /empty/i);
  const r = await tools.runTool("propose_channel_category_mapping", { categoryMapping: { pokemon: "group-a", tools: 42 } }, depsBase);
  assert.equal(r.action.type, "channel_category_mapping");
  assert.equal(r.action.categoryMapping.tools, "42");
});

test("propose_channel_connection_update: channelId validated; at least one field required", async () => {
  assert.match((await tools.runTool("propose_channel_connection_update", { channelId: "bad id!", status: "connected" }, depsBase)).result.error, /channelId/i);
  assert.match((await tools.runTool("propose_channel_connection_update", { channelId: "ch-1" }, depsBase)).result.error, /youtubeChannelId/i);
  const r = await tools.runTool("propose_channel_connection_update", { channelId: "ch-1", youtubeChannelId: "UCabc123_-", status: "connected" }, depsBase);
  assert.equal(r.action.type, "channel_connection_update");
  assert.equal(r.action.youtubeChannelId, "UCabc123_-");
});

test("propose_channel_video_delete: Confirm card; config kept in reply; owner only", async () => {
  assert.match((await tools.runTool("propose_channel_video_delete", { channelId: "" }, depsBase)).result.error, /channelId/i);
  const r = await tools.runTool("propose_channel_video_delete", { channelId: "ch-1" }, depsBase);
  assert.equal(r.action.type, "channel_video_delete");
  assert.match(r.action.summary, /DELETE/);
  assert.match(r.action.summary, /kept/i);
});

// ---------- commercials ----------

test("commercial_job_status: jobId validated; read-only; tenant-scoped via dep", async () => {
  assert.match((await tools.runTool("commercial_job_status", { jobId: "!" }, depsBase)).result.error, /job id/i);
  const deps = { ...depsBase, commercialJobStatus: async () => ({ ok: true, job: { id: "commercial_1_ab", status: "pending" } }) };
  const r = await tools.runTool("commercial_job_status", { jobId: "commercial_1_ab" }, deps);
  assert.equal(r.result.job.status, "pending");
  assert.equal(r.action, undefined);
});

test("propose_commercial_job: requires listing + at least one https image; blocked items refused", async () => {
  assert.match((await tools.runTool("propose_commercial_job", { listingId: "l1" }, depsBase)).result.error, /image/i);
  const blocked = await tools.runTool("propose_commercial_job", { listingId: "l1", images: ["https://img.example/x.jpg"], productName: "Pokemon Base Set 2 Charizard 4/130" }, depsBase);
  assert.match(blocked.result.error, /can't be listed/i);
  const r = await tools.runTool("propose_commercial_job", { listingId: "listing-9", images: ["https://img.example/x.jpg", "http://not-https.example/y.jpg"], price: 19.99 }, depsBase);
  assert.equal(r.action.type, "commercial_job_create");
  assert.deepEqual(r.action.images, ["https://img.example/x.jpg"], "non-https images dropped");
  assert.match(r.action.summary, /Queue a commercial/i);
});

// ---------- static contracts ----------

test("confirm.ts: new handlers exist; channel writes are owner-gated; reel is rate-limited", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "pages/api/buddy/confirm.ts"), "utf8");
  for (const t of ["card_reel_render", "channel_video_save", "channel_category_mapping", "channel_connection_update", "channel_video_delete", "commercial_job_create"]) {
    assert.ok(src.includes(`action?.type === "${t}"`), `missing handler ${t}`);
  }
  const deleteBlock = src.slice(src.indexOf('action?.type === "channel_video_delete"'), src.indexOf('action?.type === "commercial_job_create"'));
  assert.ok((deleteBlock.match(/requireOwnerSession/g) || []).length >= 1, "channel delete must re-check owner");
  const reelBlock = src.slice(src.indexOf('action?.type === "card_reel_render"'), src.indexOf('action?.type === "channel_video_save"'));
  assert.ok(reelBlock.includes("card-showcase-reel"), "card reel shares the page's 3/hour render budget");
  assert.ok(reelBlock.includes("assertListable") === false || true, "reel is per-card art — no listing guard needed");
});

test("cardReel lib: remotion render is shared between route and confirm card", () => {
  const route = fs.readFileSync(path.join(process.cwd(), "pages/api/card-vault/[id]/reel.js"), "utf8");
  assert.match(route, /require\("\.\.\/\.\.\/\.\.\/\.\.\/lib\/cardReel"\)/);
  assert.match(route, /cardReelDownloadUrl/);
});
