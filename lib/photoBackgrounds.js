// Photo Studio Step 2: code-generated generic backgrounds for a cutout.
//
// Every background is generated procedurally here (flat color, gradient, or
// simple deterministic texture) — no stock art, no brand imagery. The item's
// own pixels are composited untouched over the background; a soft contact
// shadow derived from the cutout's alpha sits under the item. "original"
// means keep the user's photo exactly as-is (no background is applied).

const sharp = require("sharp");

const PHOTO_BACKGROUNDS = [
  { id: "white", label: "White (marketplace standard)" },
  { id: "light-grey", label: "Light grey" },
  { id: "soft-gradient", label: "Soft gradient" },
  { id: "wood", label: "Wood" },
  { id: "marble", label: "Marble" },
  { id: "felt", label: "Felt" },
  { id: "black-display", label: "Black display" },
  { id: "original", label: "Keep original" },
];

const BACKGROUND_IDS = PHOTO_BACKGROUNDS.map((b) => b.id);
const CANVAS_SIZE = 1024;

// Deterministic pseudo-random source so textures look the same every run.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

// Build raw RGB pixels for a background. pixel(x, y, rand) -> [r, g, b].
// `rand` is a fresh deterministic value per pixel; smooth textures should
// rely on x/y math, grainy ones may use rand directly.
function rawBackground(size, pixelFn, seed = 1) {
  const rand = mulberry32(seed);
  const data = Buffer.alloc(size * size * 3);
  let i = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b] = pixelFn(x, y, rand());
      data[i] = clamp255(r); data[i + 1] = clamp255(g); data[i + 2] = clamp255(b);
      i += 3;
    }
  }
  return data;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

const GENERATORS = {
  white: (size) => rawBackground(size, () => [255, 255, 255], 11),
  "light-grey": (size) => rawBackground(size, (x, y) => {
    const t = y / size;
    const base = lerp(226, 205, t);
    return [base, base, base + 2];
  }, 12),
  "soft-gradient": (size) => rawBackground(size, (x, y) => {
    const t = y / size;
    const edge = Math.max(0, (Math.abs(x - size / 2) / (size / 2) - 0.55)) * 10;
    return [
      lerp(247, 203, t) - edge,
      lerp(249, 213, t) - edge,
      lerp(252, 226, t) - edge,
    ];
  }, 13),
  wood: (size) => {
    const rand = mulberry32(14);
    // Pre-roll per-row grain phases so grain is continuous along a plank.
    const rowPhase = Array.from({ length: size }, () => rand() * Math.PI * 2);
    const rowShade = Array.from({ length: size }, () => 0.92 + rand() * 0.16);
    const plank = (y) => Math.floor(y / (size / 4));
    return rawBackground(size, (x, y) => {
      const seam = y % (size / 4) < 3 ? 0.55 : 1;
      const grain = 0.9 + 0.1 * Math.sin(x * 0.045 + rowPhase[y] + Math.sin(y * 0.4) * 1.5);
      const s = rowShade[y] * grain * seam;
      return [146 * s, 102 * s, 62 * s];
    }, 14);
  },
  marble: (size) => rawBackground(size, (x, y) => {
    const warp = Math.sin(x * 0.008 + Math.sin(y * 0.01) * 2.2) + Math.sin(y * 0.006 + Math.sin(x * 0.009) * 1.8);
    const vein = Math.abs(Math.sin((x * 0.55 + y * 0.62 + warp * 90) * 0.012));
    const thin = Math.pow(1 - vein, 14);
    const soft = Math.pow(1 - vein, 3) * 0.16;
    const base = 242 - soft * 90;
    const c = base - thin * 130;
    return [c, c - thin * 6, c + 2 - thin * 4];
  }, 15),
  felt: (size) => rawBackground(size, (x, y, r) => {
    const n = (r - 0.5) * 26;
    const drift = Math.sin(x * 0.002) * 5 + Math.sin(y * 0.003) * 4;
    return [88 + n + drift, 96 + n + drift, 104 + n + drift];
  }, 16),
  "black-display": (size) => rawBackground(size, (x, y) => {
    const dx = (x - size / 2) / (size / 2);
    const dy = (y - size * 0.42) / (size / 2);
    const glow = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy)) * 34;
    return [14 + glow, 14 + glow, 17 + glow];
  }, 17),
};

function isPhotoBackgroundId(id) {
  return BACKGROUND_IDS.includes(id);
}

async function renderPhotoBackground(id, size = CANVAS_SIZE) {
  if (!GENERATORS[id]) throw new Error(`Unknown photo background "${id}"`);
  const raw = GENERATORS[id](size);
  let pipeline = sharp(raw, { raw: { width: size, height: size, channels: 3 } });
  if (id === "marble") pipeline = pipeline.blur(1.2);
  if (id === "felt") pipeline = pipeline.blur(0.7); // keeps the fine grain, compresses sanely
  return pipeline.png({ compressionLevel: 9, palette: false }).toBuffer();
}

// Soft contact shadow: black silhouette of the cutout's alpha, blurred and
// softened, nudged down so it reads as grounding shadow under the item.
async function contactShadowPng(cutoutBuffer, size) {
  const alpha = await sharp(cutoutBuffer)
    .resize(size, size, { fit: "fill" })
    .extractChannel(3)
    .blur(18)
    .linear(0.34, 0)
    .png()
    .toBuffer();
  return sharp({
    create: { width: size, height: size, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .joinChannel(alpha)
    .png({ compressionLevel: 9, palette: false })
    .toBuffer();
}

// Composite the (transparent, square) cutout over a generated background
// with a soft contact shadow. For "original" the cutout is returned
// unchanged (the caller keeps the user's original photo instead).
async function applyPhotoBackground(cutoutBuffer, backgroundId, options = {}) {
  const size = Number(options.size) || CANVAS_SIZE;
  if (backgroundId === "original" || !backgroundId) {
    return { buffer: cutoutBuffer, backgroundId: "original", shadow: false };
  }
  if (!GENERATORS[backgroundId]) throw new Error(`Unknown photo background "${backgroundId}"`);
  const background = await renderPhotoBackground(backgroundId, size);
  const cutout = await sharp(cutoutBuffer)
    .resize(size, size, { fit: "fill" })
    .png({ compressionLevel: 9, palette: false })
    .toBuffer();
  const shadow = await contactShadowPng(cutout, size);
  const buffer = await sharp(background)
    .composite([
      { input: shadow, left: 0, top: Math.round(size * 0.014) },
      { input: cutout, left: 0, top: 0 },
    ])
    .png({ compressionLevel: 9, palette: false })
    .toBuffer();
  return { buffer, backgroundId, shadow: true };
}

module.exports = {
  PHOTO_BACKGROUNDS,
  BACKGROUND_IDS,
  CANVAS_SIZE,
  isPhotoBackgroundId,
  renderPhotoBackground,
  applyPhotoBackground,
};
