"use strict";

// Picture Memory bridge (Part 1) + Photo Grade Hint bridge (Part 8).
// Calls scripts/card_brain_pictures.py and scripts/card_brain_setup.py locally on this PC.
// NEVER downloads anything on its own. When picture memory is not set up, returns
// `{ setup: false, message: "picture memory not set up" }` so the existing scanner
// works identically to before.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PICTURES_SCRIPT = path.join(process.cwd(), "scripts", "card_brain_pictures.py");
const SETUP_SCRIPT = path.join(process.cwd(), "scripts", "card_brain_setup.py");
const DEFAULT_MEMORY_DIR = path.join(process.cwd(), "data", "card-brain", "picture-memory");
const TIMEOUT_MS = 90_000;
const SAME_ART_GAP = 0.04;

function runPy(scriptPath, args, { timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PYTHON_BIN || "python", [scriptPath, ...args], { windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Card Brain local check timed out."));
    }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-1000); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (out.trim()) {
        try {
          return resolve({ code, data: JSON.parse(out) });
        } catch { /* fall through */ }
      }
      if (code !== 0) return reject(new Error(`Card Brain python tool stopped (${code}): ${err.slice(0, 200)}`));
      return reject(new Error("Card Brain python tool returned no JSON."));
    });
  });
}

async function withTempImage(bytes, work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-brain-"));
  try {
    const file = path.join(dir, "crop.jpg");
    fs.writeFileSync(file, bytes);
    return await work(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

/** Checks whether local picture memory is set up. Never downloads anything. */
async function getPictureMemoryStatus({ memoryDir = DEFAULT_MEMORY_DIR } = {}) {
  try {
    const { data } = await runPy(PICTURES_SCRIPT, ["status", "--dir", memoryDir], { timeoutMs: 15_000 });
    return data;
  } catch {
    return {
      ok: true,
      setup: false,
      message: "picture memory not set up",
      cardCount: 0,
      vectorDim: 0,
      model: "facebook/dinov2-small",
      sets: [],
      dir: memoryDir,
    };
  }
}

/** Dry-run setup plan showing sources, sizes, and free disk space. Downloads nothing. */
async function getSetupPlan({ memoryDir = DEFAULT_MEMORY_DIR, deleteImages = true, tcgcsvDays = [], onlySets = [] } = {}) {
  const args = ["--plan", "--json", "--dir", memoryDir];
  if (deleteImages) args.push("--delete-images");
  if (Array.isArray(tcgcsvDays) && tcgcsvDays.length) args.push("--tcgcsv-days", tcgcsvDays.join(","));
  if (Array.isArray(onlySets) && onlySets.length) args.push("--sets", onlySets.join(","));
  const { data } = await runPy(SETUP_SCRIPT, args, { timeoutMs: 15_000 });
  return data;
}

/** Builds the exact approve-first CLI command for the owner to run when ready. */
function buildSetupCommand({ deleteImages = true, tcgcsvDays = [], onlySets = [], skipPictures = false } = {}) {
  const parts = ["python", "scripts/card_brain_setup.py", "--approve"];
  if (deleteImages && !skipPictures) parts.push("--delete-images");
  if (skipPictures) parts.push("--skip-pictures");
  if (Array.isArray(onlySets) && onlySets.length) parts.push("--sets", onlySets.join(","));
  if (Array.isArray(tcgcsvDays) && tcgcsvDays.length) parts.push("--tcgcsv-days", tcgcsvDays.join(","));
  return parts.join(" ");
}

/** Returns top-10 closest cards from local picture memory, or setup=false if not set up. */
async function searchPictureMemory(imageBytes, { memoryDir = DEFAULT_MEMORY_DIR, top = 10, backend = "auto" } = {}) {
  return withTempImage(imageBytes, async (file) => {
    const { data } = await runPy(PICTURES_SCRIPT, ["search", file, "--dir", memoryDir, "--top", String(top), "--backend", backend]);
    return data;
  });
}

/** Computes a local fingerprint vector for a card crop (used for correction memory & eval set). */
async function embedCardPhoto(imageBytes, { memoryDir = DEFAULT_MEMORY_DIR, backend = "auto" } = {}) {
  return withTempImage(imageBytes, async (file) => {
    const { data } = await runPy(PICTURES_SCRIPT, ["embed", file, "--dir", memoryDir, "--backend", backend]);
    return data;
  });
}

/** Part 8 photo check ONLY: centering, glare, blur, corner wear ("look here"). Never predicts a grade. */
async function analyzeGradeHint(imageBytes) {
  return withTempImage(imageBytes, async (file) => {
    const { data } = await runPy(PICTURES_SCRIPT, ["grade_hint", file], { timeoutMs: 30_000 });
    return data;
  });
}

/**
 * Pure JS cosine search helper (used both in JS memory matching and unit tests).
 * Enforces the hard rule: picture memory alone can NEVER make a match sure (canConfirmAlone: false).
 */
function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = Number(a[i]) || 0;
    const vb = Number(b[i]) || 0;
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

function rankPictureMatches(queryVector, indexedCards = [], topK = 10) {
  const scored = indexedCards
    .map((card) => ({
      ...card,
      score: Math.round(cosineSimilarity(queryVector, card.vector) * 100000) / 100000,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(10, Math.max(1, topK)));

  const best = scored[0]?.score ?? 0;
  const matches = scored.map(({ vector: _v, ...rest }) => ({
    ...rest,
    closeToTop: best - rest.score <= SAME_ART_GAP,
  }));
  const close = matches.filter((m) => m.closeToTop);
  const sameArtAmbiguous =
    close.length > 1 ||
    close.some((m) => m.artGroup && matches.filter((o) => o.artGroup === m.artGroup).length > 1);

  return {
    setup: true,
    canConfirmAlone: false,
    sameArtAmbiguous,
    matches,
  };
}

module.exports = {
  DEFAULT_MEMORY_DIR,
  getPictureMemoryStatus,
  getSetupPlan,
  buildSetupCommand,
  searchPictureMemory,
  embedCardPhoto,
  analyzeGradeHint,
  cosineSimilarity,
  rankPictureMatches,
};
