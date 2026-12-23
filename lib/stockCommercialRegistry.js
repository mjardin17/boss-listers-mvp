"use strict";
// lib/stockCommercialRegistry.js
// Server/CLI-side registry for the rendered stock backgrounds.
// Rendered files live in a gitignored output folder (public/stock-commercials)
// next to a small generated registry.json. The catalogue in
// lib/stockCommercials.js is the source of truth; this module only records
// which renders actually exist on disk (file, bytes, preview still).

const fs = require("fs");
const path = require("path");
const { BACKGROUNDS, WIDTH, HEIGHT } = require("./stockCommercials");
const { buildPreviewSvg } = require("./stockCommercialPlacement");

const REGISTRY_VERSION = 1;
const MIN_RENDERED_BYTES = 1024;

function getOutputDir() {
  return process.env.STOCK_COMMERCIALS_DIR || path.join(process.cwd(), "public", "stock-commercials");
}

function backgroundsDir(outputDir = getOutputDir()) {
  return path.join(outputDir, "backgrounds");
}

function previewsDir(outputDir = getOutputDir()) {
  return path.join(outputDir, "previews");
}

function draftsDir(outputDir = getOutputDir()) {
  return path.join(outputDir, "drafts");
}

function registryPath(outputDir = getOutputDir()) {
  return path.join(outputDir, "registry.json");
}

function specPath(outputDir = getOutputDir()) {
  return path.join(outputDir, "spec.json");
}

function backgroundFileName(id) {
  return `${id}.mp4`;
}

function backgroundAbsPath(id, outputDir = getOutputDir()) {
  return path.join(backgroundsDir(outputDir), backgroundFileName(id));
}

function backgroundPublicUrl(id) {
  return `/stock-commercials/backgrounds/${backgroundFileName(id)}`;
}

function previewPublicUrl(fileName) {
  return `/stock-commercials/previews/${fileName}`;
}

function statOrNull(file) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

// Probe the output folder and build registry entries (no writes).
function probeBackgrounds(outputDir = getOutputDir()) {
  return BACKGROUNDS.map((bg) => {
    const mp4 = backgroundAbsPath(bg.id, outputDir);
    const stat = statOrNull(mp4);
    const rendered = Boolean(stat && stat.size >= MIN_RENDERED_BYTES);

    let preview = null;
    for (const ext of ["png", "svg"]) {
      const candidate = path.join(previewsDir(outputDir), `${bg.id}.${ext}`);
      const pStat = statOrNull(candidate);
      if (pStat && pStat.size > 0) {
        preview = previewPublicUrl(`${bg.id}.${ext}`);
        break;
      }
    }

    return {
      id: bg.id,
      category: bg.category,
      categoryLabel: bg.categoryLabel,
      label: bg.label,
      pattern: bg.pattern,
      width: bg.width || WIDTH,
      height: bg.height || HEIGHT,
      fps: bg.fps,
      seconds: bg.seconds,
      durationInFrames: bg.durationInFrames,
      palette: { ...bg.palette },
      safeArea: { ...bg.safeArea },
      introText: bg.introText,
      outroText: bg.outroText,
      rendered,
      file: rendered ? backgroundPublicUrl(bg.id) : null,
      bytes: rendered ? stat.size : 0,
      preview,
      renderedAt: rendered ? stat.mtime.toISOString() : null,
    };
  });
}

function writeRegistry(entries, outputDir = getOutputDir()) {
  fs.mkdirSync(outputDir, { recursive: true });
  const registry = {
    version: REGISTRY_VERSION,
    generatedAt: new Date().toISOString(),
    width: WIDTH,
    height: HEIGHT,
    backgrounds: entries,
  };
  fs.writeFileSync(registryPath(outputDir), JSON.stringify(registry, null, 2) + "\n", "utf8");
  return registry;
}

function syncRegistry(outputDir = getOutputDir()) {
  const entries = probeBackgrounds(outputDir);
  return writeRegistry(entries, outputDir);
}

function readRegistry(outputDir = getOutputDir()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(registryPath(outputDir), "utf8"));
    if (parsed && Array.isArray(parsed.backgrounds)) return parsed;
  } catch {
    return null;
  }
  return null;
}

// Absolute path of the rendered loop for a background, or null when it has not
// been rendered yet (placement then falls back to drawing the same theme).
function renderedBackgroundPath(id, outputDir = getOutputDir()) {
  const file = backgroundAbsPath(id, outputDir);
  const stat = statOrNull(file);
  return stat && stat.size >= MIN_RENDERED_BYTES ? file : null;
}

// Quick preview still for a draft, written next to the background previews.
function writeStockPreview(props, { fileName, outputDir } = {}) {
  const safeName = String(fileName || `stock-preview-${Date.now()}.svg`).replace(/[^a-zA-Z0-9._-]/g, "-");
  const dir = previewsDir(outputDir || getOutputDir());
  fs.mkdirSync(dir, { recursive: true });
  const absPath = path.join(dir, safeName);
  fs.writeFileSync(absPath, buildPreviewSvg(props), "utf8");
  return { absPath, fileName: safeName, publicUrl: previewPublicUrl(safeName) };
}

function ensureOutputDirs(outputDir = getOutputDir()) {
  for (const dir of [outputDir, backgroundsDir(outputDir), previewsDir(outputDir), draftsDir(outputDir)]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return outputDir;
}

module.exports = {
  REGISTRY_VERSION,
  MIN_RENDERED_BYTES,
  getOutputDir,
  backgroundsDir,
  previewsDir,
  draftsDir,
  registryPath,
  specPath,
  backgroundFileName,
  backgroundAbsPath,
  backgroundPublicUrl,
  previewPublicUrl,
  probeBackgrounds,
  writeRegistry,
  syncRegistry,
  readRegistry,
  renderedBackgroundPath,
  writeStockPreview,
  ensureOutputDirs,
};
