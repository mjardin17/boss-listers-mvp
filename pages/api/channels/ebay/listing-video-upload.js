// pages/api/channels/ebay/listing-video-upload.js
// Accepts the signed-in owner's own video file locally for preview and eBay listing video prep.
// Saves a validated copy in private per-tenant storage (never public/, keeping the original
// file untouched) and sends NOTHING to eBay.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const formidable = require("formidable");
const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../../lib/requireSession");
const { getTenantUploadsDir } = require("../../../../lib/ebayListingVideo");
const {
  MAX_SOURCE_FILE_SIZE_BYTES,
  validateUploadedVideoFile,
  sha256File,
} = require("../../../../lib/ebayVideoPrep");

export const config = {
  api: {
    bodyParser: false,
  },
  maxDuration: 120,
};

const MAX_UPLOAD_BYTES = MAX_SOURCE_FILE_SIZE_BYTES; // 350 MB max local upload before ffmpeg
const MAX_CONTENT_LENGTH_BYTES = MAX_UPLOAD_BYTES + 2 * 1024 * 1024;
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

function parseForm(req, tempDir) {
  fs.mkdirSync(tempDir, { recursive: true });
  const options = {
    uploadDir: tempDir,
    keepExtensions: true,
    maxFileSize: MAX_UPLOAD_BYTES,
    maxTotalFileSize: MAX_UPLOAD_BYTES,
    maxFiles: 1,
    allowEmptyFiles: false,
    minFileSize: 12,
    multiples: false,
  };
  const form = formidable.formidable
    ? formidable.formidable(options)
    : new formidable.IncomingForm(options);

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

  const contentLength = Number(req.headers["content-length"] || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_CONTENT_LENGTH_BYTES) {
    return res.status(413).json({
      ok: false,
      code: "video_too_large",
      error: "That file is too large. Pick a video under 350 MB.",
    });
  }

  let tempPath = null;
  try {
    const tempDir = path.join(os.tmpdir(), "bosslisters-ebay-video-tmp");
    const { fields, files } = await parseForm(req, tempDir);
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
        code: "unsupported_file_type",
        error: `That file type (${ext || "unknown"}) is not supported. Choose an MP4, MOV, WebM, MKV, or AVI video.`,
      });
    }

    // Validate real video bytes + metadata BEFORE moving into persistent tenant storage.
    const checked = await validateUploadedVideoFile(tempPath, { maxSourceBytes: MAX_UPLOAD_BYTES });
    if (!checked.ok) {
      unlinkQuiet(tempPath);
      return res.status(checked.statusCode || 400).json({
        ok: false,
        code: checked.code || "invalid_video_file",
        error: checked.error || "That file is not a valid video.",
      });
    }

    const sha256 = await sha256File(tempPath);
    const skuPrefixRaw = Array.isArray(fields?.sku) ? fields.sku[0] : fields?.sku;
    const skuPrefix = String(skuPrefixRaw || "")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, 32);
    const finalName = `${skuPrefix ? `${skuPrefix}-` : ""}${stem}_${sha256.slice(0, 10)}${ext}`;
    const tenantDir = getTenantUploadsDir(session.tenantId);
    fs.mkdirSync(tenantDir, { recursive: true });
    const finalPath = path.join(tenantDir, finalName);

    if (fs.existsSync(finalPath)) {
      unlinkQuiet(tempPath);
    } else {
      try {
        fs.renameSync(tempPath, finalPath);
      } catch (err) {
        if (err && err.code === "EXDEV") {
          fs.copyFileSync(tempPath, finalPath);
          unlinkQuiet(tempPath);
        } else {
          throw err;
        }
      }
    }
    tempPath = null;

    const relativePath = `upload:${finalName}`;
    return res.status(200).json({
      ok: true,
      file: {
        name: finalName,
        source: "upload",
        relativePath,
        previewUrl: `/api/channels/ebay/listing-video?action=stream&videoPath=${encodeURIComponent(relativePath)}`,
        requiresAuthStream: true,
        bytes: checked.bytes,
        sha256,
        probe: checked.probe,
        needsConversion: checked.evaluation ? checked.evaluation.needsConversion : null,
        conversionReasons: checked.evaluation ? checked.evaluation.reasons : [],
        blocker: checked.evaluation ? checked.evaluation.blocker : null,
        probeWarning: checked.probeWarning,
      },
    });
  } catch (err) {
    unlinkQuiet(tempPath);
    console.error("[api/channels/ebay/listing-video-upload]", err.message);
    const tooBig = /maxFileSize|maxTotalFileSize|exceeded/i.test(String(err.message || ""));
    const empty = /allowEmptyFiles|minFileSize|empty/i.test(String(err.message || ""));
    return res.status(tooBig ? 413 : 400).json({
      ok: false,
      code: tooBig ? "video_too_large" : empty ? "video_empty" : "upload_failed",
      error: tooBig
        ? "That file is too large. Pick a video under 350 MB."
        : empty
          ? "That file is empty. Pick a real video file."
          : "Could not save that video file.",
    });
  }
}
