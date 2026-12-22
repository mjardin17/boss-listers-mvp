const assert = require("node:assert/strict");
const { test } = require("node:test");
const v7 = require("../lib/commercialV7");

test("local script writer supports all eleven truthful styles (incl. late-night host) and judge scores them", () => {
  assert.equal(v7.STYLES.length, 11);
  for (const style of v7.STYLES) {
    const draft = v7.fallbackScript({ title: "Test fixture item", price: "", description: "Fixture-only description" }, style);
    const judged = v7.judgeScript(draft);
    assert.ok(judged.script.scenes.length >= 3);
    assert.ok(judged.score.total > 0);
    assert.ok(draft.scenes.every((scene) => scene.voice && scene.text));
  }
  const testimonial = v7.fallbackScript({ title: "Thing" }, "testimonial-style");
  assert.match(testimonial.scenes[2].text, /No customer review/);
});

test("Ollama-compatible writer is tested against a stub, never a live endpoint", async () => {
  let seenUrl = "";
  const result = await v7.writeWithOllama({ title: "Sample" }, "talking-head", {
    baseUrl: "http://127.0.0.1:11434/v1", model: "test-model",
    fetch: async (url, init) => {
      seenUrl = url;
      const body = JSON.parse(init.body);
      assert.equal(body.model, "test-model");
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ scenes: [
        { duration: 3, voice: "Host", text: "Here is one", visual: "Show item" },
        { duration: 3, voice: "Host", text: "Notice the finish", visual: "Close detail" },
        { duration: 3, voice: "Host", text: "Explore the listing", visual: "End frame" },
      ] }) } }] }) };
    },
  });
  assert.equal(seenUrl, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(result.script.generatedBy, "local-model");
  await assert.rejects(() => v7.writeWithOllama({}, "talking-head", { fetch: async () => ({ ok: false, status: 503 }) }), /returned 503/);
});

test("URL price parsing never fabricates a fallback amount", () => {
  const { parsePrice } = require("../lib/ads4now/urlIngest");
  assert.equal(parsePrice(null), null);
  assert.equal(parsePrice("not listed"), null);
  assert.equal(parsePrice("$12.50"), 12.5);
  assert.equal(v7.cleanProduct({ title: "Item", price: null }).price, "");
});

test("AI film cost is displayed and confirmation stays a no-spend stub", () => {
  const estimate = v7.costEstimate(12, 0.03);
  assert.equal(estimate.total, 0.36);
  assert.equal(estimate.paidCallEnabled, false);
  assert.throws(() => v7.confirmFilmSpend(estimate, false), /Explicit confirmation/);
  assert.equal(v7.confirmFilmSpend(estimate, true).paidCallMade, false);
});

test("captions, formats, compliance and seller price remain explicit", () => {
  assert.deepEqual(v7.RATIOS["9:16"], [1080, 1920]);
  assert.deepEqual(v7.RATIOS["3:4"], [1080, 1440]);
  const p = { title: "Actual item", price: "" };
  const pack = v7.captionPack(p, { scenes: [{ text: "A closer look" }] }, "shorts");
  assert.doesNotMatch(pack.caption, /\$/);
  assert.equal(pack.preset, "shorts");
  assert.equal(v7.complianceCheck("Guaranteed best-selling cure").ok, false);
  assert.equal(v7.complianceCheck("A product spotlight", { aiGeneratedLabel: true }).aiGeneratedLabel, true);
});

test("product lock preserves photo identity; shot chains, reruns and one-second repairs are isolated", () => {
  const shots = require("../lib/commercialV7Shots");
  const photo = "/uploads/seller-photo.jpg";
  const original = shots.chainShots([
    shots.makeShot({ id: "a", productPhoto: photo, camera: "soft" }),
    shots.makeShot({ id: "b", productPhoto: photo, camera: "bold" }),
  ]);
  assert.deepEqual(original[1].startKeyframe, original[0].endKeyframe);
  const rerun = shots.rerunShot(original, "b", { camera: "mid" });
  assert.equal(rerun[1].productPhoto, photo);
  assert.equal(rerun[1].redrawProduct, false);
  assert.deepEqual(rerun[1].startKeyframe, original[1].startKeyframe);
  const fixed = shots.repairOneSecond(rerun, "b", 1, "Correct one caption");
  assert.equal(fixed[1].repairs[1], "Correct one caption");
  assert.equal(fixed[0].repairs, undefined);
  assert.throws(() => shots.makeShot({ id: "x", productPhoto: photo, camera: "warp" }), /camera/);
});

test("CLI accepts real source selectors and topic previews without inventing an item", async () => {
  const cli = require("./commercial");
  assert.deepEqual(cli.parseArgs(["SKU-1", "--format", "3:4", "--style", "unboxing"]).opts, { format: "3:4", style: "unboxing", output: "public/commercials" });
  let printed = "";
  const originalWrite = process.stdout.write;
  process.stdout.write = (text) => { printed += text; return true; };
  try { assert.equal(await cli.run(["--topic", "how to organize a desk", "--style", "mini-drama"]), 0); }
  finally { process.stdout.write = originalWrite; }
  const result = JSON.parse(printed);
  assert.equal(result.video, null);
  assert.match(result.script.style, /mini-drama/);
  assert.match(result.note, /Nothing posted/);
});

test("presenter library storage persists only local reference metadata", () => {
  const lib = require("../lib/presenterLibrary");
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
  const presenter = lib.createPresenter({ id: "persona-test", name: "Locally saved", references: { front: "/uploads/front.jpg" } });
  lib.writePresenters(storage, [presenter]);
  const read = lib.readPresenters(storage);
  assert.equal(read[0].name, "Locally saved");
  assert.equal(read[0].references.front, "/uploads/front.jpg");
  assert.equal(read[0].generation, "stub-only");
  assert.equal(lib.readPresenters({ getItem: () => "not-json" }).length, 0);
});

test("batch limit, local presenter record and MCP definition are suggestion-only", () => {
  const products = Array.from({ length: 10 }, (_, i) => ({ id: `test-fixture-product-${i}`, title: `Test fixture item ${i}`, price: "" }));
  const batch = v7.makeBatch(products);
  assert.equal(batch.length, 10);
  assert.equal(batch[0].postingPlan, "suggestion-only");
  assert.deepEqual(batch[0].cuts, ["A", "B"]);
  assert.throws(() => v7.makeBatch([...products, {}]), /at most 10/);
  const persona = v7.presenterRecord({ name: "Seller persona", references: { front: "/local/front.jpg" } });
  assert.equal(persona.references.front, "/local/front.jpg");
  assert.equal(persona.generation, "stub-only");
  assert.equal(v7.mcpToolDefinition().name, "make_commercial");
});

test("every site gets its own shape, length and caption pack", () => {
  const want = { tiktok: [1080, 1920], reels: [1080, 1920], shorts: [1080, 1920], youtube: [1920, 1080], facebook: [1080, 1080], x: [1920, 1080], linkedin: [1080, 1080], threads: [1080, 1350], pinterest: [1080, 1620] };
  assert.deepEqual(Object.keys(want).sort(), [...v7.PRESETS].sort());
  const product = { title: "Fixture mug", price: "12", description: "Fixture-only description" };
  const script = v7.fallbackScript(product, "talking-head");
  const packs = v7.allSitePacks(product, script);
  assert.equal(packs.length, 9);
  for (const pack of packs) {
    assert.deepEqual([pack.width, pack.height], want[pack.site], pack.site);
    assert.ok(pack.seconds <= pack.maxSeconds);
    assert.equal(pack.beatSeconds * 4, pack.seconds);
    assert.ok(pack.captionPack.caption.length <= pack.captionMax);
    assert.ok(pack.captionPack.hashtags.length <= pack.hashtagCount);
    assert.ok(pack.captionPack.hashtags.length >= 1);
  }
  assert.ok(v7.sitePlan("shorts").seconds <= 60);
  assert.ok(v7.sitePlan("tiktok").hookFirstSecond);
  assert.ok(v7.sitePlan("youtube").seconds > v7.sitePlan("tiktok").seconds);
  assert.ok(v7.sitePlan("x").seconds < v7.sitePlan("youtube").seconds);
  assert.equal(v7.captionPack(product, script, "linkedin").hook.startsWith("Now available"), true);
  assert.throws(() => v7.sitePlan("myspace"), /Unknown platform preset/);
  const long = v7.captionPack({ title: "x".repeat(400) }, script, "x");
  assert.ok(long.caption.length <= 240);
});

test("commercial CLI accepts --site and every site has a renderer size", () => {
  const { parseArgs } = require("./commercial");
  assert.equal(parseArgs(["abc", "--site", "all"]).opts.site, "all");
  const py = require("node:fs").readFileSync(require("node:path").join(__dirname, "quick_commercial.py"), "utf8");
  for (const site of v7.PRESETS) {
    const { width, height } = v7.sitePlan(site);
    assert.ok(py.includes(`"${site}": (${width}, ${height},`), site);
  }
});
