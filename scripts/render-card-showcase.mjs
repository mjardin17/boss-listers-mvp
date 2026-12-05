#!/usr/bin/env node
/**
 * render-card-showcase.mjs
 * Standalone CLI render script: vault card → Card Showcase reel (1080×1920, 12s, h264)
 *
 * Usage (run from the repository root):
 *   node scripts/render-card-showcase.mjs          # first vault card with a photo
 *   node scripts/render-card-showcase.mjs <card-id> # a specific vault card
 *
 * Output: public/commercials/<card-id>_showcase_9_16.mp4
 *
 * Requirements:
 *   - The existing local data/card-vault.json (or CARD_VAULT_FILE) and its real card photo
 *     (personal vault data is not committed; the renderer never invents a demo card)
 *   - Remotion + bundler + renderer installed (npm dependencies)
 *   - python + opencv-python-headless, numpy, pillow (scripts/crop_card.py isolates the card
 *     and removes eligible fingers from the card edge; versioned cache prevents stale crops)
 */

import { bundle } from "@remotion/bundler";
import { getCompositions, renderMedia } from "@remotion/renderer";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { createHash } from "node:crypto";
import fs from "fs";
import { spawnSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

// ── Vault helpers ──────────────────────────────────────────────────────────────
const {
  createVault,
  getCard,
} = require("../lib/cardVault.js");
const {
  CARD_SHOWCASE_FORMAT,
  buildCardShowcaseProps,
  getFirstVaultCardWithPhoto,
  getMissingCardShowcaseFacts,
} = require("../lib/video-studio/cardShowcase.js");

// ── Crop cache ────────────────────────────────────────────────────────────────
// The folder is versioned: a crop made before the finger fix (which kept the
// seller's hand on the card) must never be reused.
const { cropCacheDir, cropCachePath } = require("../lib/cardCropCache.js");

// ── Arg parsing ────────────────────────────────────────────────────────────────
const cardIdArg = process.argv[2] ?? null;

// ── Load the existing local vault ──────────────────────────────────────────────
const vaultPath = process.env.CARD_VAULT_FILE || path.join(ROOT, "data", "card-vault.json");
const absVaultPath = path.resolve(ROOT, vaultPath);

if (!fs.existsSync(absVaultPath)) {
  console.error(
    `\n❌ Vault file not found: ${absVaultPath}\n` +
      `   Restore the existing local vault or set CARD_VAULT_FILE to its path.\n` +
      `   This renderer will not create a demo card or invent vault facts.\n`
  );
  process.exit(1);
}

const vault = createVault(absVaultPath);

// ── Find card ──────────────────────────────────────────────────────────────────
let card;
if (cardIdArg) {
  card = getCard(vault, cardIdArg);
  if (!card) {
    console.error(`\n❌ Card not found: ${cardIdArg}\n`);
    process.exit(1);
  }
} else {
  // Follow vault order exactly; do not silently skip to a later card if the first photo needs review.
  card = getFirstVaultCardWithPhoto(vault);
  if (!card) {
    console.error(`\n❌ No card with a photo found in the vault.\n`);
    process.exit(1);
  }
}

if (card.needsReview) {
  console.error(
    `\n⚠️  Card "${card.id}" is flagged needsReview=true. Fix the card data before rendering.\n`
  );
  process.exit(1);
}

const storedCardProps = buildCardShowcaseProps(card);
const missingFacts = getMissingCardShowcaseFacts(storedCardProps);
if (missingFacts.length) {
  console.error(
    `\n❌ Card "${card.id}" is missing stored showcase facts: ${missingFacts.join(", ")}.\n` +
      `   Update/confirm the vault record first; the renderer will not fill them in.\n`
  );
  process.exit(1);
}

if (!card.frontImage) {
  console.error(`\n❌ Card "${card.id}" has no frontImage.\n`);
  process.exit(1);
}

console.log(`\n📦  Card selected: ${card.id}`);
console.log(`    ${storedCardProps.cardName} | ${storedCardProps.setName} | ${storedCardProps.year} | ${storedCardProps.cardNumber}`);

// ── Resolve photo path & encode as base64 Data URI ─────────────────────────
// Remotion renders inside Chrome headless. Local file:// URLs are blocked by Chrome security,
// and localhost:3000 only serves the webpack bundle.
// Converting the image to a base64 data URI allows Chrome to load the image directly
// with zero network requests and no security blocks.

function frontImageToAbsPath(frontImage) {
  const value = typeof frontImage === "string" ? frontImage.trim() : "";
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) {
    throw new Error("The vault photo must be a local file so the card can be isolated without a network service.");
  }

  const publicRelativePath = value.replace(/^[\\/]+/, "");
  const candidates = path.isAbsolute(value)
    ? [
        value,
        path.resolve(ROOT, "public", publicRelativePath),
        path.resolve(ROOT, publicRelativePath),
      ]
    : [
        path.resolve(ROOT, "public", publicRelativePath),
        path.resolve(ROOT, value),
      ];

  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) || candidates[0];
}

let photoAbsPath;
try {
  photoAbsPath = frontImageToAbsPath(card.frontImage);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n❌ Could not use the vault photo: ${message}\n`);
  process.exit(1);
}

if (!photoAbsPath || !fs.existsSync(photoAbsPath) || !fs.statSync(photoAbsPath).isFile()) {
  console.error(`\n❌ Photo not found on disk: ${photoAbsPath || card.frontImage}\n`);
  process.exit(1);
}

// ── Card-only crop (no hands, no room) & base64 Data URL ─────────────────────
// The reel must show ONLY the card. scripts/crop_card.py finds the card,
// flattens it, cuts it out with rounded corners and removes eligible fingers
// from the card edge. Results are cached under the versioned folder so old crops
// cannot survive a cropper fix; the content hash also prevents filename collisions.
// If the crop fails we STOP: rendering the raw phone photo is never acceptable.
const croppedDir = cropCacheDir(ROOT);
const sourceImageHash = createHash("sha256")
  .update(fs.readFileSync(photoAbsPath))
  .digest("hex")
  .slice(0, 16);
const versionedCropPath = cropCachePath(ROOT, photoAbsPath);
const croppedPath = versionedCropPath.replace(/\.png$/i, `-${sourceImageHash}.png`);

if (!fs.existsSync(croppedPath)) {
  fs.mkdirSync(croppedDir, { recursive: true });
  console.log(`\n✂️  Cropping card out of photo …`);
  const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const res = spawnSync(py, [path.join(ROOT, "scripts", "crop_card.py"), photoAbsPath, croppedPath], {
    encoding: "utf8",
  });
  if (res.error || res.status !== 0) {
    const reason = res.error?.message || (res.stderr || "").trim() || `exit ${res.status}`;
    console.error(
      `\n❌ Could not isolate the card from the photo: ${reason}\n` +
        (res.status === 3
          ? `   Install deps: ${py} -m pip install opencv-python-headless numpy pillow\n`
          : res.status === 4
            ? `   A hand is on the card and could not be removed.\n` +
              `   Retake the photo with the card flat on a plain surface and no fingers on it, then re-run.\n`
            : `   Retake the photo with the card flat on a plain surface, then re-run.\n`) +
        `   Not rendering — the raw photo (hand/background) is never used.\n`
    );
    process.exit(1);
  }
}

const croppedBuffer = fs.readFileSync(croppedPath);
const photoUrl = `data:image/png;base64,${croppedBuffer.toString("base64")}`;
console.log(`    ✅ Card-only image: ${path.relative(ROOT, croppedPath)} (${Math.round(croppedBuffer.length / 1024)} KB)`);

// ── Build props from this vault row; no card data is re-entered here ──────────
const cardShowcaseProps = buildCardShowcaseProps(card, photoUrl);

console.log(`\n🎬  Showcase props:`);
console.log(`    Card Name  : ${cardShowcaseProps.cardName}`);
console.log(`    Set        : ${cardShowcaseProps.setName}`);
console.log(`    Year       : ${cardShowcaseProps.year}`);
console.log(`    Card #     : ${cardShowcaseProps.cardNumber}`);
console.log(
  `    Price      : ${cardShowcaseProps.customerPrice !== null ? `$${cardShowcaseProps.customerPrice.toFixed(2)}` : "(none — not stored in vault)"}`
);
console.log(`    Card image : ${path.relative(ROOT, croppedPath)}`);

// ── Output path ───────────────────────────────────────────────────────────────
const slug = card.id.replace(/[^a-z0-9-]/gi, "-").toLowerCase();
const outputDir = path.join(ROOT, "public", "commercials");
fs.mkdirSync(outputDir, { recursive: true });
const outputFile = path.join(outputDir, `${slug}_showcase_9_16.mp4`);

console.log(`\n📁  Output: ${outputFile}`);

// ── Remotion bundle ───────────────────────────────────────────────────────────
const entryPoint = path.join(ROOT, "video", "index.ts");
console.log(`\n📦  Bundling ${entryPoint} …`);

const serveUrl = await bundle({
  entryPoint,
  webpackOverride: (config) => config,
});

console.log(`    ✅ Bundle ready: ${serveUrl}`);

// ── Verify CardShowcase composition exists ────────────────────────────────────
const compositions = await getCompositions(serveUrl, {
  inputProps: { card: cardShowcaseProps },
});

const composition = compositions.find((c) => c.id === "CardShowcase");
if (!composition) {
  console.error(
    `\n❌ Composition "CardShowcase" not found in bundle.\n` +
      `   Found: ${compositions.map((c) => c.id).join(", ")}\n`
  );
  process.exit(1);
}

const actualFormat = {
  width: composition.width,
  height: composition.height,
  fps: composition.fps,
  durationInFrames: composition.durationInFrames,
};
if (Object.keys(CARD_SHOWCASE_FORMAT).some((key) => actualFormat[key] !== CARD_SHOWCASE_FORMAT[key])) {
  throw new Error(
    `CardShowcase format mismatch: expected ${JSON.stringify(CARD_SHOWCASE_FORMAT)}, got ${JSON.stringify(actualFormat)}`
  );
}

console.log(
  `    ✅ Composition found: CardShowcase (${composition.width}×${composition.height}, ${composition.durationInFrames} frames @ ${composition.fps}fps)`
);

// ── Render ────────────────────────────────────────────────────────────────────
console.log(`\n🎥  Rendering …`);

await renderMedia({
  composition,
  serveUrl,
  codec: "h264",
  outputLocation: outputFile,
  inputProps: { card: cardShowcaseProps },
  onProgress: ({ progress }) => {
    const pct = Math.round(progress * 100);
    process.stdout.write(`\r    Progress: ${pct}%   `);
  },
  timeoutInMilliseconds: 5 * 60 * 1000, // 5-minute cap
});

process.stdout.write("\n");
console.log(`\n✅  Render complete!`);



// ── Report ────────────────────────────────────────────────────────────────────
const stat = fs.statSync(outputFile);
const sizeMB = (stat.size / 1024 / 1024).toFixed(2);

console.log(`
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  CARD SHOWCASE RENDER COMPLETE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Card used   : ${card.id}
               ${cardShowcaseProps.cardName} · ${cardShowcaseProps.setName} · ${cardShowcaseProps.year} · ${cardShowcaseProps.cardNumber}
  Output file : ${outputFile}
  File size   : ${sizeMB} MB
  Dimensions  : ${composition.width}×${composition.height} (9:16) · ${composition.durationInFrames / composition.fps}s · h264
  Price shown : ${cardShowcaseProps.customerPrice !== null ? `$${cardShowcaseProps.customerPrice.toFixed(2)} (from vault)` : "none (not stored)"}

  Re-render this card: node scripts/render-card-showcase.mjs ${card.id}
  Render any card:     node scripts/render-card-showcase.mjs <card-id>
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
`);
