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
