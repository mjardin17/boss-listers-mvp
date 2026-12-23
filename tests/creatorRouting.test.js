"use strict";
// tests/creatorRouting.test.js — destination routing rules + honest capability report
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bl-routing-"));
process.env.DATA_DIR = tmp;
delete process.env.SHELFLINE_URL;
delete process.env.SHELFLINE_KEY;
delete process.env.IG_ACCESS_TOKEN;
delete process.env.FB_ACCESS_TOKEN;
delete process.env.TIKTOK_ACCESS_TOKEN;
delete process.env.PINTEREST_ACCESS_TOKEN;

const routing = require("../lib/creatorRouting");

test("defaults cover diecast, cards and store/social with sensible sites", async () => {
  const rules = await routing.listRules({});
  assert.deepEqual(Object.keys(rules).sort(), ["cards", "diecast", "store/social"]);
  assert.equal(rules.diecast.channelGroup, "Diecast");
  assert.equal(rules.cards.channelGroup, "Cards");
  assert.deepEqual(rules["store/social"].sites, ["instagram", "facebook", "pinterest"]);
  assert.equal(rules.diecast.editedByJoshua, false);
});

test("saveRule stores Joshua's edit and resetRule puts the default back", async () => {
  const saved = await routing.saveRule({ category: "diecast", channelGroup: "Diecast", sites: ["youtube", "pinterest"] });
  assert.equal(saved.diecast.editedByJoshua, true);
  assert.deepEqual(saved.diecast.sites, ["youtube", "pinterest"]);
  const reset = await routing.resetRule("diecast");
  assert.equal(reset.diecast.editedByJoshua, false);
  assert.deepEqual(reset.diecast.sites, ["youtube", "instagram", "facebook", "tiktok"]);
});

test("saveRule rejects bad categories, unknown sites and empty site lists", async () => {
  await assert.rejects(
    () => routing.saveRule({ category: "pokemon", sites: ["youtube"] }),
    /category must be one of/
  );
  await assert.rejects(
    () => routing.saveRule({ category: "cards", sites: ["myspace"] }),
    /unknown sites/
  );
  await assert.rejects(
    () => routing.saveRule({ category: "cards", sites: [] }),
    /non-empty/
  );
});

test("capability report is honest: nothing connected means everything is package-only", async () => {
  const report = await routing.capabilityReport({ env: {}, channels: [] });
  const yt = report.byCategory.diecast.sites.find((s) => s.site === "youtube");
  assert.equal(yt.mode, "package-only");
  assert.match(yt.needs, /SHELFLINE_URL and SHELFLINE_KEY/);
  const ig = report.byCategory["store/social"].sites.find((s) => s.site === "instagram");
  assert.equal(ig.mode, "package-only");
  const vault = report.byCategory.cards.sites.find((s) => s.site === "outpost-card-vault");
  assert.equal(vault.mode, "not-available");
  assert.match(vault.how, /does not exist yet/);
});

test("capability flips to publish-ready when the real settings exist", async () => {
  const env = {
    SHELFLINE_URL: "https://shelfline.example",
    SHELFLINE_KEY: "k",
    IG_ACCESS_TOKEN: "tok",
    FB_ACCESS_TOKEN: "tok",
    TIKTOK_ACCESS_TOKEN: "tok",
    PINTEREST_ACCESS_TOKEN: "tok",
    PINTEREST_BOARD_ID: "123",
  };
  const channels = [{ id: "ch-1", name: "Diecast", group: "Diecast", status: "connected", connected: true }];
  const report = await routing.capabilityReport({ env, channels });
  const diecast = report.byCategory.diecast;
  assert.equal(diecast.sites.find((s) => s.site === "youtube").mode, "publish-ready");
  assert.equal(diecast.channel && diecast.channel.name, "Diecast");
  assert.equal(report.byCategory["store/social"].sites.find((s) => s.site === "instagram").mode, "publish-ready");
  assert.equal(report.byCategory["store/social"].sites.find((s) => s.site === "facebook").mode, "publish-ready");
  assert.equal(report.byCategory["store/social"].sites.find((s) => s.site === "pinterest").mode, "publish-ready");
  // TikTok is only publish-ready when the token is set; store/social does not name TikTok by default.
  assert.equal(report.byCategory.diecast.sites.find((s) => s.site === "tiktok").mode, "publish-ready");
});

test("suggestForCategory falls back to store/social for unknown categories", async () => {
  const s = await routing.suggestForCategory("pokemon", { env: {}, channels: [] });
  assert.equal(s.category, "store/social");
});

test("cleanup temp dir", () => {
  fs.rmSync(tmp, { recursive: true, force: true });
});
