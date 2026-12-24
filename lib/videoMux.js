"use strict";
// lib/videoMux.js
// Step 4 of JOB-VOICE-CAPTIONS: mux free local voiceover + timed burned-in
// captions into stock commercials and channel videos, and inspect rendered MP4s
// (video stream, audio stream, and real non-silent audio check).
//
// Zero paid APIs, CPU-only, never posts or uploads anything.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");

const { synthesizeVoiceover, inspectWavFile } = require("./freeVoice");
const { buildTimedCaptions, writeSrtFile } = require("./captions");
const { assertListable } = require("./listingGuards");

const execFileAsync = promisify(execFile);

function findFfmpeg() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  const candidates = [
    "C:\\Users\\jjard\\claude\\viral-engine\\ffmpeg_bin\\ffmpeg.exe",
    path.join(os.tmpdir(), "empire-ffmpeg-bin", "ffmpeg.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Shotcut", "ffmpeg.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Kdenlive", "bin", "ffmpeg.exe"),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  try {
    const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
    const out = execFileSync(py, ["-c", "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"], {
      encoding: "utf8",
      timeout: 8000,
    }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch {
    // ignore
  }
  return "ffmpeg";
}

function findFfprobe() {
  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH;
  }
  const ffmpeg = findFfmpeg();
  const sibling = path.join(path.dirname(ffmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
  if (fs.existsSync(sibling)) return sibling;
  const fallback = "C:\\Users\\jjard\\claude\\viral-engine\\ffmpeg_bin\\ffprobe.exe";
  if (fs.existsSync(fallback)) return fallback;
  return "ffprobe";
}

/**
 * Mux an audio track (WAV/MP3/AAC) into an MP4 without re-encoding video.
 * Always writes to a temp sibling first so partial failures never corrupt outPath.
 */
async function muxAudioIntoMp4({ videoPath, audioPath, outPath = null, ffmpegPath = null, timeoutMs = 120_000 } = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error(`Video file not found for muxing: ${videoPath || "(none)"}`);
  }
  if (!audioPath || !fs.existsSync(audioPath)) {
    throw new Error(`Audio file not found for muxing: ${audioPath || "(none)"}`);
  }
  const ffmpeg = ffmpegPath || findFfmpeg();
  const target = path.resolve(outPath || videoPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmpOut = path.join(path.dirname(target), `.mux-${Date.now()}-${path.basename(target)}`);

  try {
    await execFileAsync(
      ffmpeg,
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        videoPath,
        "-i",
        audioPath,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-shortest",
        "-movflags",
        "+faststart",
        tmpOut,
      ],
      { timeout: timeoutMs },
    );
    if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size < 1024) {
      throw new Error("ffmpeg mux did not produce a valid MP4 output.");
    }
    fs.renameSync(tmpOut, target);
    return { outPath: target, bytes: fs.statSync(target).size };
  } catch (err) {
    try {
      fs.rmSync(tmpOut, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Fallback stream parser using `ffmpeg -i <file>` stderr when `ffprobe` is not
 * bundled alongside ffmpeg (e.g. imageio-ffmpeg on Windows).
 */
async function probeViaFfmpeg(absPath, ffmpeg) {
  let stderr = "";
  try {
    await execFileAsync(ffmpeg, ["-hide_banner", "-i", absPath], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (err) {
    stderr = String(err?.stderr || err?.message || "");
  }
  let formatDuration = 0;
  const durMatch = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (durMatch) {
    formatDuration = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
  }
  let video = null;
  const vLine = stderr.match(/Stream\s+#\d+:\d+[^:]*:\s+Video:\s+([^\r\n]+)/);
  if (vLine) {
    const info = vLine[1];
    const codec = (info.match(/^([a-z0-9_]+)/i) || [])[1] || null;
    const dim = info.match(/\b(\d{2,5})x(\d{2,5})\b/);
    const fps = info.match(/(\d+(?:\.\d+)?)\s*fps\b/i);
    video = {
      codec_type: "video",
      codec_name: codec,
      width: dim ? Number(dim[1]) : 0,
      height: dim ? Number(dim[2]) : 0,
      r_frame_rate: fps ? `${fps[1]}/1` : null,
      duration: formatDuration,
    };
  }
  let audio = null;
  const aLine = stderr.match(/Stream\s+#\d+:\d+[^:]*:\s+Audio:\s+([^\r\n]+)/);
  if (aLine) {
    const info = aLine[1];
    const codec = (info.match(/^([a-z0-9_]+)/i) || [])[1] || null;
    const sr = info.match(/(\d+)\s*Hz\b/i);
    const channels = /\bstereo\b/i.test(info) ? 2 : /\bmono\b/i.test(info) ? 1 : 0;
    audio = {
      codec_type: "audio",
      codec_name: codec,
      sample_rate: sr ? Number(sr[1]) : 0,
      channels,
      duration: formatDuration,
    };
  }
  return {
    format: { duration: formatDuration },
    streams: [video, audio].filter(Boolean),
  };
}

/**
 * Inspects a rendered MP4 using ffprobe (or ffmpeg -i fallback) + ffmpeg PCM
 * extraction + inspectWavFile to verify:
 *   1. Video stream exists (codec, width, height, duration)
 *   2. Audio stream exists (codec, sample rate, channels, duration)
 *   3. Audio stream is genuinely non-silent (RMS & peak amplitude measured on decoded PCM)
 */
async function inspectRenderedMp4(filePath, { ffmpegPath = null, ffprobePath = null } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Rendered MP4 not found: ${filePath || "(none)"}`);
  }
  const abs = path.resolve(filePath);
  const bytes = fs.statSync(abs).size;
  const ffmpeg = ffmpegPath || findFfmpeg();
  const ffprobe = ffprobePath || findFfprobe();

  let parsed = null;
  try {
    const { stdout } = await execFileAsync(
      ffprobe,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", abs],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
    );
    parsed = JSON.parse(stdout || "{}");
  } catch {
    parsed = await probeViaFfmpeg(abs, ffmpeg);
  }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find((s) => s.codec_type === "video") || null;
  const audio = streams.find((s) => s.codec_type === "audio") || null;

  let audioCheck = {
    nonSilent: false,
    rms: 0,
    peak: 0,
    decodedDurationSeconds: 0,
  };

  if (audio) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-mp4-audio-"));
    const wavOut = path.join(tmpDir, "check.wav");
    try {
      await execFileAsync(
        ffmpeg,
        ["-y", "-loglevel", "error", "-i", abs, "-vn", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", wavOut],
        { timeout: 30_000 },
      );
      const wavStats = inspectWavFile(wavOut);
      audioCheck = {
        nonSilent: wavStats.nonSilent,
        rms: wavStats.rms,
        peak: wavStats.peak,
        decodedDurationSeconds: wavStats.durationSeconds,
      };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return {
    filePath: abs,
    bytes,
    formatDurationSeconds: Number(parsed?.format?.duration || 0),
    hasVideo: Boolean(video),
    video: video
      ? {
          codec: video.codec_name || null,
          width: Number(video.width || 0),
          height: Number(video.height || 0),
          fps: video.r_frame_rate || null,
          durationSeconds: Number(video.duration || parsed?.format?.duration || 0),
        }
      : null,
    hasAudio: Boolean(audio),
    audio: audio
      ? {
          codec: audio.codec_name || null,
          sampleRate: Number(audio.sample_rate || 0),
          channels: Number(audio.channels || 0),
          durationSeconds: Number(audio.duration || audioCheck.decodedDurationSeconds || 0),
          rms: audioCheck.rms,
          peak: audioCheck.peak,
          nonSilent: audioCheck.nonSilent,
        }
      : null,
  };
}

/**
 * Prepares the real voiceover WAV (when voiceoverEnabled) and timed captions
 * (when captionsEnabled) for any video draft (stock commercial or channel video),
 * aligning video duration and caption timing to the real voiceover audio length.
 */
async function prepareDraftVoiceAndCaptions(
  draft,
  {
    voiceoverEnabled = undefined,
    captionsEnabled = undefined,
    voice = null,
    captionStyle = null,
    outDir = null,
    synthesizeVoiceoverFn = synthesizeVoiceover,
    buildTimedCaptionsFn = buildTimedCaptions,
  } = {},
) {
  if (!draft || typeof draft !== "object") {
    throw new Error("A video draft is required.");
  }
  if (Array.isArray(draft.items)) {
    for (const item of draft.items) assertListable(item);
  }
  const wantVoice = voiceoverEnabled !== undefined ? Boolean(voiceoverEnabled) : draft.voiceoverEnabled !== false;
  const wantCaptions = captionsEnabled !== undefined ? Boolean(captionsEnabled) : draft.captionsEnabled !== false;

  const spokenText = String(draft.spokenScript?.spokenText || "").trim();
  const baseDir = outDir || (draft.videoFilePath ? path.dirname(draft.videoFilePath) : path.join(process.cwd(), "data", "videoDrafts"));
  const safeId = String(draft.id || `draft-${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, "-");

  let voiceoverResult = null;
  if (wantVoice && spokenText) {
    const existingWav = draft.voiceover?.wavPath || draft.voiceover?.outPath;
    if (existingWav && fs.existsSync(existingWav) && existingWav.toLowerCase().endsWith(".wav")) {
      try {
        const stats = inspectWavFile(existingWav);
        if (stats.nonSilent) {
          voiceoverResult = {
            ...draft.voiceover,
            outPath: existingWav,
            wavPath: existingWav,
            durationSeconds: stats.durationSeconds,
            bytes: stats.bytes,
            rms: stats.rms,
            peak: stats.peak,
            nonSilent: stats.nonSilent,
          };
        }
      } catch {
        voiceoverResult = null;
      }
    }
    if (!voiceoverResult) {
      voiceoverResult = await synthesizeVoiceoverFn({
        text: spokenText,
        draftId: safeId,
        voice: voice || draft.voice || draft.voiceover?.voice || null,
        speed: draft.stockCommercial?.speed || null,
        outPath: path.join(baseDir, `${safeId}.voice.wav`),
      });
    }
  }

  let captionsResult = null;
  let srtFile = null;
  if (wantCaptions && spokenText) {
    const resolvedStyle = captionStyle || draft.captionStyle || draft.captions?.style || null;
    captionsResult = buildTimedCaptionsFn({
      text: spokenText,
      spokenScript: draft.spokenScript || null,
      audioDurationSeconds: voiceoverResult?.durationSeconds || null,
      totalSeconds: draft.stockCommercial?.totalSeconds || draft.spokenScript?.estimatedSeconds || null,
      captionStyle: resolvedStyle,
    });
    srtFile = writeSrtFile(captionsResult.cues, path.join(baseDir, `${safeId}.srt`));
  }

  return {
    voiceoverEnabled: wantVoice,
    captionsEnabled: wantCaptions,
    voiceover: voiceoverResult,
    captions: captionsResult,
    srtFile,
  };
}

module.exports = {
  findFfmpeg,
  findFfprobe,
  muxAudioIntoMp4,
  inspectRenderedMp4,
  prepareDraftVoiceAndCaptions,
};
