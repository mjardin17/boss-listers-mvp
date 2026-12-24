const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const sharp = require("sharp");
const { normalizeCutout } = require("../lib/backgroundRemoval");
const {
  PHOTO_BACKGROUNDS,
  BACKGROUND_IDS,
  isPhotoBackgroundId,
  renderPhotoBackground,
  applyPhotoBackground,
} = require("../lib/photoBackgrounds");

// Real repo fixture photo -> transparent cutout (center subject kept), the
// same shape the local rembg engine returns after normalization.
async function realFixtureCutout() {
  const fixture = await fs.readFile(
    path.join(__dirname, "fixtures", "bg-removal", "oddish-handheld-test.png"),
  );
  const meta = await sharp(fixture).metadata();
  const w = Math.round(meta.width * 0.5);
  const h = Math.round(meta.height * 0.5);
  const left = Math.round((meta.width - w) / 2);
  const top = Math.round((meta.height - h) / 2);
  const subject = await sharp(fixture).extract({ left, top, width: w, height: h }).png().toBuffer();
  const cutout = await sharp({
    create: { width: meta.width, height: meta.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([{ input: subject, left, top }]).png().toBuffer();
  return normalizeCutout(cutout);
}

async function pixelAt(buffer, x, y) {
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return { r: data[i], g: data[i + 1], b: data[i + 2], a: info.channels > 3 ? data[i + 3] : 255 };
}

test("picker lists exactly the 8 Step-2 backgrounds and the UI offers the same ids", async () => {
  assert.deepEqual(BACKGROUND_IDS, [
    "white", "light-grey", "soft-gradient", "wood", "marble", "felt", "black-display", "original",
  ]);
  assert.equal(PHOTO_BACKGROUNDS.length, 8);
  const component = await fs.readFile(
    path.join(__dirname, "..", "components", "BackgroundRemovalTool.js"), "utf8",
  );
  for (const id of BACKGROUND_IDS) {
    assert.ok(component.includes(`"${id}"`), `BackgroundRemovalTool picker is missing "${id}"`);
    assert.ok(isPhotoBackgroundId(id));
  }
  assert.ok(!isPhotoBackgroundId("sparkles"));
});

test("every generated background renders as an opaque 1024px PNG with its expected character", async () => {
  for (const id of BACKGROUND_IDS.filter((b) => b !== "original")) {
    const buf = await renderPhotoBackground(id);
    const meta = await sharp(buf).metadata();
    assert.equal(meta.format, "png", id);
    assert.equal(meta.width, 1024, id);
    assert.equal(meta.height, 1024, id);
    assert.equal((await pixelAt(buf, 4, 4)).a, 255, `${id} is opaque`);
  }
  const white = await pixelAt(await renderPhotoBackground("white"), 4, 4);
  assert.deepEqual([white.r, white.g, white.b], [255, 255, 255]);
  const black = await pixelAt(await renderPhotoBackground("black-display"), 4, 4);
  assert.ok(black.r < 40 && black.g < 40 && black.b < 45, "black display corner stays near-black");
  const grey = await pixelAt(await renderPhotoBackground("light-grey"), 4, 4);
  assert.ok(grey.r > 180 && grey.r < 245 && Math.abs(grey.r - grey.g) < 8, "light grey is a neutral light grey");
});

test("applying a background composites the cutout untouched over it, with a soft contact shadow", async () => {
  const { transparent } = await realFixtureCutout();
  const applied = await applyPhotoBackground(transparent, "white");
  assert.equal(applied.backgroundId, "white");
  assert.equal(applied.shadow, true);

  const meta = await sharp(applied.buffer).metadata();
  assert.equal(meta.width, 1024);
  assert.equal(meta.height, 1024);

  // Corner: opaque white background (no transparency leaks through).
  const corner = await pixelAt(applied.buffer, 4, 4);
  assert.deepEqual([corner.r, corner.g, corner.b, corner.a], [255, 255, 255, 255]);

  // Item pixels untouched: wherever the cutout is fully opaque, the output
  // RGB is exactly the cutout RGB.
  const cut = await sharp(transparent).raw().toBuffer({ resolveWithObject: true });
  const out = await sharp(applied.buffer).raw().toBuffer({ resolveWithObject: true });
  let opaqueChecked = 0;
  let lastOpaqueRow = -1;
  let lastOpaqueCol = -1;
  for (let y = 0; y < 1024; y += 1) {
    for (let x = 0; x < 1024; x += 1) {
      const i = (y * 1024 + x) * 4;
      if (cut.data[i + 3] === 255) {
        opaqueChecked += 1;
        lastOpaqueRow = y;
        lastOpaqueCol = x;
        assert.equal(out.data[i], cut.data[i], `R altered at ${x},${y}`);
        assert.equal(out.data[i + 1], cut.data[i + 1], `G altered at ${x},${y}`);
        assert.equal(out.data[i + 2], cut.data[i + 2], `B altered at ${x},${y}`);
      }
    }
  }
  assert.ok(opaqueChecked > 1000, "checked a real area of the item");

  // Contact shadow: just below the item's lowest opaque pixel, over white,
  // the result is visibly darker than the far corner.
  const shadowY = Math.min(1023, lastOpaqueRow + 26);
  const shadowPixel = await pixelAt(applied.buffer, lastOpaqueCol, shadowY);
  assert.ok(shadowPixel.r < 235, `expected soft shadow below item, got ${shadowPixel.r}`);
});

test("keep original applies nothing and returns the cutout unchanged", async () => {
  const { transparent } = await realFixtureCutout();
  const applied = await applyPhotoBackground(transparent, "original");
  assert.equal(applied.backgroundId, "original");
  assert.equal(applied.shadow, false);
  assert.ok(applied.buffer.equals(transparent));
  await assert.rejects(applyPhotoBackground(transparent, "neon"), /Unknown photo background/);
  await assert.rejects(renderPhotoBackground("neon"), /Unknown photo background/);
});

test("textured backgrounds (wood/marble) composite a real-photo cutout opaquely", async () => {
  const { transparent } = await realFixtureCutout();
  for (const id of ["wood", "marble", "soft-gradient", "felt", "black-display", "light-grey"]) {
    const applied = await applyPhotoBackground(transparent, id);
    const corner = await pixelAt(applied.buffer, 4, 4);
    assert.equal(corner.a, 255, `${id} composite is fully opaque`);
    const meta = await sharp(applied.buffer).metadata();
    assert.equal(meta.width, 1024, id);
  }
});
