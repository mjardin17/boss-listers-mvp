// pages/api/channels/ebay/listing-video-upload.js
// Accepts Josh's own video file locally for preview and eBay listing video prep.
// Saves a copy in public/commercials/uploads/ (keeping the user's original file untouched)
// and sends NOTHING to eBay.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const formidable = require("formidable");
const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../../lib/requireSession");
const { DEFAULT_UPLOADS_DIR } = require("../../../../lib/ebayListingVideo");
const { probeVideo, evaluateVideoForEbay, sha256File } = require("../../../../lib/ebayVideoPrep");

export const config = {
  api: {
    bodyParser: false,
  },
  maxDuration: 120,
};

const MAX_UPLOAD_BYTES = 350 * 1024 * 1024; // Accept up to 350 MB locally so ffmpeg can compress >150 MB originals
const ALLOWED_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);

function safeBaseName(originalName) {
  const ext = path.extname(String(originalName || "")).toLowerCase();
  const stem = path
    .basename(String(originalName || "video"), ext)
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 60) || "video";
  return { stem, ext };
}

function parseForm(req, uploadDir) {
  fs.mkdirSync(uploadDir, { recursive: true });
  const form = formidable.formidable
    ? formidable.formidable({
        uploadDir,
        keepExtensions: true,
        maxFileSize: MAX_UPLOAD_BYTES,
        multiples: false,
      })
    : new formidable.IncomingForm({
        uploadDir,
        keepExtensions: true,
        maxFileSize: MAX_UPLOAD_BYTES,
        multiples: false,
      });

  return new Promise((resolve, reject) => {
    form.parse(req, (err, fields, files) => {
      if (err) return reject(err);
      resolve({ fields, files });
    });
  });
}

function unlinkQuiet(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireOwnerSession(req, res);
  if (!session) return;
  loadEnvConfig(process.cwd());

  let tempPath = null;
  try {
    const { fields, files } = await parseForm(req, DEFAULT_UPLOADS_DIR);
    const rawFile = Array.isArray(files?.file) ? files.file[0] : files?.file;
    if (!rawFile || !rawFile.filepath) {
      return res.status(400).json({ ok: false, error: "Choose a video file to upload." });
    }
    tempPath = rawFile.filepath;

    const { stem, ext } = safeBaseName(rawFile.originalFilename || rawFile.newFilename || "video.mp4");
    if (!ALLOWED_EXTS.has(ext)) {
      unlinkQuiet(tempPath);
      return res.status(400).json({
        ok: false,
        error: `Unsupported file type (${ext || "unknown"}). Choose an MP4, MOV, WebM, MKV, or AVI video.`,
      });
    }

    const sha256 = await sha256File(tempPath);
    const skuPrefixRaw = Array.isArray(fields?.sku) ? fields.sku[0] : fields?.sku;
    const skuPrefix = String(skuPrefixRaw || "")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, 32);
    const finalName = `${skuPrefix ? `${skuPrefix}-` : ""}${stem}_${sha256.slice(0, 10)}${ext}`;
    const finalPath = path.join(DEFAULT_UPLOADS_DIR, finalName);

    if (fs.existsSync(finalPath)) {
      unlinkQuiet(tempPath);
    } else {
      fs.renameSync(tempPath, finalPath);
    }
    tempPath = null;

    const stat = fs.statSync(finalPath);
    let probe = null;
    let evaluation = null;
    let probeWarning = null;
    try {
      probe = await probeVideo(finalPath);
      evaluation = evaluateVideoForEbay(probe);
    } catch (err) {
      probeWarning = err.message;
    }

    return res.status(200).json({
      ok: true,
      file: {
        name: finalName,
        source: "upload",
        relativePath: `/commercials/uploads/${finalName}`,
        previewUrl: `/commercials/uploads/${encodeURIComponent(finalName)}`,
        bytes: stat.size,
        sha256,
        probe,
        needsConversion: evaluation ? evaluation.needsConversion : null,
        conversionReasons: evaluation ? evaluation.reasons : [],
        blocker: evaluation ? evaluation.blocker : null,
        probeWarning,
      },
    });
  } catch (err) {
    unlinkQuiet(tempPath);
    console.error("[api/channels/ebay/listing-video-upload]", err.message);
    const tooBig = /maxFileSize|exceeded/i.test(String(err.message || ""));
    return res.status(tooBig ? 413 : 400).json({
      ok: false,
      error: tooBig ? "Video file is larger than the 350 MB local upload limit." : "Could not save the selected video file.",
    });
  }
}
