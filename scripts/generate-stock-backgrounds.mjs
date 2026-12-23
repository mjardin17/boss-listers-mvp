#!/usr/bin/env node
/**
 * generate-stock-backgrounds.mjs — render the stock commercial backgrounds ONCE.
 *
 * Usage (from the repository root):
 *   node scripts/generate-stock-backgrounds.mjs --list        # catalogue + what is rendered
 *   node scripts/generate-stock-backgrounds.mjs               # Remotion: every background mp4
 *   node scripts/generate-stock-backgrounds.mjs --still       # Remotion: one preview still each
 *   node scripts/generate-stock-backgrounds.mjs --python      # PIL/ffmpeg renderer (same specs)
 *   node scripts/generate-stock-backgrounds.mjs --python --only cards-holo-sweep-1
 *
 * Output (gitignored): public/stock-commercials/
 *   backgrounds/<id>.mp4  previews/<id>.png  registry.json  spec.json
 *
 * The Remotion path mirrors scripts/render-card-showcase.mjs and is the
 * primary renderer; the --python path uses scripts/render_stock_background.py
 * (same house style as scripts/quick_commercial.py) for machines where the
 * Remotion browser download is unavailable.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { spawnSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

const {
  BACKGROUNDS,
  CATEGORIES,
  backgroundThemeSpec,
} = require("../lib/stockCommercials.js");
const {
  getOutputDir,
  backgroundsDir,
  previewsDir,
  registryPath,
  specPath,
  syncRegistry,
  ensureOutputDirs,
} = require("../lib/stockCommercialRegistry.js");

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
};
const onlyId = valueOf("--only");
const fpsArg = valueOf("--fps");
const maxFramesArg = valueOf("--max-frames");

const outputDir = ensureOutputDirs(getOutputDir());
const selected = onlyId ? BACKGROUNDS.filter((b) => b.id === onlyId) : BACKGROUNDS;
if (onlyId && selected.length === 0) {
  console.error(`Unknown background id: ${onlyId}`);
  process.exit(1);
}

// The declarative spec every renderer consumes (also kept in the output folder).
const spec = {
  version: 1,
  width: 1080,
  height: 1920,
  generatedFrom: "lib/stockCommercials.js",
  backgrounds: BACKGROUNDS.map((b) => backgroundThemeSpec(b)),
};
fs.writeFileSync(specPath(outputDir), JSON.stringify(spec, null, 2) + "\n", "utf8");

function printStatus(registry) {
  console.log(`\nStock backgrounds -> ${path.relative(ROOT, outputDir) || outputDir}`);
  for (const category of Object.values(CATEGORIES)) {
    const rows = registry.backgrounds.filter((b) => b.category === category.id);
    console.log(`\n${category.label} (${category.introText})`);
    for (const bg of rows) {
      console.log(
        `  ${bg.rendered ? "rendered" : "pending "}  ${bg.id}  ${bg.seconds}s  ${bg.pattern}` +
          `${bg.bytes ? `  ${(bg.bytes / 1024).toFixed(0)} KB` : ""}` +
          `${bg.preview ? `  preview: ${bg.preview}` : ""}`
      );
    }
  }
  const done = registry.backgrounds.filter((b) => b.rendered).length;
  console.log(`\n${done}/${registry.backgrounds.length} backgrounds rendered. Registry: ${path.relative(ROOT, registryPath(outputDir))}`);
}

if (has("--list")) {
  printStatus(syncRegistry(outputDir));
  process.exit(0);
}

if (has("--python")) {
  const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const pyArgs = [
    path.join(ROOT, "scripts", "render_stock_background.py"),
    "--spec", specPath(outputDir),
    "--out-dir", backgroundsDir(outputDir),
    "--preview-dir", previewsDir(outputDir),
  ];
  if (onlyId) pyArgs.push("--only", onlyId);
  if (fpsArg) pyArgs.push("--fps", fpsArg);
  if (maxFramesArg) pyArgs.push("--max-frames", maxFramesArg);
  console.log(`Rendering with ${py} (scripts/render_stock_background.py) ...`);
  const res = spawnSync(py, pyArgs, { stdio: "inherit", cwd: ROOT });
  if (res.error || res.status !== 0) {
    console.error(`\nPython renderer failed (${res.error ? res.error.message : `exit ${res.status}`}).`);
    console.error("Needs: pillow, numpy and an ffmpeg binary (FFMPEG_PATH, PATH, or imageio-ffmpeg).");
    process.exit(1);
  }
  printStatus(syncRegistry(outputDir));
  process.exit(0);
}

// Default: Remotion (the existing in-repo renderer, like render-card-showcase.mjs).
try {
  const { bundle } = await import("@remotion/bundler");
  const { getCompositions, renderMedia, renderStill } = await import("@remotion/renderer");

  const entryPoint = path.join(ROOT, "video", "index.ts");
  console.log(`Bundling ${path.relative(ROOT, entryPoint)} ...`);
  const serveUrl = await bundle({ entryPoint, webpackOverride: (config) => config });

  for (const bg of selected) {
    const inputProps = {
      background: {
        pattern: bg.pattern,
        palette: bg.palette,
        seconds: bg.seconds,
        seedText: bg.id,
      },
    };
    const compositions = await getCompositions(serveUrl, { inputProps });
    const composition = compositions.find((c) => c.id === "StockBackground");
    if (!composition) throw new Error('Composition "StockBackground" not found in bundle');

    if (has("--still")) {
      const out = path.join(previewsDir(outputDir), `${bg.id}.png`);
      await renderStill({
        composition,
        serveUrl,
        output: out,
        inputProps,
        frame: Math.floor((bg.durationInFrames || bg.seconds * bg.fps) * 0.45),
      });
      console.log(`still: ${bg.id} -> ${path.relative(ROOT, out)}`);
    } else {
      const out = path.join(backgroundsDir(outputDir), `${bg.id}.mp4`);
      console.log(`rendering ${bg.id} (${bg.seconds}s) ...`);
      await renderMedia({
        composition,
        serveUrl,
        codec: "h264",
        outputLocation: out,
        inputProps,
        timeoutInMilliseconds: 5 * 60 * 1000,
      });
      console.log(`  -> ${path.relative(ROOT, out)}`);
    }
  }
  printStatus(syncRegistry(outputDir));
} catch (err) {
  console.error(`\nRemotion render failed: ${err && err.message ? err.message : err}`);
  console.error("The catalogue and spec.json were still written. Try the Python renderer instead:");
  console.error("  node scripts/generate-stock-backgrounds.mjs --python");
  printStatus(syncRegistry(outputDir));
  process.exit(1);
}
