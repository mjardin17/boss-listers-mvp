const assert = require("node:assert/strict");
const { randomFillSync } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const sharp = require("sharp");
const {
  PHOTOROOM_URL,
  LEONARDO_SYNC_URL,
  LOCAL_DEFAULT_MODEL,
  LEONARDO_MAX_BASE64_INPUT_BYTES,
  getProviderAvailability,
  localModelForEnv,
  prepareProviderInput,
  runLocalRembg,
  normalizeCutout,
  removeBackground,
} = require("../lib/backgroundRemoval");

// Stub with the same contract as the local rembg engine: given the REAL
// photo bytes it returns a PNG whose RGB pixels are the photo's own pixels
// with a transparency mask applied (center subject kept, edges transparent).
async function realPhotoLocalImpl(inputBuffer) {
  const meta = await sharp(inputBuffer).metadata();
  const w = Math.max(10, Math.round(meta.width * 0.5));
  const h = Math.max(10, Math.round(meta.height * 0.5));
  const subject = await sharp(inputBuffer)
    .extract({ left: Math.round((meta.width - w) / 2), top: Math.round((meta.height - h) / 2), width: w, height: h })
    .png()
    .toBuffer();
  const cutout = await sharp({
    create: { width: meta.width, height: meta.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: subject, left: Math.round((meta.width - w) / 2), top: Math.round((meta.height - h) / 2) }])
    .png()
    .toBuffer();
  return { buffer: cutout, provider: `Local rembg (${LOCAL_DEFAULT_MODEL})`, model: LOCAL_DEFAULT_MODEL };
}

async function cutoutPng() {
  const object = await sharp({
    create: { width: 80, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{
      input: await sharp({
        create: { width: 36, height: 58, channels: 4, background: { r: 32, g: 160, b: 62, alpha: 1 } },
      }).png().toBuffer(),
      left: 22,
      top: 21,
    }])
    .png()
    .toBuffer();
  return object;
}

function reply(body, status = 200, headers = {}) {
  return new Response(body, { status, headers });
}

test("normalized cutouts are centered 1024px PNGs with alpha and a separate white square", async () => {
  const normalized = await normalizeCutout(await cutoutPng());
  assert.equal(normalized.width, 1024);
  assert.equal(normalized.height, 1024);
  assert.ok(normalized.coveragePct > 0 && normalized.coveragePct < 100);
  const alpha = await sharp(normalized.transparent).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(alpha.info.width, 1024);
  assert.equal(alpha.data[3], 0, "transparent PNG canvas keeps a clear corner");
  const white = await sharp(normalized.whiteSquare).raw().toBuffer({ resolveWithObject: true });
  assert.equal(white.data[0], 255, "white-square output has white background");
  assert.equal(white.data[3], 255, "white-square output is opaque");
});

test("PhotoRoom runs first and returns the normalized transparent output", async () => {
  const fixture = await cutoutPng();
  const calls = [];
  const result = await removeBackground(fixture, {
    env: { PHOTOROOM_API_KEY: "test-key", LEONARDO_API_KEY: "test-key" },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return reply(fixture, 200, { "content-type": "image/png" });
    },
  });
  assert.deepEqual(calls.map((call) => call.url), [PHOTOROOM_URL]);
  assert.match(calls[0].options.headers["x-api-key"], /^test-key$/);
  assert.equal(result.provider, "PhotoRoom");
  assert.equal(result.width, 1024);
});

test("Leonardo.Ai is called automatically when PhotoRoom fails", async () => {
  const fixture = await cutoutPng();
  const calls = [];
  const result = await removeBackground(fixture, {
    env: { PHOTOROOM_API_KEY: "test-key", LEONARDO_API_KEY: "test-key" },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url === PHOTOROOM_URL) return reply("provider unavailable", 503);
      assert.equal(url, LEONARDO_SYNC_URL);
      const requestBody = JSON.parse(options.body);
      const image = requestBody.parameters.guidances.image_reference[0].image;
      assert.equal(image.type, "BASE64");
      assert.ok(requestBody.ephemeral);
      assert.ok(requestBody.base64);
      assert.ok(Buffer.from(image.data, "base64").length <= LEONARDO_MAX_BASE64_INPUT_BYTES);
      return reply(JSON.stringify({ results: [{ dataB64: fixture.toString("base64"), contentType: "image/png" }] }), 200, { "content-type": "application/json" });
    },
  });
  assert.deepEqual(calls.map((call) => call.url), [PHOTOROOM_URL, LEONARDO_SYNC_URL]);
  assert.equal(result.provider, "Leonardo.Ai");
  assert.ok(result.coveragePct > 0);
});

test("large source photos are compressed below Leonardo's documented Base64 input ceiling", async () => {
  const width = 2300;
  const height = 2300;
  const channels = 3;
  const pixels = randomFillSync(Buffer.alloc(width * height * channels));
  const source = await sharp(pixels, { raw: { width, height, channels } })
    .jpeg({ quality: 100, mozjpeg: true })
    .toBuffer();
  assert.ok(source.length > LEONARDO_MAX_BASE64_INPUT_BYTES);

  const prepared = await prepareProviderInput(source, { maxOutputBytes: LEONARDO_MAX_BASE64_INPUT_BYTES });
  const base64Length = 4 * Math.ceil(prepared.length / 3);
  assert.ok(prepared.length <= LEONARDO_MAX_BASE64_INPUT_BYTES);
  assert.ok(base64Length < 7_500_000, "base64 expansion stays below Leonardo's approximate 7.5 MB cap");
});

test("no engine available (local disabled, no paid key set) returns 503", async () => {
  await assert.rejects(
    removeBackground(await cutoutPng(), { env: { BG_REMOVE_LOCAL: "0" }, fetchImpl: async () => { throw new Error("must not fetch"); } }),
    (error) => error.status === 503 && /not configured/i.test(error.message),
  );
  assert.deepEqual(getProviderAvailability({}), { local: true, photoroom: false, leonardo: false });
  assert.deepEqual(getProviderAvailability({ BG_REMOVE_LOCAL: "0" }), { local: false, photoroom: false, leonardo: false });
});

test("free local rembg is the DEFAULT: real fixture photo, no paid call, no key needed", async () => {
  const fixturePath = path.join(__dirname, "fixtures", "bg-removal", "oddish-handheld-test.png");
  const realPhoto = await fs.readFile(fixturePath);
  let paidCalls = 0;
  const result = await removeBackground(realPhoto, {
    env: {},
    localImpl: realPhotoLocalImpl,
    fetchImpl: async () => { paidCalls += 1; throw new Error("paid provider must not be called by default"); },
  });
  assert.equal(paidCalls, 0);
  assert.equal(result.provider, `Local rembg (${LOCAL_DEFAULT_MODEL})`);
  assert.equal(result.model, LOCAL_DEFAULT_MODEL);
  assert.equal(result.width, 1024);
  assert.ok(result.coveragePct > 0 && result.coveragePct < 100);
  const white = await sharp(result.whiteSquare).raw().toBuffer({ resolveWithObject: true });
  assert.equal(white.data[0], 255, "white-square preview stays opaque white");
});

test("runLocalRembg spawns scripts/bg_remove_service.py with the allowed model and never BRIA", async () => {
  const calls = [];
  const fakeExec = async (cmd, args) => {
    calls.push({ cmd, args });
    const outputPath = args[args.indexOf("--output") + 1];
    await fs.writeFile(outputPath, await cutoutPng());
    return { stdout: JSON.stringify({ ok: true, model: "isnet-general-use" }) };
  };
  const result = await runLocalRembg(await cutoutPng(), {}, { execFileImpl: fakeExec });
  assert.equal(result.provider, `Local rembg (${LOCAL_DEFAULT_MODEL})`);
  assert.ok(calls[0].args.some((a) => String(a).endsWith("bg_remove_service.py")));
  assert.equal(calls[0].args[calls[0].args.indexOf("--model") + 1], "isnet-general-use");
  // u2net is allowed; anything else (e.g. a BRIA model) falls back to the default.
  assert.equal(localModelForEnv({ REMBG_MODEL: "u2net" }), "u2net");
  assert.equal(localModelForEnv({ REMBG_MODEL: "bria-rmbg-2.0" }), LOCAL_DEFAULT_MODEL);
  assert.equal(localModelForEnv({}), LOCAL_DEFAULT_MODEL);
});

test("synthetic handheld and cluttered card photos exist for opt-in live provider checks", async () => {
  const root = path.join(__dirname, "fixtures", "bg-removal");
  for (const name of ["oddish-handheld-test.png", "oddish-cluttered-test.png"]) {
    const file = path.join(root, name);
    const metadata = await sharp(await fs.readFile(file)).metadata();
    assert.equal(metadata.format, "png");
    assert.ok(metadata.width >= 1000 && metadata.height >= 1000);
  }
});
