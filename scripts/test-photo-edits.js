const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const sharp = require("sharp");
const { normalizeCutout } = require("../lib/backgroundRemoval");
const {
  normalizePhotoEdit,
  isIdentityEdit,
  centerCropRect,
  applyPhotoEdit,
} = require("../lib/photoEdits");

async function realPhoto(name) {
  return fs.readFile(path.join(__dirname, "..", "scripts", "fixtures", "bg-removal", name));
}

async function centerPixel(buffer) {
  const meta = await sharp(buffer).metadata();
  const x = Math.floor(meta.width / 2);
  const y = Math.floor(meta.height / 2);
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  const i = (y * meta.width + x) * info.channels;
  return { r: data[i], g: data[i + 1], b: data[i + 2], a: info.channels > 3 ? data[i + 3] : 255, meta };
}

test("normalizePhotoEdit: percents, multipliers, clamps, defaults, bad crop falls back to free", () => {
  assert.deepEqual(normalizePhotoEdit({}), { brightness: 1, contrast: 1, rotate: 0, cropAspect: "free" });
  assert.ok(isIdentityEdit(normalizePhotoEdit({ brightness: 100, contrast: 100, rotate: 0 })));
  assert.equal(normalizePhotoEdit({ brightness: 150 }).brightness, 1.5);
  assert.equal(normalizePhotoEdit({ brightness: 999 }).brightness, 1.5);
  assert.equal(normalizePhotoEdit({ brightness: 0.5 }).brightness, 0.5);
  assert.equal(normalizePhotoEdit({ contrast: 40 }).contrast, 0.5);
  assert.equal(normalizePhotoEdit({ rotate: 90 }).rotate, 45);
  assert.equal(normalizePhotoEdit({ rotate: -90 }).rotate, -45);
  assert.equal(normalizePhotoEdit({ cropAspect: "4:3" }).cropAspect, "4:3");
  assert.equal(normalizePhotoEdit({ cropAspect: "wallpaper" }).cropAspect, "free");
});

test("centerCropRect finds the largest centered rect for an aspect", () => {
  assert.deepEqual(centerCropRect(1000, 500, [1, 1]), { left: 250, top: 0, width: 500, height: 500 });
  assert.deepEqual(centerCropRect(500, 1000, [16, 9]), { left: 0, top: 360, width: 500, height: 281 });
});

test("brightness slider brightens (and dims) a real photo; identity edit is lossless", async () => {
  const photo = await realPhoto("oddish-handheld-test.png");
  const base = await centerPixel(photo);
  const bright = await centerPixel((await applyPhotoEdit(photo, { brightness: 150 })).buffer);
  assert.ok(bright.r >= base.r && bright.g >= base.g && bright.b >= base.b, "150% is never darker");
  assert.ok(bright.r + bright.g + bright.b > base.r + base.g + base.b, "150% is brighter overall");
  const dim = await centerPixel((await applyPhotoEdit(photo, { brightness: 50 })).buffer);
  assert.ok(dim.r + dim.g + dim.b < base.r + base.g + base.b, "50% is darker overall");

  const identity = await applyPhotoEdit(photo, { brightness: 100, contrast: 100, rotate: 0, cropAspect: "free" });
  const idPx = await centerPixel(identity.buffer);
  assert.deepEqual([idPx.r, idPx.g, idPx.b], [base.r, base.g, base.b]);
});

test("contrast slider widens dark/light spread on a real photo", async () => {
  const photo = await realPhoto("oddish-cluttered-test.png");
  async function spread(buffer) {
    // Mean distance from mid-grey (the full 0-255 range is already present
    // in this photo, so raw min/max cannot widen further).
    const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
    let total = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      total += Math.abs((data[i] + data[i + 1] + data[i + 2]) / 3 - 128);
      count += 1;
    }
    return total / count;
  }
  const before = await spread(photo);
  const after = await spread((await applyPhotoEdit(photo, { contrast: 150 })).buffer);
  assert.ok(after > before, `contrast 150 widens spread (${before} -> ${after})`);
});

test("crop aspect center-crops a real rectangular photo to that aspect; rotate enlarges canvas", async () => {
  const photo = await fs.readFile(path.join(__dirname, "..", "public", "wc-shorts.jpg"));
  const meta = await sharp(photo).metadata();
  const cropped = await applyPhotoEdit(photo, { cropAspect: "1:1" });
  const cm = await sharp(cropped.buffer).metadata();
  assert.equal(cm.width, cm.height);
  assert.ok(cm.width <= Math.min(meta.width, meta.height));

  const rotated = await applyPhotoEdit(photo, { rotate: 45 });
  const rm = await sharp(rotated.buffer).metadata();
  assert.ok(rm.width > meta.width || rm.height > meta.height, "45° rotation grows the canvas");
});

test("editing a transparent cutout keeps its alpha channel pixel-identical", async () => {
  // Real-fixture cutout (center subject kept) normalized like the studio does.
  const fixture = await realPhoto("oddish-handheld-test.png");
  const meta = await sharp(fixture).metadata();
  const w = Math.round(meta.width * 0.5);
  const h = Math.round(meta.height * 0.5);
  const subject = await sharp(fixture)
    .extract({ left: Math.round((meta.width - w) / 2), top: Math.round((meta.height - h) / 2), width: w, height: h })
    .png()
    .toBuffer();
  const cutout = await sharp({
    create: { width: meta.width, height: meta.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([{ input: subject, left: Math.round((meta.width - w) / 2), top: Math.round((meta.height - h) / 2) }]).png().toBuffer();
  const { transparent } = await normalizeCutout(cutout);

  const edited = (await applyPhotoEdit(transparent, { brightness: 130, contrast: 120 })).buffer;
  const before = await sharp(transparent).raw().toBuffer({ resolveWithObject: true });
  const after = await sharp(edited).raw().toBuffer({ resolveWithObject: true });
  assert.equal(after.info.width, before.info.width);
  assert.equal(after.info.height, before.info.height);
  for (let i = 3; i < before.data.length; i += 4) {
    assert.equal(after.data[i], before.data[i], "alpha channel must be untouched by brightness/contrast");
  }
  assert.equal(after.data[3], 0, "transparent corner stays transparent");
});
