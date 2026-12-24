// Photo Studio Step 3: crop, rotate, brightness/contrast for a photo (or
// for a cutout/background result). Pure sharp pipeline; the input buffer is
// never modified in place — callers keep the original and work on a copy.

const sharp = require("sharp");

const CROP_ASPECTS = {
  free: null,
  "1:1": [1, 1],
  "4:3": [4, 3],
  "3:2": [3, 2],
  "16:9": [16, 9],
};
const CROP_ASPECT_IDS = Object.keys(CROP_ASPECTS);

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// brightness/contrast accept slider percents (50–150, 100 = unchanged) or
// multipliers (0.5–1.5). rotate is degrees, clamped to ±45.
function normalizePhotoEdit(input = {}) {
  const factor = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1;
    const mult = n > 2 ? n / 100 : n;
    return clampNumber(mult, 1, 0.5, 1.5);
  };
  const cropAspect = CROP_ASPECT_IDS.includes(input.cropAspect) ? input.cropAspect : "free";
  return {
    brightness: factor(input.brightness),
    contrast: factor(input.contrast),
    rotate: clampNumber(input.rotate, 0, -45, 45),
    cropAspect,
  };
}

function isIdentityEdit(edit) {
  return edit.brightness === 1 && edit.contrast === 1 && edit.rotate === 0 && edit.cropAspect === "free";
}

// Largest centered rectangle of the given aspect inside width×height.
function centerCropRect(width, height, aspect) {
  const [aw, ah] = aspect;
  const target = aw / ah;
  const current = width / height;
  let w = width;
  let h = height;
  if (current > target) w = Math.round(height * target);
  else h = Math.round(width / target);
  w = Math.max(1, Math.min(width, w));
  h = Math.max(1, Math.min(height, h));
  return { left: Math.round((width - w) / 2), top: Math.round((height - h) / 2), width: w, height: h };
}

async function applyPhotoEdit(buffer, rawEdit = {}) {
  const edit = normalizePhotoEdit(rawEdit);

  // Bake EXIF orientation first so later geometry sees true dimensions.
  let current = await sharp(buffer, { limitInputPixels: 40_000_000 }).rotate().png().toBuffer();

  if (edit.rotate !== 0) {
    current = await sharp(current)
      .rotate(edit.rotate, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
  }

  const aspect = CROP_ASPECTS[edit.cropAspect];
  if (aspect) {
    const meta = await sharp(current).metadata();
    const rect = centerCropRect(meta.width, meta.height, aspect);
    current = await sharp(current).extract(rect).png().toBuffer();
  }

  if (edit.brightness !== 1 || edit.contrast !== 1) {
    const meta = await sharp(current).metadata();
    const alpha = meta.hasAlpha
      ? await sharp(current).extractChannel(3).png().toBuffer()
      : null;
    let rgb = sharp(current).removeAlpha();
    if (edit.brightness !== 1) rgb = rgb.modulate({ brightness: edit.brightness });
    if (edit.contrast !== 1) {
      const c = edit.contrast;
      rgb = rgb.linear(c, -(128 * c) + 128);
    }
    current = await rgb.png().toBuffer();
    if (alpha) current = await sharp(current).joinChannel(alpha).png().toBuffer();
  }

  return { buffer: current, edit };
}

module.exports = {
  CROP_ASPECTS,
  CROP_ASPECT_IDS,
  normalizePhotoEdit,
  isIdentityEdit,
  centerCropRect,
  applyPhotoEdit,
};
