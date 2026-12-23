"use strict";
// Tests for JOB-STOCK-COMMERCIALS step 1: background catalogue, safe-area math,
// trademark rule for stock copy, and the on-disk registry.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("fs");
const os = require("os");
const path = require("path");

const stock = require("../lib/stockCommercials");

test("catalogue has 2-3 backgrounds per category, all vertical 1080x1920 and 8-12s looping", () => {
  assert.deepEqual(stock.CATEGORY_IDS, ["cards", "comics", "diecast", "figures", "other"]);
  for (const category of stock.CATEGORY_IDS) {
    const list = stock.listBackgrounds(category);
    assert.ok(list.length >= 2 && list.length <= 3, `${category} has ${list.length} backgrounds`);
    for (const bg of list) {
      assert.equal(bg.category, category);
      assert.equal(bg.width, 1080);
      assert.equal(bg.height, 1920);
      assert.ok(bg.seconds >= 8 && bg.seconds <= 12, `${bg.id} seconds ${bg.seconds}`);
      assert.equal(bg.durationInFrames, bg.seconds * bg.fps);
      assert.ok(stock.PATTERNS.includes(bg.pattern), `${bg.id} pattern ${bg.pattern}`);
      assert.ok(bg.safeArea && bg.palette && bg.palette.accent, `${bg.id} theme fields`);
    }
  }
  assert.equal(stock.BACKGROUNDS.length, 15);
  assert.deepEqual(stock.validateCatalogue(), { ok: true, problems: [] });
  assert.equal(stock.getBackground("cards-holo-sweep-1").category, "cards");
  assert.throws(() => stock.getBackground("nope"), /Unknown stock background/);
  assert.equal(stock.defaultBackgroundForCategory("comics").category, "comics");
  assert.equal(stock.defaultBackgroundForCategory("bogus").category, "other");
});

test("stock copy stays generic: no trademark words in ids, labels or intro/outro text", () => {
  for (const bg of stock.BACKGROUNDS) {
    const fields = {
      id: bg.id,
      label: bg.label,
      categoryLabel: bg.categoryLabel,
      introText: bg.introText,
      outroText: bg.outroText,
    };
    assertStockClean(fields, bg.id);
  }
  const bannedSamples = [
    "Hot Wheels drop",
    "Pokemon trading cards",
    "Marvel comics finds",
    "Hasbro figures",
    "Mattel die-cast",
    "Transformers robots",
  ];
  for (const sample of bannedSamples) {
    assert.throws(() => stock.assertStockTextClean({ introText: sample }), /must stay generic/, sample);
  }
  // Generic category words are fine.
  assert.equal(stock.assertStockTextClean({ introText: "Trading card drop" }), true);
  assert.equal(stock.assertStockTextClean({ introText: "Die-cast cars & action figures" }), true);
});

function assertStockClean(fields, where) {
  const hits = Object.values(fields).flatMap((v) => stock.trademarkHitsInText(v));
  assert.deepEqual(hits, [], `${where}: ${JSON.stringify(fields)}`);
}

test("safe-area math contain-fits portrait, landscape and square photos inside the safe area", () => {
  const cards = stock.getBackground("cards-holo-sweep-1").safeArea;
  const cases = [
    { w: 800, h: 1200, safe: cards },
    { w: 1600, h: 900, safe: stock.getBackground("diecast-speed-lines-1").safeArea },
    { w: 1000, h: 1000, safe: stock.getBackground("figures-spotlight-sweep-1").safeArea },
    { w: 300, h: 3000, safe: stock.getBackground("comics-halftone-burst-1").safeArea },
    { w: 4000, h: 300, safe: stock.getBackground("other-soft-shine-1").safeArea },
  ];
  for (const { w, h, safe } of cases) {
    const fit = stock.fitItemInSafeArea(w, h, safe);
    assert.ok(fit.x >= safe.x && fit.y >= safe.y, `${w}x${h} starts inside`);
    assert.ok(fit.x + fit.width <= safe.x + safe.width, `${w}x${h} right edge inside`);
    assert.ok(fit.y + fit.height <= safe.y + safe.height, `${w}x${h} bottom inside`);
    assert.ok(Math.abs(fit.width / fit.height - w / h) / (w / h) < 0.01, `${w}x${h} aspect preserved`);
    assert.ok(fit.width === safe.width || fit.height === safe.height, `${w}x${h} fills one dimension`);
    // centred
    assert.ok(Math.abs(fit.x + fit.width / 2 - (safe.x + safe.width / 2)) <= 1);
    assert.ok(Math.abs(fit.y + fit.height / 2 - (safe.y + safe.height / 2)) <= 1);
  }
  // padding shrinks the usable box
  const padded = stock.fitItemInSafeArea(1000, 1000, cards, { padding: 40 });
  assert.ok(padded.x >= cards.x + 40 && padded.y >= cards.y + 40);
  assert.ok(padded.x + padded.width <= cards.x + cards.width - 40);
  assert.throws(() => stock.fitItemInSafeArea(0, 100, cards), /dimensions/);
  assert.throws(() => stock.fitItemInSafeArea(100, 100, { x: 900, y: 0, width: 300, height: 100 }), /inside/);
  assert.throws(() => stock.validateSafeArea(null), /safe area/);
});

test("every catalogue safe area clears the bottom text band", () => {
  for (const bg of stock.BACKGROUNDS) {
    assert.equal(stock.assertSafeAreaClearOfTextBand(bg.safeArea), true, bg.id);
    assert.ok(bg.safeArea.y >= 300, `${bg.id} leaves room for the intro pill`);
  }
});

test("category detection uses generic lanes first, then the item's own words", () => {
  assert.equal(stock.detectCategory({ lane: "trading_cards" }), "cards");
  assert.equal(stock.detectCategory({ category: "diecast_cars" }), "diecast");
  assert.equal(stock.detectCategory({ category: "comics" }), "comics");
  assert.equal(stock.detectCategory({ lane: "action_figures" }), "figures");
  assert.equal(stock.detectCategory({ title: "Vintage comic book lot" }), "comics");
  assert.equal(stock.detectCategory({ title: "Die-cast model car 1:64" }), "diecast");
  assert.equal(stock.detectCategory({ title: "Robot action figure" }), "figures");
  assert.equal(stock.detectCategory({ title: "Trading card - rookie" }), "cards");
  assert.equal(stock.detectCategory({ title: "Desk lamp" }), "other");
  assert.equal(stock.detectCategory(null), "other");
  assert.equal(stock.normalizeCategoryValue("Hot Wheels"), "diecast");
  assert.equal(stock.normalizeCategoryValue("nonsense"), null);
});

test("registry probes rendered files and previews on disk (tmp output dir)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stock-reg-"));
  const prevEnv = process.env.STOCK_COMMERCIALS_DIR;
  process.env.STOCK_COMMERCIALS_DIR = dir;
  try {
    const registryLib = require("../lib/stockCommercialRegistry");
    registryLib.ensureOutputDirs(dir);
    const pending = registryLib.probeBackgrounds(dir);
    assert.equal(pending.length, 15);
    assert.ok(pending.every((b) => b.rendered === false && b.file === null));

    // Rendered loop for exactly one background + a preview still for another.
    fs.writeFileSync(path.join(registryLib.backgroundsDir(dir), "cards-holo-sweep-1.mp4"), Buffer.alloc(4096, 1));
    fs.writeFileSync(path.join(registryLib.previewsDir(dir), "comics-halftone-burst-1.png"), Buffer.alloc(2048, 2));
    // A too-small file does not count as rendered.
    fs.writeFileSync(path.join(registryLib.backgroundsDir(dir), "diecast-speed-lines-1.mp4"), Buffer.alloc(10, 3));

    const registry = registryLib.syncRegistry(dir);
    const byId = new Map(registry.backgrounds.map((b) => [b.id, b]));
    assert.equal(byId.get("cards-holo-sweep-1").rendered, true);
    assert.equal(byId.get("cards-holo-sweep-1").file, "/stock-commercials/backgrounds/cards-holo-sweep-1.mp4");
    assert.equal(byId.get("cards-holo-sweep-1").bytes, 4096);
    assert.equal(byId.get("diecast-speed-lines-1").rendered, false);
    assert.equal(byId.get("comics-halftone-burst-1").preview, "/stock-commercials/previews/comics-halftone-burst-1.png");
    assert.equal(byId.get("comics-halftone-burst-1").safeArea.width, 740);

    const reread = registryLib.readRegistry(dir);
    assert.equal(reread.version, registryLib.REGISTRY_VERSION);
    assert.equal(reread.backgrounds.length, 15);
    assert.equal(registryLib.renderedBackgroundPath("cards-holo-sweep-1", dir), path.join(registryLib.backgroundsDir(dir), "cards-holo-sweep-1.mp4"));
    assert.equal(registryLib.renderedBackgroundPath("comics-halftone-burst-1", dir), null);
  } finally {
    if (prevEnv === undefined) delete process.env.STOCK_COMMERCIALS_DIR;
    else process.env.STOCK_COMMERCIALS_DIR = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("theme spec handed to the renderers carries palette, pattern and safe area", () => {
  const spec = stock.backgroundThemeSpec("figures-spotlight-sweep-1");
  assert.equal(spec.pattern, "spotlight-sweep");
  assert.equal(spec.width, 1080);
  assert.equal(spec.height, 1920);
  assert.ok(spec.palette.accent.startsWith("#"));
  assert.deepEqual(Object.keys(spec.safeArea).sort(), ["height", "width", "x", "y"]);
  assertStockClean({ introText: spec.introText, outroText: spec.outroText, label: spec.label }, spec.id);
});
