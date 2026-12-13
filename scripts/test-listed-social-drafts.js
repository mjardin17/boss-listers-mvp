"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { findNewlyListedProducts, draftListedSocialContent, lastSuccessfulContentRunTimestamp } = require("../lib/listedSocialDrafts");
const { STEP_ORDER } = require("../lib/morningRun");

const since = "2026-12-11T11:00:00.000Z";
const now = Date.parse("2026-12-12T11:00:00.000Z");
const products = [
  { id: "p1", sku: "SKU-1", title: "Blue Jacket", slug: "blue-jacket", price: 39.95, quantity: 1, status: "active", published: true, image_url: "https://images.example.test/jacket.jpg" },
  { id: "p2", sku: "SKU-2", title: "No photo", price: 20, quantity: 1, status: "active", published: true, image_url: "" },
  { id: "p3", sku: "SKU-3", title: "No price", price: 0, quantity: 1, status: "active", published: true, image_url: "https://images.example.test/noprice.jpg" },
  { id: "p4", sku: "SKU-4", title: "Draft item", price: 15, quantity: 1, status: "active", published: false, image_url: "https://images.example.test/draft.jpg" },
  { id: "p5", sku: "SKU-5", title: "Sold item", price: 15, quantity: 0, status: "active", published: true, image_url: "https://images.example.test/sold.jpg" },
];
const listing = (product_id, created_at, extra = {}) => ({ product_id, marketplace: "ebay", status: "active", created_at, ...extra });

test("content listing watermark uses last successful content step so retries recover missed drafts", () => {
  const report = (status, scanStartedAt, completedAt) => ({ created_at: completedAt, report: { completedAt, startedAt: "2026-12-11T09:00:00.000Z", steps: [{ id: "new_listing_content", status, scanStartedAt }] } });
  const rows = [report("failed", "2026-12-12T10:00:00.000Z", "2026-12-12T10:30:00.000Z"), report("done", "2026-12-11T09:30:00.000Z", "2026-12-11T10:00:00.000Z")];
  assert.equal(lastSuccessfulContentRunTimestamp(rows), "2026-12-11T09:30:00.000Z");
  assert.equal(lastSuccessfulContentRunTimestamp([report("failed", "2026-12-12T10:00:00.000Z", "2026-12-12T10:30:00.000Z")]), null);
});

test("content step selects only new active published listings with a real photo and positive price", () => {
  const plan = findNewlyListedProducts({
    since,
    now,
    products,
    listings: [
      listing("p1", "2026-12-12T08:00:00.000Z"),
      listing("p1", "2026-12-12T09:00:00.000Z", { marketplace: "facebook", posted_at: "2026-12-12T09:00:00.000Z" }),
      listing("p2", "2026-12-12T08:00:00.000Z"),
      listing("p3", "2026-12-12T08:00:00.000Z"),
      listing("p4", "2026-12-12T08:00:00.000Z"),
      listing("p5", "2026-12-12T08:00:00.000Z"),
      listing("missing", "2026-12-12T08:00:00.000Z"),
      listing("p1", "2026-12-11T10:59:59.000Z"),
      listing("p1", "2026-12-12T11:01:00.000Z"),
    ],
  });
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].product.sku, "SKU-1");
  assert.equal(plan.skipped.noPhoto, 1);
  assert.equal(plan.skipped.noPrice, 1);
  assert.equal(plan.skipped.notCurrent, 2);
  assert.equal(plan.skipped.missingProduct, 1);
  assert.equal(plan.skipped.outsideWindow, 1);
});

test("drafts use existing caption builder with real price, photo, destination, and UTM tags", () => {
  const product = products[0];
  const content = draftListedSocialContent({ product, imageUrl: product.image_url }, { campaign: "daily-2026-12-12" });
  assert.match(content.pinterest.title, /Blue Jacket/);
  assert.match(content.pinterest.description, /\$39\.95/);
  assert.match(content.pinterest.description, /utm_source=pinterest/);
  assert.match(content.pinterest.link, /\/product\/blue-jacket/);
  assert.match(content.pinterest.link, /utm_medium=social/);
  assert.match(content.pinterest.link, /utm_campaign=daily-2026-12-12/);
  assert.match(content.facebookInstagram.facebook, /utm_source=facebook/);
  assert.match(content.facebookInstagram.instagram, /utm_source=instagram/);
  assert.match(content.facebookInstagram.instagram, /\$39\.95/);
  assert.equal(content.pinterest.imageUrl, product.image_url);
});

test("the new-listing content step runs before inbox work and only posts through the existing approval action", () => {
  assert.ok(STEP_ORDER.indexOf("new_listing_content") < STEP_ORDER.indexOf("buyer_replies"));
  const api = require("node:fs").readFileSync(require("node:path").join(__dirname, "../pages/api/cron/morning-run.ts"), "utf8");
  assert.match(api, /type: "daily_social_post"/);
  assert.match(api, /draftListedSocialContent/);
  assert.doesNotMatch(api, /postPhotoByUrl|createListing\(/);
  const confirm = require("node:fs").readFileSync(require("node:path").join(__dirname, "../pages/api/buddy/confirm.ts"), "utf8");
  assert.match(confirm, /requireOwnerSession\(req,\s*res\)/);
  assert.match(confirm, /expected\.imageUrl\s*&&\s*expected\.imageUrl\s*!==\s*imageUrl/);
  assert.match(confirm, /ads\.postDaily\(/);
  const posting = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lib/ads/service.js"), "utf8");
  assert.match(posting, /postPhotoByUrl\(\s*platform/);
  assert.match(posting, /connector\.createListing\(/);
  const buddy = require("node:fs").readFileSync(require("node:path").join(__dirname, "../pages/buddy-live.js"), "utf8");
  assert.match(buddy, /item\.type\s*===\s*"new_listing_content"/);
  assert.match(buddy, /Yes — Post to Pinterest, Facebook & Instagram/);
  assert.match(buddy, /src=\{item\.photo\}/);
});
