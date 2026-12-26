"use strict";
// scripts/test-buddy-photo-studio.js
// Photo Studio round 2: Buddy reaches the SAME Photo Studio server code the
// page uses. Covers the new StyleFrame Buddy tool (list presets / propose a
// Confirm-card render), the shared renderer confinement rules, and the
// Confirm card executing the render — nothing renders for real in this suite
// (the python engine is stubbed). Real data only; Base Set 2 Charizard 4/130
// never appears. Fake HTTP/python only.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "bl-buddy-photo-studio-"));
process.env.STYLEFRAMES_DIR = path.join(process.env.DATA_DIR, "styleframes");

const { loadTsModule } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");
const auth = require("../lib/requireSession");
const styleframeRender = require("../lib/styleframeRender");

const listProducts = async () => [];
const buddyDeps = { listProducts, listOrders: async () => [] };

// ---------- shared renderer: confinement + normalization ----------

test("renderer exposes exactly the six engine presets and safe normalization defaults", () => {
  const presets = styleframeRender.listPresets();
  assert.equal(presets.length, 6);
  assert.deepEqual(styleframeRender.VALID_PRESETS, [
    "amazon_white",
    "minimalist_dark",
    "cyber_neon",
    "luxury_warm",
    "commercial_showcase",
    "commercial_features",
  ]);
  const defaults = styleframeRender.normalizeStyleframeRequest({});
  assert.equal(defaults.preset, "amazon_white");
  assert.equal(defaults.action, "render_keyframes");
  assert.equal(defaults.sku, "item");
  assert.equal(defaults.cutoutUrl, "/cutouts/wc-shorts-cutout.png");
});

test("renderer rejects unknown presets and render actions with a 400 before touching disk", () => {
  assert.throws(() => styleframeRender.normalizeStyleframeRequest({ preset: "golden" }), /Unknown preset/);
  assert.throws(() => styleframeRender.normalizeStyleframeRequest({ renderAction: "explode" }), /Unknown action/);
  try {
    styleframeRender.normalizeStyleframeRequest({ preset: "golden" });
    assert.fail("should have thrown");
  } catch (e) {
    assert.equal(e.statusCode, 400);
  }
});

test("renderer sanitizes the sku folder so it can never escape public/styleframes", () => {
  assert.equal(styleframeRender.safeSku("wc shorts/../../evil"), "wc_shorts_______evil");
  assert.equal(styleframeRender.safeSku("../../../etc/passwd").includes("/"), false);
  assert.equal(styleframeRender.safeSku("  "), "__");
  assert.equal(styleframeRender.safeSku("a".repeat(200)).length, 64);
});

test("renderer refuses a cutout outside the public cutout/upload/styleframe roots", async () => {
  await assert.rejects(
    () => styleframeRender.renderStyleframe({ cutoutUrl: "/profiles/secret.png" }),
    (e) => e.statusCode === 400,
  );
  await assert.rejects(
    () => styleframeRender.renderStyleframe({ cutoutUrl: "/cutouts/../auth-tokens.json" }),
    (e) => e.statusCode === 400,
  );
});

test("renderer returns 404 for a missing cutout and never creates the output dir", async (t) => {
  const cwd = process.cwd();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bl-styleframe-404-"));
  process.chdir(tmp);
  try {
    await assert.rejects(
      () => styleframeRender.renderStyleframe({ cutoutUrl: "/cutouts/definitely-not-here-12345.png" }),
      (e) => e.statusCode === 404,
    );
    assert.equal(fs.existsSync(path.join(tmp, "public", "styleframes")), false);
  } finally {
    process.chdir(cwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("renderer keeps the original cutout untouched and writes only under public/styleframes/<sku>/", async (t) => {
  const cwd = process.cwd();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bl-styleframe-render-"));
  process.chdir(tmp);
  try {
    fs.mkdirSync(path.join(tmp, "public", "cutouts"), { recursive: true });
    const cutoutDisk = path.join(tmp, "public", "cutouts", "fixture-cutout.png");
    fs.writeFileSync(cutoutDisk, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
    let engineCalls = [];
    const out = await styleframeRender.renderStyleframe({
      cutoutUrl: "/cutouts/fixture-cutout.png",
      preset: "minimalist_dark",
      renderAction: "render_gif",
      sku: "fixture sku/01",
      rootDir: tmp,
      execFileImpl: async (cmd, args) => {
        engineCalls.push({ cmd, args });
        // Fake the engine: "writes" keyframes without touching the cutout.
        const outDir = args[args.indexOf("--out-dir") + 1];
        fs.mkdirSync(outDir, { recursive: true });
        for (const name of [
          "styleframe_minimalist_dark_front_0deg.png",
          "styleframe_minimalist_dark_angle_45deg.png",
          "styleframe_minimalist_dark_profile_90deg.png",
          "styleframe_minimalist_dark_dynamic_315deg.png",
          "turntable_minimalist_dark_360.gif",
        ]) fs.writeFileSync(path.join(outDir, name), Buffer.from([0]));
        return "ok";
      },
    });
    // The cutout is byte-for-byte identical
    assert.deepEqual(fs.readFileSync(cutoutDisk), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));
    assert.equal(engineCalls.length, 1);
    assert.deepEqual(engineCalls[0].args.includes("--gif"), true);
    assert.deepEqual(out.keyframes.map((k) => k.angle), [0, 45, 90, 315]);
    assert.equal(out.gif_url, "/styleframes/fixture_sku_01/turntable_minimalist_dark_360.gif");
    assert.equal(out.output_dir, "/styleframes/fixture_sku_01");
    assert.ok(fs.existsSync(path.join(tmp, "public", "styleframes", "fixture_sku_01")));
  } finally {
    process.chdir(cwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------- Buddy tool: propose_styleframe_render ----------

test("Buddy propose_styleframe_render list action is read-only and names the six presets", async () => {
  const r = await tools.runTool("propose_styleframe_render", { action: "list" }, buddyDeps);
  assert.equal(r.action, undefined, "list never creates a Confirm card");
  assert.equal(r.result.ok, true);
  assert.equal(r.result.presets.length, 6);
  assert.match(r.result.note, /Confirm card/);
  assert.match(r.result.note, /never altered/);
  // The PAGE route lists the same six presets — same shared renderer
  assert.deepEqual(
    r.result.presets.map((p) => p.id),
    styleframeRender.VALID_PRESETS,
  );
});

test("Buddy propose_styleframe_render render action waits for a Confirm card and renders nothing yet", async () => {
  const r = await tools.runTool(
    "propose_styleframe_render",
    { action: "render", cutoutUrl: "/cutouts/wc-shorts-cutout.png", preset: "amazon_white", sku: "wc-shorts" },
    buddyDeps,
  );
  assert.equal(r.result.ok, true);
  assert.match(r.result.note, /Waiting for Josh to confirm/i);
  assert.equal(r.action?.type, "render_styleframe");
  assert.equal(r.action.preset, "amazon_white");
  assert.equal(r.action.renderAction, "render_keyframes");
  assert.match(r.action.summary, /amazon_white/);
  assert.match(r.action.summary, /Nothing|original photo/i);
});

test("Buddy propose_styleframe_render render with an unknown preset errors and issues no Confirm card", async () => {
  const r = await tools.runTool(
    "propose_styleframe_render",
    { action: "render", preset: "golden", sku: "x" },
    buddyDeps,
  );
  assert.match(r.result.error || "", /preset/i);
  assert.equal(r.action, undefined);
});

test("Buddy propose_styleframe_render refuses secrets in args like every other tool", async () => {
  const r = await tools.runTool(
    "propose_styleframe_render",
    { action: "list", accessToken: "secret-token-value" },
    buddyDeps,
  );
  assert.ok(r.result.error);
  assert.match(JSON.stringify(r), /never go through chat/i);
});

test("Buddy photo_background_remove reports a spent customer budget instead of touching the photo", async () => {
  const products = [{ sku: "SHOE-1", title: "Red Running Shoes", image_url: "https://img.test/shoe.jpg" }];
  let calls = 0;
  const deps = {
    listProducts: async () => products,
    listOrders: async () => [],
    removePhotoBackground: async () => {
      calls += 1;
      return { limited: true, error: "Customer usage limit reached. Please try again later." };
    },
  };
  const r = await tools.runTool("photo_background_remove", { sku: "SHOE-1", backgroundId: "wood", brightness: 120 }, deps);
  assert.equal(calls, 1);
  assert.equal(r.result.available, false);
  assert.match(r.result.error, /usage limit/i);
});

// ---------- Confirm card execution ----------

function loadConfirmHandler() {
  const confirmPath = require.resolve("../pages/api/buddy/confirm.ts");
  delete require.cache[confirmPath];
  const handler = require(confirmPath).default;
  return async (body) => {
    const headers = {};
    const res = {
      statusCode: 200,
      setHeader(name, value) { headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await handler({ method: "POST", body, headers: {} }, res);
    return res;
  };
}

test("Confirm card executes the render through the shared renderer and keeps the cutout untouched", async (t) => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "bl-buddy-confirm-styleframe-"));
  t.mock.method(auth, "requireSession", async () => ({ tenantId: "tenant-render-test", userId: "user-render-test" }));
  let renderCalls = [];
  t.mock.method(styleframeRender, "renderStyleframe", async (input) => {
    renderCalls.push(input);
    return {
      ok: true,
      preset: input.preset,
      action: input.renderAction,
      sku: input.sku,
      keyframes: [
        { angle: 0, label: "Front 0deg", url: `/styleframes/${input.sku}/styleframe_${input.preset}_front_0deg.png` },
        { angle: 45, label: "3/4 Hero", url: `/styleframes/${input.sku}/styleframe_${input.preset}_angle_45deg.png` },
        { angle: 90, label: "Profile 90deg", url: `/styleframes/${input.sku}/styleframe_${input.preset}_profile_90deg.png` },
        { angle: 315, label: "Reverse Dynamic 315deg", url: `/styleframes/${input.sku}/styleframe_${input.preset}_dynamic_315deg.png` },
      ],
      gif_url: input.renderAction === "render_gif" ? `/styleframes/${input.sku}/turntable_${input.preset}_360.gif` : null,
      output_dir: `/styleframes/${input.sku}`,
    };
  });

  const invokeConfirm = loadConfirmHandler();
  const res = await invokeConfirm({
    action: {
      type: "render_styleframe",
      cutoutUrl: "/cutouts/wc-shorts-cutout.png",
      preset: "cyber_neon",
      renderAction: "render_gif",
      sku: "wc-shorts",
      summary: "Render cyber_neon keyframes and GIF.",
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(renderCalls.length, 1);
  assert.equal(renderCalls[0].preset, "cyber_neon");
  assert.equal(renderCalls[0].renderAction, "render_gif");
  assert.match(res.body.message, /never|untouched/i);
});

test("Confirm card render surfaces a renderer failure without claiming success", async (t) => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "bl-buddy-confirm-styleframe-fail-"));
  t.mock.method(auth, "requireSession", async () => ({ tenantId: "tenant-render-fail", userId: "user-render-fail" }));
  t.mock.method(styleframeRender, "renderStyleframe", async () => {
    const err = new Error("Cutout file not found");
    err.statusCode = 404;
    throw err;
  });
  const invokeConfirm = loadConfirmHandler();
  const res = await invokeConfirm({
    action: {
      type: "render_styleframe",
      cutoutUrl: "/cutouts/definitely-missing-98765.png",
      preset: "amazon_white",
      renderAction: "render_keyframes",
      sku: "x",
      summary: "Render it.",
    },
  });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.ok, false);
});
