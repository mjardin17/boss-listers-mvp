const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const engine = require("../lib/campaigns/engine");
const { createStore } = require("../lib/campaigns/store");

const NOW = Date.parse("2026-12-05T15:00:00.000Z");
const OLD = "2020-01-01T00:00:00.000Z";

function row(over) {
  return {
    sku: "toy-1",
    title: "Blue toy car",
    description: "Metal body.",
    price: 19.99,
    quantity: 2,
    status: "active",
    image_url: "https://cdn.example.com/car.jpg",
    condition: "Used",
    category: "Toys",
    slug: "blue-toy-car",
    shipping_cost: 4.5,
    created_at: OLD,
    ...over,
  };
}

function campaign(rows, options) {
  return engine.buildCampaign(rows, { now: NOW, storeUrl: "https://shop.example.com", pipelineAvailable: false, ...options });
}

test("captions use listing facts, drop banned claims, and differ by platform", () => {
  const built = campaign([row({
    title: "Best-selling blue toy car",
    description: "Customers love this. Metal body. Guaranteed to cure boredom.",
  })]);
  const item = built.items["toy-1"];
  assert.ok(item);
  assert.deepStrictEqual(item.facts.sort(), ["category", "condition", "description", "link", "price", "quantity", "shipping", "title"].sort());
  for (const platform of ["tiktok", "reels", "shorts"]) {
    const caption = item.captions[platform].caption;
    assert.match(caption, /blue toy car/i);
    assert.match(caption, /\$19\.99/);
    assert.match(caption, /https:\/\/shop\.example\.com\/product\/blue-toy-car/);
    assert.doesNotMatch(caption, /best-selling|customers love|guaranteed|cure|free shipping|sells out|unbeatable|number one/i);
  }
  assert.match(item.captions.reels.caption, /Metal body/);
  assert.match(item.captions.reels.caption, /\+ \$4\.50 shipping/);
  assert.match(item.captions.reels.caption, /Condition: Used/);
  assert.match(item.captions.reels.caption, /Quantity: 2/);
  assert.doesNotMatch(item.captions.tiktok.caption, /Metal body/);
  assert.notStrictEqual(item.captions.tiktok.caption, item.captions.reels.caption);
  assert.ok(item.captions.shorts.title.length <= 100);
});

test("a title that is only a banned claim is left out instead of rewritten into a new claim", () => {
  const built = campaign([row({ sku: "bad", title: "Guaranteed", description: "" })]);
  assert.strictEqual(built.items.bad, undefined);
  assert.strictEqual(built.skipped[0].sku, "bad");
  assert.strictEqual(built.summary.skipped, 1);
});

test("creative: commercial on the PC, card reel when it is not, photo otherwise", () => {
  const card = row({
    sku: "card-1",
    title: "Oddish 2022",
    category: "Trading Cards",
    slug: "oddish",
    image_url: "https://cdn.example.com/oddish.jpg",
    card_details: { set: "Lost Origin", card_number: "001/196" },
  });
  const jeans = row({ sku: "jeans-1", title: "Levi 501", category: "Jeans", slug: "jeans" });
  const onPc = campaign([card, jeans], { pipelineAvailable: true });
  assert.strictEqual(onPc.items["card-1"].creative.kind, "commercial");
  assert.strictEqual(onPc.items["card-1"].creative.maker, "commercialMaker");
  assert.match(onPc.items["card-1"].creative.fileName, /_reel_9_16\.mp4$/);
  assert.strictEqual(onPc.items["jeans-1"].creative.kind, "commercial");

  const offPc = campaign([card, jeans], { pipelineAvailable: false });
  assert.strictEqual(offPc.items["card-1"].creative.kind, "reel");
  assert.strictEqual(offPc.items["card-1"].creative.maker, "cardShowcaseReel");
  assert.match(offPc.items["card-1"].creative.reason, /card reel/);
  assert.strictEqual(offPc.items["card-1"].creative.fallback.kind, "photo");
  assert.strictEqual(offPc.items["jeans-1"].creative.kind, "photo");
  assert.match(offPc.items["jeans-1"].creative.reason, /listing photo/);

  const incomplete = campaign([row({
    sku: "card-2",
    title: "Oddish",
    category: "Trading Cards",
    card_details: { set: "Lost Origin", card_number: "001/196" },
  })]);
  assert.strictEqual(incomplete.items["card-2"].creative.kind, "photo");
  assert.match(incomplete.items["card-2"].creative.reason, /year/);

  const blank = campaign([row({ sku: "none", image_url: "", title: "No photo item" })]);
  assert.strictEqual(blank.items.none.creative.kind, "none");
});

test("filters: category, new, price, never advertised, or the whole list", () => {
  const rows = [
    row({ sku: "card", category: "Trading Cards", condition: "New", price: 12, created_at: OLD }),
    row({ sku: "old-toy", category: "Toys", condition: "Used", price: 80, created_at: OLD }),
    row({ sku: "fresh", category: "Toys", condition: "Used", price: 9, created_at: "2026-12-01T00:00:00.000Z" }),
    row({ sku: "sold", quantity: 0, price: 100 }),
    row({ sku: "draft", status: "draft", price: 100 }),
    row({ sku: "free", price: 0 }),
  ];
  const cards = campaign(rows, { filter: { category: "trading cards" } });
  assert.deepStrictEqual(Object.keys(cards.items), ["card"]);

  const onlyNew = campaign(rows, { filter: { onlyNew: true } });
  assert.deepStrictEqual(Object.keys(onlyNew.items).sort(), ["card", "fresh"]);

  const priced = campaign(rows, { filter: { minPrice: 20, maxPrice: 90 } });
  assert.deepStrictEqual(Object.keys(priced.items), ["old-toy"]);

  const unseen = campaign(rows, { filter: { neverAdvertised: true }, posted: { card: { reels: 1 } } });
  assert.ok(!unseen.items.card);
  assert.ok(unseen.items["old-toy"]);

  const everything = campaign(rows, { filter: { all: true, onlyNew: true, category: "nope" } });
  assert.deepStrictEqual(Object.keys(everything.items).sort(), ["card", "fresh", "old-toy"]);
  assert.strictEqual(everything.name, "Whole inventory");
});

test("the queue posts new and higher-value items first, then refuses to skip anyone", () => {
  const rows = [
    row({ sku: "new-lo", condition: "New", price: 10 }),
    row({ sku: "new-hi", condition: "New", price: 100 }),
    row({ sku: "used-hi", condition: "Used", price: 500 }),
    row({ sku: "used-lo", condition: "Used", price: 5 }),
    row({ sku: "again", condition: "Used", price: 9999 }),
  ];
  const built = campaign(rows, {
    limits: { tiktok: 1, reels: 0, shorts: 0 },
    days: 5,
    posted: { "new-hi": { tiktok: 1 } },
  });
  const order = built.queue.map((slot) => slot.sku);
  assert.deepStrictEqual(order, ["new-lo", "again", "used-hi", "used-lo", "new-hi"]);
  assert.ok(built.queue.every((slot) => slot.status === "planned"));
  assert.strictEqual(built.summary.waiting, 0);
});

test("daily limits cap a day, and the rest of the inventory stays waiting", () => {
  const rows = [1, 2, 3, 4].map((n) => row({ sku: `s${n}`, price: n, title: `Item ${n}` }));
  const built = campaign(rows, { limits: { tiktok: 2, reels: 0, shorts: 0 }, days: 1 });
  assert.strictEqual(built.queue.length, 2);
  assert.strictEqual(built.summary.waiting, 2);
  assert.throws(() => campaign(rows, { limits: { tiktok: 9 } }), /tiktok daily limit/);
  assert.throws(() => campaign(rows, { days: 0 }), /days/);
});

test("preview never calls a poster; live publish requires an approved batch and PUBLISH_LIVE", async () => {
  const built = campaign([row()], { limits: { tiktok: 0, reels: 1, shorts: 0 }, days: 1 });
  const day = built.queue[0].day;
  const calls = [];
  const deps = {
    postPhotoByUrl: async (platform, input, options) => {
      calls.push({ platform, input, options });
      return { success: true, url: "https://instagram.com/p/1" };
    },
    postVideoByUrl: async () => { throw new Error("video poster should not run for a photo"); },
  };

  const preview = await engine.runBatch(built, { day }, deps);
  assert.strictEqual(preview.live, false);
  assert.strictEqual(preview.posted, 0);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(preview.results[0].dryRun, true);
  assert.match(preview.results[0].note, /Nothing was posted/);
  assert.strictEqual(built.queue[0].status, "planned");

  const tooSoon = await engine.runBatch(built, { day, confirm: "PUBLISH_LIVE" }, deps);
  assert.strictEqual(tooSoon.ok, false);
  assert.match(tooSoon.error, /Approve/);
  assert.strictEqual(calls.length, 0);

  const approved = engine.approveBatch(built, { day });
  assert.strictEqual(approved.approved, 1);
  const wrong = await engine.runBatch(built, { day, confirm: "publish" }, deps);
  assert.strictEqual(wrong.posted, 0);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(built.queue[0].status, "approved");

  const live = await engine.runBatch(built, { day, confirm: "PUBLISH_LIVE" }, deps);
  assert.strictEqual(live.posted, 1);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].platform, "instagram");
  assert.strictEqual(calls[0].options.live, true);
  assert.strictEqual(calls[0].options.confirm, "PUBLISH_LIVE");
  assert.strictEqual(calls[0].input.imageUrl, "https://cdn.example.com/car.jpg");
  assert.match(calls[0].input.caption, /Blue toy car/);
  assert.strictEqual(built.queue[0].status, "posted");

  calls.length = 0;
  const again = await engine.runBatch(built, { day, confirm: "PUBLISH_LIVE" }, deps);
  assert.strictEqual(again.posted, 0);
  assert.strictEqual(calls.length, 0);
});

test("a failed live post stays approved and is not counted as posted", async () => {
  const built = campaign([row()], { limits: { tiktok: 0, reels: 1, shorts: 0 }, days: 1 });
  const day = built.queue[0].day;
  engine.approveBatch(built, { day });
  const sent = await engine.runBatch(built, { day, confirm: "PUBLISH_LIVE" }, {
    postPhotoByUrl: async () => ({ success: false, error: "Instagram said no" }),
  });
  assert.strictEqual(sent.posted, 0);
  assert.strictEqual(built.queue[0].status, "approved");
  assert.match(sent.results[0].error, /Instagram said no/);
});

test("a card reel falls back to the listing photo on Reels and waits on TikTok", async () => {
  const built = campaign([row({
    sku: "card-1",
    title: "Oddish 2022",
    category: "Trading Cards",
    slug: "oddish",
    card_details: { set: "Lost Origin", card_number: "001/196" },
  })], { limits: { tiktok: 1, reels: 1, shorts: 0 }, days: 1 });
  const day = built.queue[0].day;
  engine.approveBatch(built, { day });
  const calls = [];
  const sent = await engine.runBatch(built, { day, confirm: "PUBLISH_LIVE" }, {
    postPhotoByUrl: async (platform, input) => {
      calls.push(platform);
      assert.strictEqual(input.imageUrl, "https://cdn.example.com/car.jpg");
      return { success: true };
    },
    postVideoByUrl: async () => { calls.push("video"); return { success: true }; },
  });
  assert.deepStrictEqual(calls, ["instagram"]);
  assert.strictEqual(sent.posted, 1);
  assert.match(sent.results.find((result) => result.platform === "tiktok").note, /TikTok waits/);
  assert.match(sent.results.find((result) => result.platform === "reels").note, /listing photo/);
});

test("Shorts are captioned and never handed to a poster", async () => {
  const built = campaign([row()], { limits: { tiktok: 0, reels: 0, shorts: 1 }, days: 1 });
  const day = built.queue[0].day;
  engine.approveBatch(built, { day });
  let called = false;
  const sent = await engine.runBatch(built, { day, confirm: "PUBLISH_LIVE" }, {
    postVideoByUrl: async () => { called = true; return { success: true }; },
    postPhotoByUrl: async () => { called = true; return { success: true }; },
  });
  assert.strictEqual(called, false);
  assert.strictEqual(sent.posted, 0);
  assert.match(sent.results[0].note, /YouTube Shorts/);
  assert.strictEqual(built.queue[0].status, "approved");
});

test("preparing a commercial makes a file and does not post; live waits for that file", async () => {
  const built = campaign([row()], { pipelineAvailable: true, limits: { tiktok: 0, reels: 1, shorts: 0 }, days: 1 });
  const day = built.queue[0].day;
  engine.approveBatch(built, { day });
  let videoCalls = 0;
  const tooSoon = await engine.runBatch(built, { day, confirm: "PUBLISH_LIVE" }, {
    postVideoByUrl: async () => { videoCalls += 1; return { success: true }; },
    postPhotoByUrl: async () => { videoCalls += 1; return { success: true }; },
  });
  assert.strictEqual(videoCalls, 0);
  assert.strictEqual(tooSoon.posted, 0);
  assert.match(tooSoon.results[0].note, /not made yet/);

  const prepared = await engine.prepareCreative(built, "toy-1", {
    makeCommercial: async (product) => {
      assert.strictEqual(product.title, "Blue toy car");
      assert.strictEqual(product.image_url, "https://cdn.example.com/car.jpg");
      return { ok: true, name: "blue-toy-car_reel_9_16.mp4" };
    },
  });
  assert.strictEqual(prepared.posted, false);
  assert.strictEqual(built.items["toy-1"].creative.ready, true);

  const sent = await engine.runBatch(built, { day, confirm: "PUBLISH_LIVE" }, {
    resolveVideoAddress: async () => ({ ok: true, videoUrl: "https://cdn.example.com/reel.mp4" }),
    postVideoByUrl: async (platform, input, options) => {
      videoCalls += 1;
      assert.strictEqual(platform, "instagram");
      assert.strictEqual(input.videoUrl, "https://cdn.example.com/reel.mp4");
      assert.strictEqual(options.confirm, "PUBLISH_LIVE");
      return { success: true };
    },
  });
  assert.strictEqual(videoCalls, 1);
  assert.strictEqual(sent.posted, 1);
});

test("the pipeline check looks for make_commercial.py and does not run it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pipe-"));
  assert.strictEqual(engine.commercialPipelineAvailable({ pipelineDir: dir, pipelineAvailable: undefined }), false);
  fs.writeFileSync(path.join(dir, "make_commercial.py"), "print('no')\n");
  assert.strictEqual(engine.commercialPipelineAvailable({ pipelineDir: dir }), true);
  assert.strictEqual(engine.commercialPipelineAvailable({ pipelineAvailable: false, pipelineDir: dir }), false);
});

test("campaign plans persist per tenant, and the posted ledger survives", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "camps-"));
  const store = createStore({ dir });
  assert.throws(() => store.fileFor(".."), /tenantId/);
  await store.withTenant("tenant-1", async (data) => {
    data.campaigns.push({ id: "cmp_aaaaaaaaaaaaaaaa", queue: [], items: {}, summary: {} });
    store.rememberPosted(data, [{ sku: "toy-1", platform: "reels", posted: true }, { sku: "toy-1", platform: "tiktok", posted: false }]);
    store.write("tenant-1", data);
  });
  const saved = store.read("tenant-1");
  assert.strictEqual(saved.campaigns.length, 1);
  assert.strictEqual(saved.posted["toy-1"].reels, 1);
  assert.strictEqual(saved.posted["toy-1"].tiktok, undefined);
  const file = store.fileFor("tenant-1");
  assert.ok(file.startsWith(dir));
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /token|secret|password/i);
});
