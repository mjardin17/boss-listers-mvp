// Runs scripts/crop_cards.py: finds the cards in a photo, and compares a crop with official pictures.
// Everything happens on this computer; no photo leaves it here.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SCRIPT = path.join(process.cwd(), "scripts", "crop_cards.py");
const TIMEOUT_MS = 90_000;

function runPython(args, { timeoutMs = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PYTHON_BIN || "python", [SCRIPT, ...args], { windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Finding the cards took too long. Try a smaller photo."));
    }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-1000); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 3) return reject(new Error("The card cropper needs opencv-python-headless, numpy and pillow on this computer."));
      if (code === 4) return reject(Object.assign(new Error("That photo could not be opened."), { status: 415 }));
      if (code !== 0) return reject(new Error(`The card cropper stopped (${code}): ${err.slice(0, 200)}`));
      try { return resolve(JSON.parse(out)); } catch { return reject(new Error("The card cropper gave no answer.")); }
    });
  });
}

async function inTempFolder(work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-cards-"));
  try { return await work(dir); } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}

/**
 * @param {{ photo: Buffer, extension: string, single?: boolean, boxes?: number[][] }} input
 * @returns {Promise<{ cards: object[], overlay: Buffer }>} each card carries its own `bytes`
 */
function detectCards({ photo, extension, single = false, boxes = [] }) {
  return inTempFolder(async (dir) => {
    const file = path.join(dir, `photo.${extension}`);
    fs.writeFileSync(file, photo);
    const args = ["detect", file, path.join(dir, "out"), ...(single ? ["--single"] : []), ...(boxes.length ? ["--boxes", JSON.stringify(boxes)] : [])];
    const found = await runPython(args);
    return {
      overlay: fs.readFileSync(found.overlay),
      cards: found.cards.map(({ file: cropFile, ...card }) => ({ ...card, bytes: fs.readFileSync(cropFile) })),
    };
  });
}

function withPictures(command, crop, references) {
  return inTempFolder(async (dir) => {
    const cropFile = path.join(dir, "crop.jpg");
    fs.writeFileSync(cropFile, crop);
    const files = references.map((bytes, i) => {
      const file = path.join(dir, `ref-${i}.img`);
      fs.writeFileSync(file, bytes);
      return file;
    });
    return runPython([command, cropFile, ...files]);
  });
}

/** @returns {Promise<{ inliers: number, upside_down: boolean|null }[]>} one answer per reference picture */
async function comparePictures(crop, references) {
  return references.length ? (await withPictures("compare", crop, references)).results : [];
}

/** Artwork only, for a card whose number cannot be read. @returns {Promise<{ score: number, listed: boolean }[]>} */
async function closestPictures(crop, references) {
  return references.length ? (await withPictures("closest", crop, references)).results : [];
}

module.exports = { detectCards, comparePictures, closestPictures };
