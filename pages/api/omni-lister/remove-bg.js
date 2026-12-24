// POST /api/omni-lister/remove-bg
// Photo Studio Step 1: FREE local cutout is the default (rembg +
// isnet-general-use/u2net via scripts/bg_remove_service.py, see
// lib/backgroundRemoval.js). Paid PhotoRoom/Leonardo run only if Joshua set
// his own API key, and only after the local engine fails. The original photo
// is never altered; only its background is removed.

import path from "path";
import fs from "fs";
import { resolveConfined, publicRoots } from "../../../lib/safePaths";

const { requireSession } = require("../../../lib/requireSession");
const { enforceCustomerRateLimit } = require("../../../lib/customerRateLimit");
const {
  removeBackground,
  MAX_INPUT_BYTES,
} = require("../../../lib/backgroundRemoval");
const {
  PHOTO_BACKGROUNDS,
  isPhotoBackgroundId,
  applyPhotoBackground,
} = require("../../../lib/photoBackgrounds");
const sharp = require("sharp");

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const ALLOWED_ROOTS = publicRoots("uploads", "cutouts", "styleframes");
const ALLOWED_FILES = [path.join(process.cwd(), "public", "wc-shorts.jpg")];
const MAX_BASE64_CHARS = Math.ceil((MAX_INPUT_BYTES * 4) / 3) + 16;
const MAX_PIXELS = 40_000_000;

export const config = {
  api: {
    bodyParser: { sizeLimit: "20mb" },
    responseLimit: "12mb",
  },
};

function sendError(res, status, message) {
  return res.status(status).json({ ok: false, error: message });
}

function mediaTypeForExtension(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : extension === ".gif" ? "image/gif" : "image/jpeg";
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;
  if (!await enforceCustomerRateLimit(session, res, "remove-bg", { max: 10, windowSeconds: 3600 })) return;

  const { imagePath, imageBase64, imageMediaType, backgroundId } = req.body || {};
  if (backgroundId != null && !isPhotoBackgroundId(backgroundId)) {
    return sendError(res, 400, `Unknown background "${backgroundId}". Choose one of: ${PHOTO_BACKGROUNDS.map((b) => b.id).join(", ")}.`);
  }
  let input;
  let declaredMediaType = imageMediaType;

  if (typeof imagePath === "string" && imagePath) {
    const resolvedInputPath = resolveConfined(imagePath, ALLOWED_ROOTS, ALLOWED_FILES);
    if (!resolvedInputPath || !IMAGE_EXT.test(resolvedInputPath)) {
      return sendError(res, 400, "imagePath is not an allowed image location");
    }
    if (!fs.existsSync(resolvedInputPath) || !fs.statSync(resolvedInputPath).isFile()) {
      return sendError(res, 404, "Image not found");
    }
    try { input = fs.readFileSync(resolvedInputPath); } catch { return sendError(res, 400, "Image could not be read"); }
    declaredMediaType = declaredMediaType || mediaTypeForExtension(resolvedInputPath);
  } else {
    if (
      typeof imageBase64 !== "string" ||
      imageBase64.length === 0 ||
      imageBase64.length > MAX_BASE64_CHARS ||
      !ALLOWED_TYPES.has(declaredMediaType)
    ) {
      return sendError(res, 400, "Provide a JPEG, PNG, WebP, or GIF photo smaller than 12 MB.");
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(imageBase64)) {
      return sendError(res, 400, "The uploaded photo is not valid base64 data.");
    }
    input = Buffer.from(imageBase64, "base64");
  }

  if (!Buffer.isBuffer(input) || !input.length || input.length > MAX_INPUT_BYTES) {
    return sendError(res, 413, "Photo must be smaller than 12 MB.");
  }

  try {
    const metadata = await sharp(input, { limitInputPixels: MAX_PIXELS }).metadata();
    const actualMediaType = {
      jpeg: "image/jpeg",
      png: "image/png",
      webp: "image/webp",
      gif: "image/gif",
    }[metadata.format];
    if (!actualMediaType || (declaredMediaType && actualMediaType !== declaredMediaType)) {
      return sendError(res, 415, "The photo's file type does not match its contents.");
    }
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_PIXELS) {
      return sendError(res, 413, "Photo dimensions are too large to process.");
    }

    const startedAt = Date.now();
    let output;
    try {
      // Local rembg first (free default); paid providers only if Joshua set a key.
      output = await removeBackground(input);
    } catch (error) {
      const status = Number.isInteger(error?.status) && error.status === 429 ? 429 : 502;
      console.warn("[remove-bg] processing failed", status);
      return sendError(res, status, "Background removal is temporarily unavailable (free local engine: pip install -r scripts/requirements-bg-removal.txt). Your original photo is unchanged.");
    }

    const cutoutDataUrl = `data:image/png;base64,${output.transparent.toString("base64")}`;
    const whiteSquareDataUrl = `data:image/png;base64,${output.whiteSquare.toString("base64")}`;
    // Step 2: optional code-generated background under the untouched cutout,
    // with a soft contact shadow. "original" (or omitted) applies nothing.
    let backgroundDataUrl = null;
    let appliedBackgroundId = backgroundId || "original";
    if (backgroundId && backgroundId !== "original") {
      const applied = await applyPhotoBackground(output.transparent, backgroundId);
      backgroundDataUrl = `data:image/png;base64,${applied.buffer.toString("base64")}`;
      appliedBackgroundId = applied.backgroundId;
    }
    return res.status(200).json({
      ok: true,
      provider: output.provider,
      model: output.model || null,
      backgroundId: appliedBackgroundId,
      backgroundDataUrl,
      backgrounds: PHOTO_BACKGROUNDS,
      elapsed_sec: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
      coverage_pct: output.coveragePct,
      foreground_pixels: output.foregroundPixels,
      total_pixels: output.totalPixels,
      cutoutDataUrl,
      whiteSquareDataUrl,
      // Keep older Omni-Lister and CommercialStudio clients working.
      url: cutoutDataUrl,
      whiteSquareUrl: whiteSquareDataUrl,
    });
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 502;
    if (status >= 500) console.warn("[remove-bg] request failed", status);
    return sendError(res, status >= 500 ? 502 : status, "Background removal is temporarily unavailable. Your original photo is unchanged.");
  }
}
