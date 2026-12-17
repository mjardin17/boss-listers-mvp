"use strict";

// lib/ebayVideoPrep.js
// Probes and (when needed) converts a video with the ffmpeg/ffprobe already used
// in BossListers so it meets eBay Media API requirements (MP4 H.264/AVC + AAC,
// <= 1080p, <= 150 MB). The original file is NEVER modified or overwritten.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const statusConfig = require("../config/ebay-video-status.json");

const MAX_FILE_SIZE_BYTES = statusConfig.rules.maxFileSizeBytes.value; // 157,286,400 (150 MB)
const MAX_DURATION_SECONDS = statusConfig.rules.maxDurationSeconds.value; // 60s conservative guard
const MAX_SHORT_EDGE = statusConfig.rules.fileTypeAndCodec.value.maxUploadResolutionShortEdge; // 1080
const MAX_LONG_EDGE = statusConfig.rules.fileTypeAndCodec.value.maxUploadResolutionLongEdge; // 1920
const DEFAULT_OUTPUT_DIR = path.join(process.cwd(), "public", "commercials", "ebay-ready");
const FFMPEG_TIMEOUT_MS = 5 * 60 * 1000;
const FFPROBE_TIMEOUT_MS = 30 * 1000;

function resolveFfmpegBinaries(env = process.env) {
  const ffmpeg = env.FFMPEG_PATH || "ffmpeg";
  let ffprobe = env.FFPROBE_PATH || "";
  if (!ffprobe && env.FFMPEG_PATH) {
    const ext = path.extname(env.FFMPEG_PATH);
    ffprobe = path.join(path.dirname(env.FFMPEG_PATH), `ffprobe${ext}`);
  }
  if (!ffprobe) ffprobe = "ffprobe";
  return { ffmpeg, ffprobe };
}

function defaultExecFile(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: opts.timeoutMs || FFPROBE_TIMEOUT_MS },
      (err, stdout, stderr) => {
        if (err) {
          err.stderr = stderr;
          err.stdout = stdout;
          return reject(err);
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function probeVideo(filePath, { execFileImpl = defaultExecFile, env = process.env } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw Object.assign(new Error("Video file was not found."), { code: "video_not_found", statusCode: 404 });
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size <= 0) {
    throw Object.assign(new Error("Video file is empty."), { code: "video_empty", statusCode: 400 });
  }
  const { ffprobe } = resolveFfmpegBinaries(env);
  let stdout;
  try {
    const res = await execFileImpl(
      ffprobe,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
      { timeoutMs: FFPROBE_TIMEOUT_MS }
    );
    stdout = res.stdout;
  } catch (err) {
    const detail = err.code === "ENOENT"
      ? "ffprobe was not found on this computer (set FFMPEG_PATH / FFPROBE_PATH or add ffmpeg to PATH)."
      : `Could not read video metadata: ${String(err.stderr || err.message || "").trim().slice(0, 200)}`;
    throw Object.assign(new Error(detail), { code: "ffprobe_failed", statusCode: 500 });
  }

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw Object.assign(new Error("ffprobe returned unreadable metadata."), { code: "ffprobe_failed", statusCode: 500 });
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === "video") || null;
  const audioStream = streams.find((s) => s.codec_type === "audio") || null;
  const format = parsed.format || {};

  const width = Number(videoStream?.width || 0);
  const height = Number(videoStream?.height || 0);
  const rawDuration = Number(format.duration ?? videoStream?.duration ?? 0);
  const durationSeconds = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration * 100) / 100 : null;

  return {
    filePath,
    bytes: stat.size,
    ext: path.extname(filePath).toLowerCase(),
    container: String(format.format_name || "").toLowerCase(),
    videoCodec: videoStream?.codec_name ? String(videoStream.codec_name).toLowerCase() : null,
    pixFmt: videoStream?.pix_fmt ? String(videoStream.pix_fmt).toLowerCase() : null,
    audioCodec: audioStream?.codec_name ? String(audioStream.codec_name).toLowerCase() : null,
    hasAudio: Boolean(audioStream),
    width,
    height,
    durationSeconds,
  };
}

/**
 * Checks whether a probed video already meets eBay's Media API requirements or
 * needs ffmpeg conversion. Never alters any file.
 */
function evaluateVideoForEbay(probe) {
  if (!probe || !probe.videoCodec || !probe.width || !probe.height) {
    return {
      eligible: false,
      needsConversion: false,
      reasons: [],
      blocker: "This file does not contain a readable video track.",
    };
  }
  if (probe.durationSeconds != null && probe.durationSeconds > MAX_DURATION_SECONDS) {
    return {
      eligible: false,
      needsConversion: false,
      reasons: [],
      blocker: `This video is ${Math.ceil(probe.durationSeconds)} seconds long. eBay recommends 60 seconds or less — trim the video first (BossListers will not cut your footage automatically).`,
    };
  }

  const reasons = [];
  const isMp4 = probe.ext === ".mp4" && probe.container.split(",").some((c) => c.trim() === "mp4" || c.trim() === "mov");
  if (!isMp4) reasons.push(`container is ${probe.ext || probe.container || "unknown"} (converting to .mp4)`);
  if (probe.videoCodec !== "h264") reasons.push(`video codec is ${probe.videoCodec} (converting to H.264/AVC)`);
  if (probe.pixFmt && probe.pixFmt !== "yuv420p") reasons.push(`pixel format is ${probe.pixFmt} (converting to yuv420p)`);
  if (probe.hasAudio && probe.audioCodec !== "aac") reasons.push(`audio codec is ${probe.audioCodec} (converting to AAC)`);

  const shortEdge = Math.min(probe.width, probe.height);
  const longEdge = Math.max(probe.width, probe.height);
  if (shortEdge > MAX_SHORT_EDGE || longEdge > MAX_LONG_EDGE) {
    reasons.push(`resolution is ${probe.width}x${probe.height} (scaling within 1080p)`);
  }
  if (probe.bytes > MAX_FILE_SIZE_BYTES) {
    reasons.push(`size is ${(probe.bytes / 1048576).toFixed(1)} MB (compressing under 150 MB)`);
  }

  return {
    eligible: true,
    needsConversion: reasons.length > 0,
    reasons,
    blocker: null,
  };
}

function buildFfmpegArgs(sourcePath, tempOutPath, probe) {
  const isPortrait = probe.height > probe.width;
  const targetW = isPortrait ? MAX_SHORT_EDGE : MAX_LONG_EDGE;
  const targetH = isPortrait ? MAX_LONG_EDGE : MAX_SHORT_EDGE;
  const scaleFilter = `scale='min(${targetW},iw)':'min(${targetH},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;

  const args = ["-hide_banner", "-loglevel", "error", "-y", "-i", sourcePath, "-vf", scaleFilter];
  args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "medium", "-movflags", "+faststart");

  if (probe.bytes > MAX_FILE_SIZE_BYTES) {
    const duration = Math.max(1, Number(probe.durationSeconds) || 60);
    // Keep 15% safety margin under 150 MB (including audio + container overhead).
    const totalBitsBudget = MAX_FILE_SIZE_BYTES * 8 * 0.85;
    const audioBitrate = probe.hasAudio ? 128_000 : 0;
    const videoBps = Math.max(300_000, Math.floor(totalBitsBudget / duration) - audioBitrate);
    const videoKbps = Math.floor(videoBps / 1000);
    args.push("-b:v", `${videoKbps}k`, "-maxrate", `${videoKbps}k`, "-bufsize", `${videoKbps * 2}k`);
  } else {
    args.push("-crf", "21");
  }

  if (probe.hasAudio) {
    args.push("-c:a", "aac", "-b:a", "128k");
  } else {
    args.push("-an");
  }

  args.push(tempOutPath);
  return args;
}

/**
 * Ensures the video meets eBay's Media API rules.
 * If already compliant, uses the original file directly.
 * If wrong type, codec, resolution (>1080p), or size (>150 MB), converts via
 * ffmpeg into a separate output file and NEVER alters the original.
 */
async function prepareVideoForEbay(
  sourcePath,
  { outputDir = DEFAULT_OUTPUT_DIR, execFileImpl = defaultExecFile, probeImpl = null, env = process.env } = {}
) {
  const resolvedSource = path.resolve(sourcePath);
  const probe = probeImpl
    ? await probeImpl(resolvedSource)
    : await probeVideo(resolvedSource, { execFileImpl, env });
  const sourceSha256 = await sha256File(resolvedSource);
  const check = evaluateVideoForEbay(probe);

  if (!check.eligible) {
    return {
      ok: false,
      code: "video_not_eligible",
      error: check.blocker,
      sourceSha256,
      originalPath: resolvedSource,
      originalBytes: probe.bytes,
      probe,
    };
  }

  if (!check.needsConversion) {
    return {
      ok: true,
      converted: false,
      reasons: [],
      originalPath: resolvedSource,
      preparedPath: resolvedSource,
      originalBytes: probe.bytes,
      preparedBytes: probe.bytes,
      sourceSha256,
      preparedSha256: sourceSha256,
      probe,
    };
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const baseStem = path
    .basename(resolvedSource, path.extname(resolvedSource))
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 60) || "video";
  const outName = `${baseStem}_${sourceSha256.slice(0, 12)}_ebay.mp4`;
  const outPath = path.resolve(outputDir, outName);

  // Safety invariant: never overwrite the original file.
  if (outPath.toLowerCase() === resolvedSource.toLowerCase()) {
    throw Object.assign(new Error("Converted output path collided with the original video file."), {
      code: "conversion_path_collision",
      statusCode: 500,
    });
  }

  // Reuse an already-converted compliant copy for this exact source digest if present.
  if (fs.existsSync(outPath)) {
    const existingStat = fs.statSync(outPath);
    if (existingStat.isFile() && existingStat.size > 0 && existingStat.size <= MAX_FILE_SIZE_BYTES) {
      const preparedSha256 = await sha256File(outPath);
      return {
        ok: true,
        converted: true,
        reusedConverted: true,
        reasons: check.reasons,
        originalPath: resolvedSource,
        preparedPath: outPath,
        originalBytes: probe.bytes,
        preparedBytes: existingStat.size,
        sourceSha256,
        preparedSha256,
        probe,
      };
    }
  }

  const tempOutPath = path.resolve(outputDir, `.${outName}.${process.pid}.${Date.now()}.tmp.mp4`);
  const { ffmpeg } = resolveFfmpegBinaries(env);
  const args = buildFfmpegArgs(resolvedSource, tempOutPath, probe);

  try {
    await execFileImpl(ffmpeg, args, { timeoutMs: FFMPEG_TIMEOUT_MS });
    if (!fs.existsSync(tempOutPath)) {
      throw new Error("ffmpeg finished without creating an output file.");
    }
    const outStat = fs.statSync(tempOutPath);
    if (!outStat.isFile() || outStat.size <= 0) {
      throw new Error("Converted video file is empty.");
    }
    if (outStat.size > MAX_FILE_SIZE_BYTES) {
      throw new Error(
        `Converted video is still ${(outStat.size / 1048576).toFixed(1)} MB, which exceeds eBay's 150 MB limit. Original file was kept untouched.`
      );
    }
    fs.renameSync(tempOutPath, outPath);
    const preparedSha256 = await sha256File(outPath);
    return {
      ok: true,
      converted: true,
      reusedConverted: false,
      reasons: check.reasons,
      originalPath: resolvedSource,
      preparedPath: outPath,
      originalBytes: probe.bytes,
      preparedBytes: outStat.size,
      sourceSha256,
      preparedSha256,
      probe,
    };
  } catch (err) {
    try {
      if (fs.existsSync(tempOutPath)) fs.unlinkSync(tempOutPath);
    } catch {
      // ignore cleanup errors
    }
    const msg = err.code === "ENOENT"
      ? "ffmpeg was not found on this computer (set FFMPEG_PATH or add ffmpeg to PATH). Original file was kept untouched."
      : `Could not convert video with ffmpeg: ${String(err.stderr || err.message || "").trim().slice(0, 260)}`;
    return {
      ok: false,
      code: "ffmpeg_failed",
      error: msg,
      originalPath: resolvedSource,
      originalBytes: probe.bytes,
      sourceSha256,
      probe,
    };
  }
}

module.exports = {
  MAX_FILE_SIZE_BYTES,
  MAX_DURATION_SECONDS,
  MAX_SHORT_EDGE,
  MAX_LONG_EDGE,
  DEFAULT_OUTPUT_DIR,
  resolveFfmpegBinaries,
  sha256File,
  probeVideo,
  evaluateVideoForEbay,
  buildFfmpegArgs,
  prepareVideoForEbay,
};
