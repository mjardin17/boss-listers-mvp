// POST /api/omni-lister/remove-bg
// Prefer the configured hosted PhotoRoom/Leonardo pipeline; preserve the
// existing customer-scoped local sidecar / Pinokio / CLI fallback.

import path from "path";
import fs from "fs";
import crypto from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import { resolveConfined, publicRoots } from "../../../lib/safePaths";

const { requireSession } = require("../../../lib/requireSession");
const { enforceCustomerRateLimit } = require("../../../lib/customerRateLimit");
const {
  removeBackground,
  normalizeCutout,
  MAX_INPUT_BYTES,
  getProviderAvailability,
} = require("../../../lib/backgroundRemoval");
const sharp = require("sharp");

const execFileAsync = promisify(execFile);
const SIDECAR_URL = "http://127.0.0.1:8765/remove-bg";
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

async function tryLegacyLocalRemoval({ input, inputBase64, inputPath, inputMediaType }) {
  const cutoutsDir = path.join(process.cwd(), "public", "cutouts");
  fs.mkdirSync(cutoutsDir, { recursive: true });
  const suffix = crypto.randomBytes(5).toString("hex");
  const outputPath = path.join(cutoutsDir, `cutout-${Date.now()}-${suffix}.png`);
  let tempInput = null;

  try {
    const safeInputPath = inputPath || (() => {
      const extension = inputMediaType === "image/png" ? ".png" : inputMediaType === "image/webp" ? ".webp" : inputMediaType === "image/gif" ? ".gif" : ".jpg";
      tempInput = path.join(cutoutsDir, `input-${Date.now()}-${suffix}${extension}`);
      fs.writeFileSync(tempInput, input);
      return tempInput;
    })();
    const base64 = inputBase64 || input.toString("base64");

    // Existing customer-local Python sidecar (if running).
    try {
      const sidecarRes = await fetch(SIDECAR_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input_path: safeInputPath, image_base64: base64, output_path: outputPath }),
        signal: AbortSignal.timeout(60_000),
      });
      if (sidecarRes.ok) await sidecarRes.json().catch(() => ({}));
    } catch {
      // No sidecar; continue to the existing Pinokio and local CLI adapters.
    }

    if (!fs.existsSync(outputPath)) {
      try {
        const { tryPinokioRemoveBg } = require("../../../lib/localAi");
        await tryPinokioRemoveBg({ imageBase64: base64, inputPath: safeInputPath, outputPath });
      } catch {
        // Pinokio is optional; continue to the local CLI.
      }
    }

    if (!fs.existsSync(outputPath)) {
      const scriptPath = path.join(process.cwd(), "scripts", "bg_remove_service.py");
      if (fs.existsSync(scriptPath)) {
        const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
        await execFileAsync(python, [scriptPath, "--input", safeInputPath, "--output", outputPath], {
          timeout: 120_000,
          maxBuffer: 1024 * 1024,
        });
      }
    }

    if (!fs.existsSync(outputPath)) return null;
    const normalized = await normalizeCutout(fs.readFileSync(outputPath));
    return { ...normalized, provider: "Local background remover" };
  } finally {
    for (const temporaryPath of [tempInput, outputPath]) {
      if (!temporaryPath) continue;
      try { fs.unlinkSync(temporaryPath); } catch { /* already removed */ }
    }
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;
  if (!await enforceCustomerRateLimit(session, res, "remove-bg", { max: 10, windowSeconds: 3600 })) return;

  const { imagePath, imageBase64, imageMediaType } = req.body || {};
  let input;
  let resolvedInputPath = null;
  let declaredMediaType = imageMediaType;

  if (typeof imagePath === "string" && imagePath) {
    resolvedInputPath = resolveConfined(imagePath, ALLOWED_ROOTS, ALLOWED_FILES);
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
    const availability = getProviderAvailability();
    let output = null;
    let hostedFailure = null;

    if (availability.photoroom || availability.leonardo) {
      try {
        output = await removeBackground(input);
      } catch (error) {
        hostedFailure = error;
      }
    }

    // Keep the prior local providers as a fallback, including when no paid
    // provider key is configured on this server.
    if (!output) {
      try {
        output = await tryLegacyLocalRemoval({ input, inputBase64: imageBase64, inputPath: resolvedInputPath, inputMediaType: actualMediaType });
      } catch (error) {
        if (!hostedFailure) hostedFailure = error;
      }
    }

    if (!output) {
      if (!availability.photoroom && !availability.leonardo) {
        return sendError(res, 503, "Background removal is not connected. Configure a hosted provider or start a supported local remover.");
      }
      const status = Number.isInteger(hostedFailure?.status) && hostedFailure.status === 429 ? 429 : 502;
      if (hostedFailure?.providerFailures) console.warn("[remove-bg] configured providers and local fallback failed");
      else console.warn("[remove-bg] processing failed", status);
      return sendError(res, status, "Background removal is temporarily unavailable. Your original photo is unchanged.");
    }

    const cutoutDataUrl = `data:image/png;base64,${output.transparent.toString("base64")}`;
    const whiteSquareDataUrl = `data:image/png;base64,${output.whiteSquare.toString("base64")}`;
    return res.status(200).json({
      ok: true,
      provider: output.provider,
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
