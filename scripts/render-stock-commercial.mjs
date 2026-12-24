#!/usr/bin/env node
/**
 * render-stock-commercial.mjs — render a finished MP4 from a video draft
 * (both stock commercial drafts and channel video drafts), automatically
 * adding the free local voiceover track and burned-in timed captions when
 * enabled on the draft (JOB-VOICE-CAPTIONS Step 4).
 *
 * Usage:
 *   node scripts/render-stock-commercial.mjs <draft-id>
 *   node scripts/render-stock-commercial.mjs <draft-id> --python
 *   node scripts/render-stock-commercial.mjs <draft-id> --remotion --out out/commercial.mp4
 *   node scripts/render-stock-commercial.mjs <draft-id> --no-voiceover --no-captions
 *
 * Default output is the draft's videoFilePath (data/videoDrafts/<id>.mp4,
 * next to the draft JSON). Nothing is posted or uploaded — the draft still
 * waits for Approve in /video-drafts.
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
  console.error("Usage: node scripts/render-stock-commercial.mjs <draft-id> [--python|--remotion] [--out path] [--no-voiceover] [--no-captions]");
  process.exit(1);
}
const outIdx = process.argv.indexOf("--out");
const outOverride = outIdx >= 0 ? process.argv[outIdx + 1] : null;
const voiceIdx = process.argv.indexOf("--voice");
const voiceOverride = voiceIdx >= 0 ? process.argv[voiceIdx + 1] : null;
const forcePython = process.argv.includes("--python");
const forceRemotion = process.argv.includes("--remotion");
const noVoiceover = process.argv.includes("--no-voiceover");
const noCaptions = process.argv.includes("--no-captions");

const { getDraft, updateDraftStatus } = require("../lib/videoDraft.js");
const { buildStockCommercialProps } = require("../lib/stockCommercialPlacement.js");
const { renderedBackgroundPath, backgroundFileName } = require("../lib/stockCommercialRegistry.js");
const { prepareDraftVoiceAndCaptions, muxAudioIntoMp4 } = require("../lib/videoMux.js");

const draft = await getDraft(draftId);
if (!draft) {
  console.error(`Draft not found: ${draftId}`);
  process.exit(1);
}

let commercial = null;
let backgroundId = null;

if (draft.kind === "stock-commercial" && draft.stockCommercial) {
  const stock = draft.stockCommercial;
  if (!stock.propsPath || !fs.existsSync(stock.propsPath)) {
    console.error(`Render props missing for draft ${draftId} (${stock.propsPath}). Recreate the stock draft.`);
    process.exit(1);
  }
  const propsDoc = JSON.parse(fs.readFileSync(stock.propsPath, "utf8"));
  commercial = propsDoc.commercial || propsDoc;
  backgroundId = stock.backgroundId;
} else {
  // Channel video draft ("Just this item" / multi-item): build clean visual
  // placement props from the draft's real items so channel videos also render
  // with voiceover and burned-in captions.
  const draftItems = Array.isArray(draft.items) ? draft.items : [];
  const itemsWithPhotos = draftItems.map((it) => ({
    ...it,
    imageUrl: it.imageUrl || it.photoUrl || draft.thumbnailFrame || "",
  }));
  const usable = itemsWithPhotos.length > 6 ? itemsWithPhotos.slice(0, 6) : itemsWithPhotos;
  const mode = usable.length >= 3 ? "roundup" : "single";
  const picked = mode === "single" ? [usable[0]] : usable;
  const built = buildStockCommercialProps({ items: picked, mode });
  commercial = { ...built, background: built.backgroundSpec };
  backgroundId = built.backgroundId;
}

const outputFile = path.resolve(ROOT, outOverride || draft.videoFilePath);
const backgroundAbs = backgroundId ? renderedBackgroundPath(backgroundId) : null;

// Step 4: generate free local voiceover (when enabled) + timed captions aligned
// to the real audio length (when enabled).
const voiceoverEnabled = noVoiceover ? false : draft.voiceoverEnabled !== false;
const captionsEnabled = noCaptions ? false : draft.captionsEnabled !== false;
const prepared = await prepareDraftVoiceAndCaptions(draft, {
  voiceoverEnabled,
  captionsEnabled,
  voice: voiceOverride || draft.voice || null,
  outDir: path.dirname(outputFile),
});

const audioPath = prepared.voiceover?.wavPath || prepared.voiceover?.outPath || null;

// Stretch visual duration to cover the full spoken voiceover cleanly so speech
// is never cut off mid-sentence.
let totalSeconds = Number(commercial.totalSeconds) || 9;
let segmentSeconds = Number(commercial.segmentSeconds) || 6;
if (prepared.voiceover && Number(prepared.voiceover.durationSeconds) > 0) {
  const needed = Math.ceil(prepared.voiceover.durationSeconds + 0.8);
  if (needed > totalSeconds) {
    totalSeconds = needed;
    const segCount = Math.max(1, (commercial.segments || []).length);
    segmentSeconds = Math.max(segmentSeconds, Number(((totalSeconds - 3.0) / segCount).toFixed(2)));
  }
}

console.log(
  `Video draft render: ${draft.title}\n` +
  `  background: ${backgroundId}${backgroundAbs ? " (reusing rendered loop)" : " (theme drawn inline)"}\n` +
  `  segments: ${(commercial.segments || []).length} · total ${totalSeconds}s\n` +
  `  voiceover: ${prepared.voiceover ? `ON (${prepared.voiceover.voiceLabel}, ${prepared.voiceover.durationSeconds}s, ${prepared.voiceover.engine})` : "OFF"}\n` +
  `  captions: ${prepared.captions ? `ON (${prepared.captions.cueCount} cues, ${prepared.captions.style.size}/${prepared.captions.style.color})` : "OFF"}`
);

function renderWithPython(propsPath) {
  const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const pyArgs = [
    path.join(ROOT, "scripts", "render_stock_background.py"),
    "--commercial", propsPath,
    "--out", outputFile,
  ];
  if (backgroundAbs) pyArgs.push("--background", backgroundAbs);
  if (audioPath && fs.existsSync(audioPath)) pyArgs.push("--audio", audioPath);
  const res = spawnSync(py, pyArgs, { stdio: "inherit", cwd: ROOT });
  if (res.error || res.status !== 0) {
    throw new Error(`Python renderer failed (${res.error ? res.error.message : `exit ${res.status}`})`);
  }
}

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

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
const resolvedCommercial = {
  ...commercial,
  totalSeconds,
  segmentSeconds,
  segments: resolvedSegments,
  ...(prepared.captions ? { captions: prepared.captions } : { captions: null }),
};
const resolvedPropsPath = path.join(os.tmpdir(), `bl-stock-props-${draftId}.json`);
fs.writeFileSync(resolvedPropsPath, JSON.stringify({ commercial: resolvedCommercial }, null, 2), "utf8");

async function renderWithRemotion() {
  const { bundle } = await import("@remotion/bundler");
  const { getCompositions, renderMedia } = await import("@remotion/renderer");
  const inputProps = {
    commercial: {
      pattern: resolvedCommercial.pattern,
      palette: resolvedCommercial.palette,
      seconds: resolvedCommercial.seconds,
      seedText: resolvedCommercial.seedText,
      backgroundStaticPath: backgroundAbs ? `stock-commercials/backgrounds/${backgroundFileName(backgroundId)}` : null,
      introText: resolvedCommercial.introText,
      outroText: resolvedCommercial.outroText,
      fontScale: resolvedCommercial.fontScale,
      introSize: resolvedCommercial.introSize,
      motion: resolvedCommercial.motion,
      segmentSeconds: resolvedCommercial.segmentSeconds,
      totalSeconds: resolvedCommercial.totalSeconds,
      segments: resolvedCommercial.segments,
      banner: resolvedCommercial.banner || null,
      captions: resolvedCommercial.captions || null,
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
  if (audioPath && fs.existsSync(audioPath)) {
    await muxAudioIntoMp4({ videoPath: outputFile, audioPath, outPath: outputFile });
  }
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
} finally {
  try { fs.rmSync(resolvedPropsPath, { force: true }); } catch { /* ignore */ }
}

// Save voiceover/captions render metadata onto the draft without touching its
// approval status (still waits for Approve in /video-drafts).
await updateDraftStatus(draftId, {
  videoFilePath: outputFile,
  voiceoverEnabled,
  captionsEnabled,
  ...(prepared.voiceover ? { voiceover: prepared.voiceover } : {}),
  ...(prepared.captions
    ? {
        captions: {
          cueCount: prepared.captions.cueCount,
          durationSeconds: prepared.captions.durationSeconds,
          style: prepared.captions.style,
          timingSource: prepared.captions.timingSource,
          srtPath: prepared.srtFile?.outPath || null,
          cues: prepared.captions.cues,
        },
      }
    : {}),
}).catch(() => {});

const stat = fs.statSync(outputFile);
console.log(`\nRendered: ${outputFile} (${(stat.size / 1024).toFixed(0)} KB, 1080x1920, ${totalSeconds}s)\nNothing was posted or uploaded — the draft still waits for Approve in /video-drafts.`);
