"use strict";
// lib/styleframeRender.js
// StyleFrame Studio renderer (Photo Studio). Shared by:
//   - the page route  pages/api/omni-lister/styleframe.js  (the app uses it), and
//   - the Buddy tool   propose_styleframe_render        (lib/buddy/tools.ts) +
//     its Confirm card execution in pages/api/buddy/confirm.ts
// so the Buddy and the page run the SAME server code under the same rules:
// cutout confined to public/cutouts|uploads|styleframes, preset/action
// whitelist, sanitized sku folder, python engine writes brand-new keyframe
// images (never alters the original product photo). Re-rendering a preset
// replaces that preset's previous keyframe files in public/styleframes/<sku>/,
// which is why Buddy renders wait for Josh's Confirm card.

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { resolveConfined, publicRoots } = require("./safePaths");

// Must match PRESETS in scripts/styleframe_engine.py
const VALID_PRESETS = [
  "amazon_white",
  "minimalist_dark",
  "cyber_neon",
  "luxury_warm",
  "commercial_showcase",
  "commercial_features",
];
const VALID_ACTIONS = ["render_keyframes", "render_gif"];
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;

const STYLEFRAME_PRESETS = [
  { id: "amazon_white", name: "Amazon Pure White", description: "100% #FFFFFF background, compliant contact shadow, high-key studio light.", badge: "Amazon Main Image Compliant", type: "solid" },
  { id: "minimalist_dark", name: "Minimalist Charcoal Studio", description: "Radial dark slate vignette with soft spotlight and matte pedestal.", badge: "Luxury & Electronics", type: "gradient" },
  { id: "cyber_neon", name: "TikTok Cyber Neon", description: "Electric cyan (#00f2fe) and orange (#ff9900) rim glows with glowing ring pedestal.", badge: "TikTok Shop / Viral Video", type: "neon" },
  { id: "luxury_warm", name: "Warm Luxury Editorial", description: "Terracotta and bronze studio tones for fashion, jewelry, and lifestyle items.", badge: "Editorial & Apparel", type: "warm" },
  { id: "commercial_showcase", name: "Commercial Maker Showcase", description: "Commercial Maker v6 cinematic studio backdrop dynamically graded to product palette.", badge: "Commercial Maker v6", type: "image", bg_url: "/backgrounds/bg-showcase.jpg" },
  { id: "commercial_features", name: "Commercial Maker Features", description: "Dynamic feature highlight backdrop with floor platform and depth lighting.", badge: "Commercial Maker v6", type: "image", bg_url: "/backgrounds/bg-features.jpg" },
];

function listPresets() {
  return STYLEFRAME_PRESETS.map((p) => ({ ...p }));
}

function safeSku(sku) {
  return String(sku || "item").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "item";
}

function normalizeStyleframeRequest(input = {}) {
  const preset = typeof input.preset === "string" && input.preset ? input.preset : "amazon_white";
  const action = typeof input.renderAction === "string" && input.renderAction ? input.renderAction
    : typeof input.action === "string" && input.action ? input.action
    : "render_keyframes";
  if (!VALID_PRESETS.includes(preset)) {
    const err = new Error("Unknown preset");
    err.statusCode = 400;
    throw err;
  }
  if (!VALID_ACTIONS.includes(action)) {
    const err = new Error("Unknown action");
    err.statusCode = 400;
    throw err;
  }
  return { preset, action, sku: safeSku(input.sku), cutoutUrl: String(input.cutoutUrl || "/cutouts/wc-shorts-cutout.png") };
}

function execFilep(cmd, args, options) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, options, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        err.stdout = stdout;
        return reject(err);
      }
      resolve(stdout);
    });
  });
}

/** Run the python engine. Falls back to python3 when plain `python` is absent (ENOEXEC/ENOENT). */
async function runEngine(scriptPath, args, { cwd, execFileImpl } = {}) {
  const execImpl = execFileImpl || execFilep;
  const envBin = process.env.PYTHON_BIN && process.env.PYTHON_BIN.trim() ? process.env.PYTHON_BIN.trim() : null;
  const candidates = [envBin, "python", "python3"].filter(Boolean);
  let lastErr = null;
  for (const bin of candidates) {
    try {
      return await execImpl(bin, [scriptPath, ...args], { cwd });
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOEXEC") && bin !== candidates[candidates.length - 1]) {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Render Styleframe keyframes (or a 360 turntable gif) for a cutout image.
 * Never alters the input cutout. Returns brand-new file URLs under
 * /styleframes/<sku>/. Overwrites a previous render of the SAME sku+preset,
 * so Buddy calls wait for the Confirm card; the page already asked the user.
 */
async function renderStyleframe(input = {}) {
  const { preset, action, sku, cutoutUrl } = normalizeStyleframeRequest(input);
  const rootDir = input.rootDir || process.cwd();
  const roots = publicRoots("cutouts", "uploads", "styleframes");
  const inputDiskPath = resolveConfined(cutoutUrl, roots);
  if (!inputDiskPath || !IMAGE_EXT.test(inputDiskPath)) {
    const err = new Error("cutout_url is not an allowed image location");
    err.statusCode = 400;
    throw err;
  }
  if (!fs.existsSync(inputDiskPath)) {
    const err = new Error("Cutout file not found");
    err.statusCode = 404;
    throw err;
  }

  const outRelDir = path.join("public", "styleframes", sku);
  const outDiskDir = path.join(rootDir, outRelDir);
  fs.mkdirSync(outDiskDir, { recursive: true });

  const scriptPath = path.join(rootDir, "scripts", "styleframe_engine.py");
  const engineArgs = ["--input", inputDiskPath, "--preset", preset, "--out-dir", outDiskDir];
  if (action === "render_gif") engineArgs.push("--gif");

  try {
    await runEngine(scriptPath, engineArgs, { cwd: rootDir, execFileImpl: input.execFileImpl });
  } catch (engineErr) {
    console.error("StyleFrame engine error:", engineErr?.stderr || engineErr?.message || engineErr);
    const err = new Error("Failed to render styleframes");
    err.statusCode = 500;
    err.cause = engineErr;
    throw err;
  }

  const prefixUrl = `/styleframes/${sku}`;
  const keyframes = [
    { angle: 0, label: "Front 0°", url: `${prefixUrl}/styleframe_${preset}_front_0deg.png` },
    { angle: 45, label: "3/4 Hero 45°", url: `${prefixUrl}/styleframe_${preset}_angle_45deg.png` },
    { angle: 90, label: "Profile 90°", url: `${prefixUrl}/styleframe_${preset}_profile_90deg.png` },
    { angle: 315, label: "Reverse Dynamic 315°", url: `${prefixUrl}/styleframe_${preset}_dynamic_315deg.png` },
  ];
  const gifUrl = action === "render_gif" ? `${prefixUrl}/turntable_${preset}_360.gif` : null;

  return {
    ok: true,
    preset,
    action,
    sku,
    keyframes,
    gif_url: gifUrl,
    output_dir: prefixUrl,
  };
}

module.exports = {
  VALID_PRESETS,
  VALID_ACTIONS,
  IMAGE_EXT,
  safeSku,
  listPresets,
  normalizeStyleframeRequest,
  renderStyleframe,
};
