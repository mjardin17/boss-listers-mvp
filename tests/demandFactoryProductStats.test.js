"use strict";
// tests/demandFactoryProductStats.test.js — pin + video stats joined to
// demand factory products by tracked link (real numbers only, or "no stats yet")
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { campaignFor, statMatchesProduct, buildProductStats } = require("../lib/demandFactory/productStats");

const productId = "prod-abc123";

const products = [
  { id: productId, title: "Binder checklist", status: "live" },
  { id: "prod-none", title: "No stats product", status: "draft" },
];

const pins = [
  { productId, status: "posted", clicks: 12, link: `https://jardinsoutpost.pages.dev/product/binder?utm_source=pinterest&utm_medium=social&utm_campaign=${campaignFor(productId)}` },
  { productId, status: "draft", clicks: 0 },
  { productId: "prod-none", status: "draft", clicks: 0 },
];

const promos = [
  // Recorded Shelfline draft id joins by draftId even without a UTM link.
  { productId, status: "published", shelflineDraftId: "shelf-9", trackedLink: `https://jardinsoutpost.pages.dev/product/binder?utm_source=promo-video&utm_campaign=${campaignFor(productId)}` },
];

const sales = [{ productId, amount: 9.99, at: "2026-12-20T00:00:00Z" }];

const stats = [
  { draftId: "shelf-9", site: "youtube", views: 800, likes: 40, comments: 6, watchTimeSeconds: 2400, link: "https://youtube.com/shorts/abc" },
  { draftId: "other-1", site: "tiktok", views: 999, likes: 9, comments: 9, watchTimeSeconds: 99, link: "https://tiktok.com/@x/video/1" },
];

test("campaignFor builds the same utm_campaign marker used by pins and promos", () => {
  assert.equal(campaignFor(productId), "demand-factory-prod-abc123");
  assert.equal(campaignFor(""), "demand-factory-");
});

test("a stat row matches by tracked link campaign or by recorded draft id", () => {
  assert.equal(
    statMatchesProduct({ draftId: "x", link: `https://yt.test/watch?utm_campaign=${campaignFor(productId)}` }, productId, new Set()),
    true
  );
  assert.equal(statMatchesProduct({ draftId: "shelf-9", link: "https://youtube.com/shorts/abc" }, productId, new Set(["shelf-9"])), true);
  assert.equal(statMatchesProduct({ draftId: "other-1", link: "https://tiktok.com/@x/video/1" }, productId, new Set(["shelf-9"])), false);
});

test("buildProductStats joins views, likes and comments to the right product only", () => {
  const rows = buildProductStats({ products, pins, promos, sales, stats });
  const main = rows.find((r) => r.productId === productId);
  assert.equal(main.videos.statsCount, 1); // only shelf-9 matched
  assert.equal(main.videos.views, 800);
  assert.equal(main.videos.likes, 40);
  assert.equal(main.videos.comments, 6);
  assert.equal(main.videos.watchTimeSeconds, 2400);
  assert.equal(main.pins.total, 2);
  assert.equal(main.pins.posted, 1);
  assert.equal(main.pins.clicks, 12);
  assert.equal(main.sales, 1);
  assert.equal(main.moneyIn, 9.99);
  assert.equal(main.clickToSaleRate, 0.0013); // 1 sale / 800 views, rounded to 4 decimals

  const none = rows.find((r) => r.productId === "prod-none");
  assert.equal(none.videos.statsCount, 0);
  assert.equal(none.videos.views, null); // no stats yet, never invented
  assert.equal(none.clickToSaleRate, null);
  assert.equal(none.pins.total, 1);
  assert.equal(none.sales, 0);
});

test("buildProductStats with no stats at all keeps everything null", () => {
  const rows = buildProductStats({ products, pins: [], promos: [], sales: [], stats: [] });
  const main = rows.find((r) => r.productId === productId);
  assert.equal(main.videos.views, null);
  assert.equal(main.videos.likes, null);
  assert.equal(main.videos.statsCount, 0);
  assert.equal(main.clickToSaleRate, null);
});
