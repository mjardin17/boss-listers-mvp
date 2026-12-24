#!/usr/bin/env node
/**
 * render-stock-commercial.mjs — render a finished stock commercial mp4 from a
 * video draft created with { stockCommercial: ... } (JOB-STOCK-COMMERCIALS).
 *
 * Usage:
 *   node scripts/render-stock-commercial.mjs <draft-id>
 *   node scripts/render-stock-commercial.mjs <draft-id> --python
 *   node scripts/render-stock-commercial.mjs <draft-id> --remotion --out out/commercial.mp4
 *
 * Default output is the draft's videoFilePath (data/videoDrafts/<id>.mp4,
 * next to the draft JSON). The already-rendered stock background mp4 is
 * reused underneath when it exists; otherwise the same background theme is
 * drawn inline by the renderer. Nothing is posted or uploaded.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { spawnSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

const draftId = process.argv[2];
if (!draftId || draftId.startsWith("--")) {
  console.error("Usage: node scripts/render-stock-commercial.mjs <draft-id> [--python|--remotion] [--out path]");
  process.exit(1);
}
const outIdx = process.argv.indexOf("--out");
const outOverride = outIdx >= 0 ? process.argv[outIdx + 1] : null;
const forcePython = process.argv.includes("--python");
const forceRemotion = process.argv.includes("--remotion");

const { getDraft } = require("../lib/videoDraft.js");
const { renderedBackgroundPath, backgroundFileName } = require("../lib/stockCommercialRegistry.js");

const draft = await getDraft(draftId);
if (!draft) {
  console.error(`Draft not found: ${draftId}`);
  process.exit(1);
}
const stock = draft.stockCommercial;
if (!stock || draft.kind !== "stock-commercial") {
  console.error(`Draft ${draftId} is not a stock commercial draft.`);
  process.exit(1);
}
if (!stock.propsPath || !fs.existsSync(stock.propsPath)) {
  console.error(`Render props missing for draft ${draftId} (${stock.propsPath}). Recreate the stock draft.`);
  process.exit(1);
}
const propsDoc = JSON.parse(fs.readFileSync(stock.propsPath, "utf8"));
const commercial = propsDoc.commercial || propsDoc;
const outputFile = path.resolve(ROOT, outOverride || draft.videoFilePath);
const backgroundAbs = renderedBackgroundPath(stock.backgroundId);
console.log(
  `Stock commercial: ${draft.title}\n  background: ${stock.backgroundId}${backgroundAbs ? " (reusing rendered loop)" : " (theme drawn inline)"}\n  segments: ${stock.segments.length} · total ${stock.totalSeconds}s`
);

function renderWithPython(propsPath) {
  const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const pyArgs = [
    path.join(ROOT, "scripts", "render_stock_background.py"),
    "--commercial", propsPath,
    "--out", outputFile,
  ];
  if (backgroundAbs) pyArgs.push("--background", backgroundAbs);
  const res = spawnSync(py, pyArgs, { stdio: "inherit", cwd: ROOT });
  if (res.error || res.status !== 0) {
    throw new Error(`Python renderer failed (${res.error ? res.error.message : `exit ${res.status}`})`);
  }
}

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

// Resolve every segment photo to something both renderers can load:
// http(s)/data URLs pass through; Card Brain batch image routes are read
// from the batch store (same tenant) and inlined; local public paths are
// inlined as data URLs as well.
async function resolveSegmentPhoto(photoUrl) {
  const value = String(photoUrl || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value) || /^data:/i.test(value)) return value;
  const cardBrain = value.match(/^\/api\/card-brain\/batches\/([^/]+)\/images\/([^/?]+)/);
  if (cardBrain) {
    const { getBatchImage } = require("../lib/cardBrainBatch.js");
    const image = await getBatchImage(draft.tenantId, decodeURIComponent(cardBrain[1]), decodeURIComponent(cardBrain[2]), "front");
    if (!image || !image.bytes) throw new Error(`Card Brain batch photo not found for segment (${value})`);
    return `data:${image.mime || "image/jpeg"};base64,${image.bytes.toString("base64")}`;
  }
  const rel = value.replace(/^\//, "");
  const candidates = [path.join(ROOT, "public", rel), path.resolve(ROOT, rel)];
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) return value;
  const ext = path.extname(found).toLowerCase();
  const mime = MIME[ext] || "image/png";
  return `data:${mime};base64,${fs.readFileSync(found).toString("base64")}`;
}

const resolvedSegments = [];
for (const seg of commercial.segments) {
  resolvedSegments.push({ ...seg, photoUrl: await resolveSegmentPhoto(seg.photoUrl) });
}
const resolvedCommercial = { ...commercial, segments: resolvedSegments };
let resolvedPropsPath = stock.propsPath;
if (resolvedSegments.some((s, i) => s.photoUrl !== commercial.segments[i].photoUrl)) {
  resolvedPropsPath = path.join(os.tmpdir(), `bl-stock-props-${draftId}.json`);
  fs.writeFileSync(resolvedPropsPath, JSON.stringify({ commercial: resolvedCommercial }, null, 2), "utf8");
}

async function renderWithRemotion() {
  const { bundle } = await import("@remotion/bundler");
  const { getCompositions, renderMedia } = await import("@remotion/renderer");
  const inputProps = {
    commercial: {
      pattern: commercial.pattern,
      palette: commercial.palette,
      seconds: commercial.seconds,
      seedText: commercial.seedText,
      backgroundStaticPath: backgroundAbs ? `stock-commercials/backgrounds/${backgroundFileName(stock.backgroundId)}` : null,
      introText: commercial.introText,
      outroText: commercial.outroText,
      fontScale: commercial.fontScale,
      introSize: commercial.introSize,
      motion: commercial.motion,
      segmentSeconds: commercial.segmentSeconds,
      totalSeconds: commercial.totalSeconds,
      segments: resolvedCommercial.segments,
      banner: commercial.banner || null,
      captions: commercial.captions || null,
    },
  };
  const serveUrl = await bundle({ entryPoint: path.join(ROOT, "video", "index.ts"), webpackOverride: (c) => c });
  const compositions = await getCompositions(serveUrl, { inputProps });
  const composition = compositions.find((c) => c.id === "StockCommercial");
  if (!composition) throw new Error('Composition "StockCommercial" not found in bundle');
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    outputLocation: outputFile,
    inputProps,
    timeoutInMilliseconds: 5 * 60 * 1000,
  });
}

try {
  if (forcePython) {
    renderWithPython(resolvedPropsPath);
  } else if (forceRemotion) {
    await renderWithRemotion();
  } else {
    try {
      await renderWithRemotion();
    } catch (err) {
      console.error(`\nRemotion render unavailable (${err && err.message ? err.message : err}); falling back to the Python renderer.`);
      renderWithPython(resolvedPropsPath);
    }
  }
} catch (err) {
  console.error(`\nRender failed: ${err && err.message ? err.message : err}`);
  process.exit(1);
}

const stat = fs.statSync(outputFile);
console.log(`\nRendered: ${outputFile} (${(stat.size / 1024).toFixed(0)} KB, 1080x1920, ${stock.totalSeconds}s)\nNothing was posted or uploaded — the draft still waits for Approve in /video-drafts.`);
