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

// ---------------------------------------------------------------------------
// Step 2: item placement, preview still, and draft integration.
// ---------------------------------------------------------------------------
const placement = require("../lib/stockCommercialPlacement");

function stockItem(overrides = {}) {
  return {
    id: "s1",
    title: "Rookie trading card lot",
    lane: "trading_cards",
    category: "trading_cards",
    priceMedian: 25,
    imageUrl: "https://example.com/photo1.jpg",
    storeUrl: "https://example.com/item/1",
    ...overrides,
  };
}

test("placement builds a single-item commercial from listing data only", () => {
  const props = placement.buildStockCommercialProps({
    items: [stockItem({ fastShipping: true, graded: true, grade: "9", gradingCompany: "PSA" })],
  });
  assert.equal(props.mode, "single");
  assert.equal(props.category, "cards");
  assert.equal(props.backgroundId, "cards-holo-sweep-1");
  assert.equal(props.totalSeconds, 1.5 + 6 + 1.5);
  assert.equal(props.introText, "Trading card drop");
  const seg = props.segments[0];
  assert.equal(seg.title, "Rookie trading card lot");
  assert.equal(seg.priceText, "$25.00");
  assert.equal(seg.shippingLine, "Ships fast");
  assert.equal(seg.badgeText, "PSA 9");
  assert.equal(seg.photoUrl, "https://example.com/photo1.jpg");
  assert.deepEqual(seg.safeArea, props.backgroundSpec.safeArea);
  assert.ok(seg.captionHook && seg.captionHook.includes("Rookie trading card lot"));
});

test("placement never invents price, shipping line or badge", () => {
  const props = placement.buildStockCommercialProps({
    items: [stockItem({ priceMedian: null, price: null, fastShipping: undefined })],
  });
  const seg = props.segments[0];
  assert.equal(seg.priceText, null);
  assert.equal(seg.shippingLine, null);
  assert.equal(seg.badgeText, null);
  // Explicit listing shipping note wins verbatim.
  const withNote = placement.buildStockCommercialProps({
    items: [stockItem({ shippingNote: "Ships within 1 business day" })],
  });
  assert.equal(withNote.segments[0].shippingLine, "Ships within 1 business day");
  // Grade badge is cards-only.
  const diecast = placement.buildStockCommercialProps({
    items: [stockItem({ title: "Die-cast car 1:64", lane: "diecast", category: "diecast", graded: true, grade: "10", gradingCompany: "PSA" })],
  });
  assert.equal(diecast.segments[0].badgeText, null);
  assert.equal(diecast.category, "diecast");
});

test("placement requires a real photo and title, and the blocked-item guard applies", () => {
  assert.throws(
    () => placement.buildStockCommercialProps({ items: [stockItem({ imageUrl: "" })] }),
    /no real photo/
  );
  assert.throws(
    () => placement.buildStockCommercialProps({ items: [stockItem({ title: "  " })] }),
    /no title/
  );
  assert.throws(
    () =>
      placement.buildStockCommercialProps({
        items: [stockItem({ title: "Charizard Base Set 2 4/130", set: "Base Set 2", cardNumber: "4/130" })],
      }),
    /can.t be listed/
  );
  assert.throws(
    () => placement.buildStockCommercialProps({ items: [stockItem()], backgroundId: "does-not-exist" }),
    /Unknown stock background/
  );
  assert.throws(
    () => placement.buildStockCommercialProps({ items: [stockItem()], backgroundId: "comics-halftone-burst-1" }),
    /background, but this item is cards/
  );
});

test("roundup placement: 3-6 items, one category, per-item segments and timing", () => {
  const comic = (n) =>
    stockItem({ id: `c${n}`, title: `Comic book issue ${n}`, lane: "comics", category: "comics", imageUrl: `https://example.com/c${n}.jpg`, storeUrl: `https://example.com/comic/${n}` });
  const props = placement.buildStockCommercialProps({ items: [comic(1), comic(2), comic(3)], backgroundId: "comics-pop-panels-1" });
  assert.equal(props.mode, "roundup");
  assert.equal(props.introText, "This week's drop");
  assert.equal(props.segments.length, 3);
  assert.equal(props.totalSeconds, 1.5 + 3 * 3 + 1.5);
  assert.equal(props.segments[1].startSecond, 1.5 + 3);
  assert.throws(
    () => placement.buildStockCommercialProps({ items: [comic(1), comic(2)] }),
    /shows 3 to 6 items/
  );
  const seven = Array.from({ length: 7 }, (_, i) => comic(i + 1));
  assert.throws(() => placement.buildStockCommercialProps({ items: seven }), /shows 3 to 6 items/);
  assert.throws(
    () => placement.buildStockCommercialProps({ items: [comic(1), stockItem(), comic(3)] }),
    /mixes categories/
  );
  assert.throws(
    () => placement.buildStockCommercialProps({ items: [comic(1), comic(2), comic(3)], mode: "single" }),
    /exactly one item/
  );
});

test("preview still (SVG) shows the item in the safe area with title, price and badge, escaped", () => {
  const props = placement.buildStockCommercialProps({
    items: [stockItem({ title: 'Rookie <b>card</b> & "quote"', graded: true, grade: "9", gradingCompany: "PSA", fastShipping: true })],
  });
  const svg = placement.buildPreviewSvg(props);
  assert.ok(svg.startsWith("<svg"));
  assert.ok(svg.includes('width="1080" height="1920"'));
  assert.ok(svg.includes("&lt;b&gt;card&lt;/b&gt;"), "title is escaped");
  assert.ok(!svg.includes("<b>card</b>"));
  assert.ok(svg.includes("$25.00"));
  assert.ok(svg.includes("Ships fast"));
  assert.ok(svg.includes("PSA 9"));
  assert.ok(svg.includes("TRADING CARD DROP"));
  assert.ok(svg.includes(`x="${props.safeArea.x}"`), "safe area x from the background");
  assert.ok(svg.includes("https://example.com/photo1.jpg"), "real photo referenced, not redrawn");
});

test("stock commercial draft: kind, tracked link like normal drafts, preview still, nothing scheduled", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-stock-draft-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-stock-out-"));
  const prevData = process.env.DATA_DIR;
  const prevOut = process.env.STOCK_COMMERCIALS_DIR;
  process.env.DATA_DIR = dataDir;
  process.env.STOCK_COMMERCIALS_DIR = outDir;
  try {
    const { createDraft, getDraft } = require("../lib/videoDraft");
    const draft = await createDraft({
      items: [stockItem({ fastShipping: true })],
      channel: { name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
      format: "short",
      tenantId: "tenant-stock",
      ownerUserId: "owner-1",
      stockCommercial: { backgroundId: "cards-holo-sweep-1" },
    });
    assert.equal(draft.kind, "stock-commercial");
    assert.equal(draft.status, "drafting");
    assert.equal(draft.scheduledFor, null);
    assert.equal(draft.stockCommercial.mode, "single");
    assert.equal(draft.stockCommercial.backgroundId, "cards-holo-sweep-1");
    assert.equal(draft.stockCommercial.segments.length, 1);
    assert.equal(draft.stockCommercial.segments[0].shippingLine, "Ships fast");
    assert.ok(draft.trackedLink && draft.trackedLink.shortUrl, "tracked link present");
    assert.ok(draft.pinnedComment.includes(draft.trackedLink.shortUrl), "pinned comment carries the tracked link");
    assert.ok(draft.description.includes("See the items: " + draft.trackedLink.shortUrl));
    assert.ok(draft.stockCommercial.previewFrame.endsWith(`draft-${draft.id}.svg`));
    assert.ok(fs.existsSync(path.join(outDir, "previews", `draft-${draft.id}.svg`)), "preview still written");
    assert.ok(fs.existsSync(draft.stockCommercial.propsPath), "render props written");
    const reread = await getDraft(draft.id);
    assert.equal(reread.kind, "stock-commercial");

    // Normal drafts are unchanged: no kind, no stockCommercial block.
    const normal = await createDraft({
      items: [stockItem({ id: "n1" })],
      channel: { name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
      format: "short",
      tenantId: "tenant-stock",
      ownerUserId: "owner-1",
    });
    assert.equal(normal.kind, undefined);
    assert.equal(normal.stockCommercial, undefined);
  } finally {
    if (prevData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevData;
    if (prevOut === undefined) delete process.env.STOCK_COMMERCIALS_DIR; else process.env.STOCK_COMMERCIALS_DIR = prevOut;
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("roundup draft: one tracked link per item in the description, one draft waiting for Approve", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-stock-roundup-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-stock-roundup-out-"));
  const prevData = process.env.DATA_DIR;
  const prevOut = process.env.STOCK_COMMERCIALS_DIR;
  process.env.DATA_DIR = dataDir;
  process.env.STOCK_COMMERCIALS_DIR = outDir;
  try {
    const { createDraft } = require("../lib/videoDraft");
    const comic = (n) =>
      stockItem({ id: `c${n}`, title: `Comic book issue ${n}`, lane: "comics", category: "comics", imageUrl: `https://example.com/c${n}.jpg`, storeUrl: `https://example.com/comic/${n}` });
    const draft = await createDraft({
      items: [comic(1), comic(2), comic(3)],
      channel: { name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
      format: "short",
      tenantId: "tenant-roundup",
      ownerUserId: "owner-1",
      stockCommercial: { backgroundId: "comics-halftone-burst-1", mode: "roundup" },
    });
    assert.equal(draft.kind, "stock-commercial");
    assert.equal(draft.stockCommercial.mode, "roundup");
    assert.ok(draft.title.startsWith("This week's drop"), draft.title);
    assert.equal(draft.stockCommercial.itemLinks.length, 3);
    const shorts = draft.stockCommercial.itemLinks.map((l) => l.shortUrl);
    assert.ok(shorts.every(Boolean), "every item has a tracked short link");
    assert.equal(new Set(shorts).size, 3, "per-item links are distinct");
    for (const short of shorts) assert.ok(draft.description.includes(short), `description lists ${short}`);
    assert.equal(draft.trackedLink.utm.campaign, draft.id, "campaign still resolves to the draft for attribution");
    assert.equal(draft.status, "drafting");
    assert.equal(draft.scheduledFor, null);

    // Blocked item rejected before any draft is saved.
    await assert.rejects(
      () =>
        createDraft({
          items: [stockItem({ title: "Charizard Base Set 2 4/130", set: "Base Set 2", cardNumber: "4/130" })],
          channel: { name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
          format: "short",
          tenantId: "tenant-roundup",
          ownerUserId: "owner-1",
          stockCommercial: {},
        }),
      /can.t be listed/
    );
  } finally {
    if (prevData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prevData;
    if (prevOut === undefined) delete process.env.STOCK_COMMERCIALS_DIR; else process.env.STOCK_COMMERCIALS_DIR = prevOut;
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("calendar entries map stock drafts like other drafts and never invent a slot", () => {
  const { stockCommercialDraftEntries } = require("../lib/weeklyVideoCalendar");
  const entries = stockCommercialDraftEntries([
    { id: "plain-1", title: "Normal draft", status: "drafting", items: [] },
    {
      id: "stock-1",
      kind: "stock-commercial",
      title: "This week's drop — Trading cards (3 items)",
      status: "drafting",
      format: "short",
      channel: { name: "Cards" },
      createdAt: "2026-12-20T00:00:00.000Z",
      scheduledFor: null,
      trackedLink: { shortUrl: "https://example.com/api/v/v_x" },
      items: [{ id: "a", title: "Card A" }, { id: "b", title: "Card B" }],
      stockCommercial: { mode: "roundup", backgroundId: "cards-holo-sweep-1", backgroundLabel: "Holo sweep", previewFrame: "/stock-commercials/previews/draft-stock-1.svg" },
    },
    {
      id: "stock-2",
      kind: "stock-commercial",
      title: "Single card",
      status: "ready_for_review",
      scheduledFor: "2026-12-24T15:00:00.000Z",
      items: [{ id: "c", title: "Card C" }],
      stockCommercial: { mode: "single", backgroundId: "cards-prism-shine-1", backgroundLabel: "Prism shine" },
    },
  ]);
  assert.equal(entries.length, 2);
  const [roundup, single] = entries;
  assert.equal(roundup.bucketLabel, "Stock roundup");
  assert.equal(roundup.backgroundLabel, "Holo sweep");
  assert.equal(roundup.scheduledFor, null);
  assert.equal(roundup.scheduledDate, null);
  assert.match(roundup.scheduleNote, /No slot set/);
  assert.equal(roundup.trackedUrl, "https://example.com/api/v/v_x");
  assert.equal(single.scheduledDate, "2026-12-24");
  assert.ok(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].includes(single.dayName));
  assert.match(single.scheduleNote, /Slot set by Joshua/);
});

// ---------------------------------------------------------------------------
// Step A: the optional buy banner.
// ---------------------------------------------------------------------------
const { execFileSync, spawnSync } = require("node:child_process");
const ROOT = path.resolve(__dirname, "..");
const CONTACT = "example.com/sell-to-us";

// Renders the real Remotion composition to HTML at one moment of the video.
function renderCommercialAt(commercial, second) {
  const Module = require("node:module");
  const ts = require("typescript");
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const box = (tag) => (props) => React.createElement(tag, { style: props.style, src: props.src }, props.children);
  const fakeRemotion = {
    AbsoluteFill: box("div"),
    Img: box("img"),
    Loop: box("div"),
    OffthreadVideo: box("video"),
    interpolate: () => 1,
    staticFile: (p) => p,
    useCurrentFrame: () => Math.round(second * 30),
    useVideoConfig: () => ({ fps: 30, width: 1080, height: 1920 }),
  };
  const file = path.join(ROOT, "video", "StockCommercialComposition.tsx");
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
    fileName: file,
  });
  const mod = new Module(file);
  const localRequire = Module.createRequire(file);
  mod.require = (id) => (id === "remotion" ? fakeRemotion : localRequire(id));
  mod._compile(outputText, file);
  return renderToStaticMarkup(React.createElement(mod.exports.StockCommercialComposition, { commercial }));
}

async function withTempData(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-banner-"));
  const prev = { DATA_DIR: process.env.DATA_DIR, STOCK_COMMERCIALS_DIR: process.env.STOCK_COMMERCIALS_DIR };
  process.env.DATA_DIR = path.join(dir, "data");
  process.env.STOCK_COMMERCIALS_DIR = path.join(dir, "out");
  try {
    return await run(dir);
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("buy banner is off by default and then changes nothing", () => {
  assert.equal(stock.normalizeBannerSettings().mode, "off");
  assert.equal(stock.normalizeBannerSettings().contactLine, "", "no contact line ships with the app");
  const before = placement.buildStockCommercialProps({ items: [stockItem()] });
  assert.equal("banner" in before, false);
  const off = placement.buildStockCommercialProps({ items: [stockItem()], banner: { mode: "off", contactLine: CONTACT } });
  assert.deepEqual(off, before);
  assert.ok(!placement.buildPreviewSvg(before).includes("buy-banner"));
  for (const second of [0.5, 4, 8.9]) assert.ok(!renderCommercialAt(before, second).includes("buy-banner"));
});

test("buy banner renders in the video at the picked times", () => {
  const build = (mode) => placement.buildStockCommercialProps({ items: [stockItem()], banner: { mode, contactLine: CONTACT } });
  const edges = build("start-end");
  assert.deepEqual(edges.banner.windows, [{ start: 0, end: 2 }, { start: 7, end: 9 }]);
  for (const second of [0.5, 1.9, 7.1, 8.9]) {
    const html = renderCommercialAt(edges, second);
    assert.ok(html.includes("WE BUY CARDS") && html.includes(CONTACT), `shown at ${second}s`);
  }
  for (const second of [2, 4, 6.9]) assert.ok(!renderCommercialAt(edges, second).includes("buy-banner"), `hidden at ${second}s`);
  const whole = build("whole");
  for (const second of [0, 2, 4, 6.9, 8.9]) assert.ok(renderCommercialAt(whole, second).includes("WE BUY CARDS"), `whole video at ${second}s`);
  const svg = placement.buildPreviewSvg(placement.buildStockCommercialProps({ items: [stockItem()], banner: { mode: "whole", contactLine: "a <b> & c" } }));
  assert.ok(svg.includes("WE BUY CARDS") && svg.includes("a &lt;b&gt; &amp; c"));
});

test("buy banner words are generic per category, editable, checked, and clear of the photo and title", () => {
  const words = Object.fromEntries(stock.CATEGORY_IDS.map((id) => [id, stock.buildBannerLayer({ mode: "whole" }, id, 9).text]));
  assert.deepEqual(words, {
    cards: "WE BUY CARDS",
    comics: "WE BUY COMICS",
    diecast: "WE BUY DIE-CAST",
    figures: "WE BUY FIGURES",
    other: "WE BUY COLLECTIBLES",
  });
  assertStockClean(words, "banner defaults");
  assert.equal(stock.buildBannerLayer({ mode: "whole", texts: { cards: "Cash for cards" } }, "cards", 9).text, "CASH FOR CARDS");
  assert.throws(() => stock.normalizeBannerSettings({ texts: { cards: "We buy Pokemon" } }), /must stay generic/);
  assert.throws(() => stock.normalizeBannerSettings({ mode: "always" }), /start and end/);
  assert.throws(() => stock.normalizeBannerSettings({ contactLine: "x".repeat(49) }), /too long/);
  for (const bg of stock.BACKGROUNDS) {
    assert.ok(bg.safeArea.y + bg.safeArea.height <= stock.BANNER_BOX.y, `${bg.id} photo clears the banner`);
  }
  assert.ok(stock.BANNER_BOX.y + stock.BANNER_BOX.height <= 1530, "banner clears the title");
});

test("buy banner settings save per tenant and feed only the drafts that turn the banner on", async () => {
  await withTempData(async () => {
    const { settingsPath, readBannerSettings, saveBannerSettings } = require("../lib/stockBannerSettings");
    const { createDraft } = require("../lib/videoDraft");
    assert.equal(readBannerSettings("t1").mode, "off");
    saveBannerSettings("t1", { mode: "start-end", texts: { cards: "WE BUY CARD LOTS" }, contactLine: CONTACT });
    saveBannerSettings("t2", { mode: "whole" });
    assert.equal(readBannerSettings("t1").contactLine, CONTACT);
    assert.equal(readBannerSettings("t2").contactLine, "", "another tenant never sees the contact line");

    const make = (stockCommercial) =>
      createDraft({ items: [stockItem()], channel: { name: "Cards", niche: "cards" }, format: "short", tenantId: "t1", ownerUserId: "o1", stockCommercial });
    const propsOf = (draft) => JSON.parse(fs.readFileSync(draft.stockCommercial.propsPath, "utf8")).commercial;
    const off = await make({ backgroundId: "cards-holo-sweep-1" });
    assert.equal(propsOf(off).banner, undefined);
    assert.equal(off.stockCommercial.banner, undefined);
    const on = await make({ backgroundId: "cards-holo-sweep-1", bannerMode: "whole" });
    assert.deepEqual(on.stockCommercial.banner, { mode: "whole", text: "WE BUY CARD LOTS" });
    assert.equal(propsOf(on).banner.contactLine, CONTACT);
    await assert.rejects(() => make({ bannerMode: "sometimes" }), /start and end/);

    fs.writeFileSync(settingsPath(), "{broken");
    assert.equal(readBannerSettings("t1").mode, "off", "unreadable settings mean off");
    assert.throws(() => saveBannerSettings("t1", { mode: "off" }), "a broken file is never overwritten");
  });
});

test("no contact data in tracked files: settings are gitignored and the feature's files hold none", () => {
  const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
  const ignored = (file) => spawnSync("git", ["check-ignore", "-q", file], { cwd: ROOT }).status === 0;
  assert.ok(ignored("data/stock-banner-settings.json"));
  assert.ok(ignored("elsewhere/stock-banner-settings.json"), "ignored by name even outside data/");
  assert.equal(git("ls-files", "*stock-banner-settings.json*").trim(), "");
  assert.ok(ignored("data/stock-style-settings.json"));
  assert.ok(ignored("elsewhere/stock-style-settings.json"), "ignored by name even outside data/");
  assert.equal(git("ls-files", "*stock-style-settings.json*").trim(), "");

  const files = git("grep", "-lIiE", "stock-?_?(commercial|banner|background|style|settings)", "--", ".", ":!*.lock", ":!package-lock.json").trim().split("\n");
  assert.ok(files.includes("lib/stockCommercials.js"));
  const contactPatterns = [
    /[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/i,
    /(?<![\w.-])(\+?1[ .-]?)?(\(\d{3}\)\s?|\d{3}[ .-])\d{3}[ .-]\d{4}(?!\w)/,
    /\b(tel|mailto|sms):/i,
  ];
  for (const file of new Set([...files, "lib/stockBannerSettings.js", "lib/stockStyleSettings.js", "lib/stockSettingsFile.js"])) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const pattern of contactPatterns) assert.ok(!pattern.test(text), `${file} looks like it holds contact data (${pattern.source.slice(0, 20)})`);
  }
});

// ---------------------------------------------------------------------------
// Step B: my styles.
// ---------------------------------------------------------------------------
const FRIDAY = {
  name: "Friday card drop",
  backgroundId: "cards-sparkle-burst-1",
  introText: "Friday card drop",
  outroText: "See you next Friday",
  fontSize: "big",
  speed: "fast",
  bannerMode: "whole",
  bannerText: "WE BUY CARD LOTS",
};

test("ready-made styles: one per category, generic words, so the list is never empty", async () => {
  assert.deepEqual(stock.READY_STYLES.map((s) => s.category), stock.CATEGORY_IDS);
  for (const style of stock.READY_STYLES) {
    assert.equal(style.ready, true);
    assert.equal(stock.getBackground(style.backgroundId).category, style.category);
    assert.equal(style.bannerMode, "off", "the banner is only ever on when Joshua turns it on");
    assertStockClean({ name: style.name, introText: style.introText, outroText: style.outroText, bannerText: style.bannerText }, style.id);
    const { id, ready, ...setup } = style;
    assert.deepEqual(stock.normalizeStyle(setup), setup, `${id} is a complete setup`);
  }
  await withTempData(async () => {
    const { listStyles, deleteStyle } = require("../lib/stockStyleSettings");
    assert.deepEqual(listStyles("new-tenant"), [...stock.READY_STYLES]);
    assert.equal(deleteStyle("new-tenant", "ready-cards"), false);
    assert.deepEqual(listStyles("new-tenant"), [...stock.READY_STYLES], "ready-made styles stay");
  });
});

test("styles save, list first, replace by name, and delete, per tenant", async () => {
  await withTempData(async () => {
    const { stylesPath, listStyles, saveStyle, deleteStyle } = require("../lib/stockStyleSettings");
    const mine = (tenant) => listStyles(tenant).filter((s) => !s.ready);

    const saved = saveStyle("t1", FRIDAY);
    assert.deepEqual(saved, { id: saved.id, category: "cards", ...FRIDAY }, "the whole setup is stored");
    const comics = saveStyle("t1", { name: "Comic night", backgroundId: "comics-halftone-burst-1" });
    assert.equal(comics.introText, "Comic finds", "empty boxes keep the usual words");
    assert.deepEqual(listStyles("t1").map((s) => s.name), ["Comic night", "Friday card drop", ...stock.READY_STYLES.map((s) => s.name)]);
    assert.deepEqual(mine("t2"), [], "another tenant never sees them");

    const again = saveStyle("t1", { ...FRIDAY, name: "friday CARD drop", speed: "calm" });
    assert.equal(again.id, saved.id, "same name in the same category replaces");
    assert.deepEqual(mine("t1").map((s) => [s.name, s.speed]), [["friday CARD drop", "calm"], ["Comic night", "normal"]]);
    saveStyle("t1", { ...FRIDAY, backgroundId: "comics-pop-panels-1" });
    assert.equal(mine("t1").length, 3, "the same name in another category is its own style");

    assert.equal(deleteStyle("t2", saved.id), false, "another tenant cannot delete it");
    assert.equal(deleteStyle("t1", saved.id), true);
    assert.ok(!mine("t1").some((s) => s.id === saved.id));

    fs.writeFileSync(stylesPath(), "{broken");
    assert.deepEqual(listStyles("t1"), [...stock.READY_STYLES], "an unreadable file still leaves the ready-made styles");
    assert.throws(() => saveStyle("t1", FRIDAY), "a broken file is never overwritten");
    assert.equal(fs.readFileSync(stylesPath(), "utf8"), "{broken");
  });
});

test("styles are checked before they are saved", () => {
  const bad = (change) => () => stock.normalizeStyle({ ...FRIDAY, ...change });
  assert.throws(bad({ name: "  " }), /name first/);
  assert.throws(bad({ backgroundId: "nope" }), /Pick a background/);
  assert.throws(bad({ fontSize: "huge" }), /small, medium or big/);
  assert.throws(bad({ speed: "toString" }), /calm, normal or fast/);
  assert.throws(bad({ bannerMode: "always" }), /start and end/);
  assert.throws(bad({ introText: "x".repeat(33) }), /Intro line is too long/);
  for (const field of ["name", "introText", "outroText", "bannerText"]) {
    assert.throws(bad({ [field]: "Pokemon drop" }), /must stay generic.*pokemon/, field);
  }
});

test("one tap reuse: a style's words, banner, font size and speed reach the draft, and nothing is posted or scheduled", async () => {
  await withTempData(async (dir) => {
    const { saveBannerSettings } = require("../lib/stockBannerSettings");
    const { saveStyle, listStyles } = require("../lib/stockStyleSettings");
    const { createDraft } = require("../lib/videoDraft");
    saveStyle("t1", FRIDAY);
    assert.deepEqual(fs.readdirSync(path.join(dir, "data")), ["stock-style-settings.json"], "saving a style makes no draft and no calendar entry");
    saveBannerSettings("t1", { mode: "off", contactLine: CONTACT });

    const [style] = listStyles("t1");
    const draft = await createDraft({
      items: [stockItem()],
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      tenantId: "t1",
      ownerUserId: "o1",
      stockCommercial: { mode: "single", ...style, contactLine: "from the request" },
    });
    const { commercial } = JSON.parse(fs.readFileSync(draft.stockCommercial.propsPath, "utf8"));
    assert.equal(commercial.backgroundId, "cards-sparkle-burst-1");
    assert.equal(commercial.introText, "Friday card drop");
    assert.equal(commercial.outroText, "See you next Friday");
    assert.equal(commercial.fontScale, 1.25);
    assert.equal(commercial.segmentSeconds, 4);
    assert.equal(commercial.totalSeconds, 7);
    assert.equal(commercial.banner.text, "WE BUY CARD LOTS");
    assert.equal(commercial.banner.contactLine, CONTACT, "the contact line only ever comes from the saved settings");
    assert.equal(draft.status, "drafting");
    assert.equal(draft.scheduledFor, null);
    assert.equal(draft.publishedAt, null);
  });
});

test("font size and speed change the video and the preview; medium and normal leave it as it was", () => {
  const build = (look, extra) => placement.buildStockCommercialProps({ items: [stockItem()], look, ...extra });
  assert.deepEqual(build({ fontSize: "medium", speed: "normal" }), build(undefined));
  const sizes = (html) => [...html.matchAll(/font-size:(\d+)px/g)].map((m) => Number(m[1]));
  const { fontScale, introSize, motion, ...olderDraft } = build(undefined);
  assert.equal(renderCommercialAt(olderDraft, 1), renderCommercialAt(build(undefined), 1), "drafts made before styles look the same");
  const at = (fontSize) => sizes(renderCommercialAt(build({ fontSize }), 1));
  assert.deepEqual(at("medium").slice(0, 3), [46, 54, 38]);
  at("small").forEach((size, i) => assert.ok(size < at("medium")[i]));
  at("big").forEach((size, i) => assert.ok(size > at("medium")[i]));

  assert.deepEqual(["calm", "normal", "fast"].map((speed) => build({ speed }).totalSeconds), [11, 9, 7]);
  const three = [1, 2, 3].map((n) => stockItem({ id: `s${n}` }));
  assert.deepEqual(["calm", "normal", "fast"].map((speed) => build({ speed }, { items: three }).totalSeconds), [15, 12, 9]);
  assert.equal(build({ introText: "My three picks" }, { items: three }).introText, "My three picks");
  assert.equal(build({ introText: "" }, { items: three }).introText, "This week's drop");

  // The longest allowed line still fits beside the photo at every size.
  for (const scale of [0.8, 1, 1.25]) assert.ok(stock.introFontSize("W".repeat(32), scale) * 32 * 0.76 <= 956);

  const props = build({ introText: "Hello <there>", outroText: "Bye for now", fontSize: "big" });
  const start = placement.buildPreviewSvg(props);
  const end = placement.buildPreviewSvg(props, { moment: "end" });
  assert.ok(start.includes("HELLO &lt;THERE&gt;") && !start.includes("Bye for now"));
  assert.ok(end.includes("Bye for now") && !end.includes("HELLO"));
  assert.ok(start.includes('font-size="68"'), "the preview uses the picked size");
  const stills = stock.BACKGROUNDS.map((bg) =>
    placement.buildPreviewSvg(placement.buildStockCommercialProps({ items: [stockItem({ stockCategory: bg.category })], backgroundId: bg.id })).replaceAll(bg.id, "")
  );
  assert.equal(new Set(stills).size, stock.BACKGROUNDS.length, "every background looks different in the preview");
});

test("styles API: signed in only, saves banner and style together, lists, deletes", async () => {
  const Module = require("node:module");
  const ts = require("typescript");
  const file = path.join(ROOT, "pages", "api", "stock-commercials", "index.js");
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
  const mod = new Module(file);
  const localRequire = Module.createRequire(file);
  let session = null;
  const fakeAuth = {
    requireSession: async (req, res) => {
      if (!session) res.status(401).json({ ok: false, error: "Unauthorized" });
      return session;
    },
  };
  mod.require = (id) => (id.endsWith("/requireSession") ? fakeAuth : localRequire(id));
  mod._compile(outputText, file);
  const call = async (method, { body = null, query = {} } = {}) => {
    const out = { status: 200 };
    const res = { setHeader() {}, status(code) { out.status = code; return res; }, json(value) { out.body = value; return res; } };
    await mod.exports.default({ method, body, query, headers: {} }, res);
    return out;
  };

  await withTempData(async () => {
    assert.equal((await call("PUT", { body: { style: FRIDAY } })).status, 401);
    session = { tenantId: "t1", userId: "u1" };
    assert.equal((await call("POST")).status, 405);
    assert.equal((await call("PUT")).status, 400, "an empty save changes nothing");

    const saved = await call("PUT", { body: { style: FRIDAY, banner: { mode: "whole", contactLine: CONTACT } } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.styles[0].name, "Friday card drop");
    assert.equal(saved.body.banner.contactLine, CONTACT);
    const styleOnly = await call("PUT", { body: { style: { ...FRIDAY, name: "Second" } } });
    assert.equal("banner" in styleOnly.body, false);

    const refused = await call("PUT", { body: { style: { ...FRIDAY, name: "" }, banner: { mode: "off" } } });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /name first/);
    const listed = await call("GET");
    assert.equal(listed.body.banner.mode, "whole", "a refused save leaves the banner alone");
    assert.deepEqual(listed.body.styles.slice(0, 2).map((s) => s.name), ["Second", "Friday card drop"]);

    const deleted = await call("DELETE", { query: { style: saved.body.style.id } });
    assert.deepEqual(deleted.body.styles.filter((s) => !s.ready).map((s) => s.name), ["Second"]);
  });
});
