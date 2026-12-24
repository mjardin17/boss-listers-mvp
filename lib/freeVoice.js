"use strict";
// lib/freeVoice.js
// Step 2 of JOB-VOICE-CAPTIONS: free local text-to-speech voiceover generator.
//
// Engine order (100% free, local CPU only — zero paid APIs):
//   1. Kokoro TTS (hexgrad/Kokoro-82M, Apache 2.0) via scripts/voice_music_factory.py
//   2. Windows built-in SAPI speech engine via PowerShell (System.Speech / SAPI.SpVoice)
//
// Every generated WAV is verified by inspectWavFile() (valid RIFF/WAVE header,
// real duration > 0.2s, non-silent RMS & peak amplitude). Base Set 2 Charizard
// 4/130 is blocked unconditionally via lib/listingGuards.js.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const {
  VOICES,
  VOICE_IDS,
  DEFAULT_VOICE_ID,
  normalizeVoiceId,
  voiceForStyle,
} = require("./stockCommercials");
const { assertListable } = require("./listingGuards");

const execFileAsync = promisify(execFile);

const FREE_VOICE_LICENSES = Object.freeze({
  kokoro: Object.freeze({
    package: "kokoro (0.9.4) + hexgrad/Kokoro-82M + misaki (0.9.4)",
    license: "Apache-2.0",
    cost: "Free, local CPU",
    notes: "Commercial use permitted under Apache License 2.0.",
  }),
  sapi: Object.freeze({
    package: "Windows Built-in Speech API (System.Speech / SAPI.SpVoice)",
    license: "Windows OS built-in component",
    cost: "Free, local CPU",
    notes: "Fallback when Kokoro is not installed or unavailable.",
  }),
});

const KOKORO_SCRIPT_PATH = path.resolve(__dirname, "..", "scripts", "voice_music_factory.py");
const DEFAULT_TIMEOUT_MS = 180_000;

function getDraftsDir() {
  return path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "videoDrafts");
}

function resolveVoice(input) {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const id = voiceForStyle(input);
    return VOICES[id];
  }
  const id = normalizeVoiceId(input);
  return VOICES[id];
}

function resolveSpeed(value) {
  if (value === "calm") return 0.92;
  if (value === "fast") return 1.1;
  if (value === "normal" || value === undefined || value === null || value === "") return 1.0;
  const n = Number(value);
  if (!Number.isFinite(n)) return 1.0;
  return Math.max(0.75, Math.min(1.35, n));
}

function cleanSpokenText(input) {
  const raw =
    typeof input === "string"
      ? input
      : input && typeof input === "object" && typeof input.spokenText === "string"
        ? input.spokenText
        : "";
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("Spoken script text is required to generate a voiceover.");
  if (clean.length > 4000) throw new Error("Spoken script is too long (max 4000 characters).");
  assertListable({ title: clean, description: clean });
  return clean;
}

/**
 * Pure-Node WAV inspector: verifies RIFF/WAVE header, duration, file bytes,
 * and computes RMS + peak amplitude to prove the audio is non-silent.
 */
function inspectWavFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`WAV file not found: ${filePath || "(none)"}`);
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length < 44) {
    throw new Error(`WAV file is too small (${buf.length} bytes).`);
  }
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("File is not a valid RIFF/WAVE audio file.");
  }

  let offset = 12;
  let audioFormat = null;
  let channels = null;
  let sampleRate = null;
  let bitsPerSample = null;
  let dataOffset = null;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === "fmt " && bodyStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, Math.max(0, buf.length - bodyStart));
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (!sampleRate || !channels || !bitsPerSample || dataOffset === null || dataSize <= 0) {
    throw new Error("WAV file is missing valid fmt or data chunks.");
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const frameSize = bytesPerSample * channels;
  const numFrames = Math.floor(dataSize / frameSize);
  const durationSeconds = Number((numFrames / sampleRate).toFixed(3));

  let sumSq = 0;
  let peak = 0;
  let sampleCount = 0;
  const end = dataOffset + dataSize;

  if (audioFormat === 1 && bitsPerSample === 16) {
    for (let pos = dataOffset; pos + 2 <= end; pos += 2) {
      const sample = buf.readInt16LE(pos) / 32768;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
      sampleCount += 1;
    }
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    for (let pos = dataOffset; pos + 4 <= end; pos += 4) {
      const sample = buf.readFloatLE(pos);
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
      sampleCount += 1;
    }
  } else if (audioFormat === 1 && bitsPerSample === 8) {
    for (let pos = dataOffset; pos < end; pos += 1) {
      const sample = (buf.readUInt8(pos) - 128) / 128;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
      sampleCount += 1;
    }
  } else {
    throw new Error(`Unsupported WAV PCM encoding (format=${audioFormat}, bits=${bitsPerSample}).`);
  }

  const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;
  const nonSilent = Boolean(durationSeconds > 0.2 && peak > 0.005 && rms > 0.001);

  return {
    bytes: buf.length,
    sampleRate,
    channels,
    bitsPerSample,
    samples: sampleCount,
    durationSeconds,
    rms: Number(rms.toFixed(5)),
    peak: Number(peak.toFixed(5)),
    nonSilent,
  };
}

/**
 * Generates a small test-friendly PCM_16 WAV file (used by tests with fake speakers).
 */
function writeTestToneWav(filePath, { seconds = 2.0, sampleRate = 24000, freqHz = 220, amplitude = 0.25 } = {}) {
  const numSamples = Math.max(1, Math.round(seconds * sampleRate));
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const val = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude;
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(val * 32767))), 44 + i * 2);
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
  return filePath;
}

function defaultFfmpegPath() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }
  const candidates = [
    path.join(os.tmpdir(), "empire-ffmpeg-bin", "ffmpeg.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Shotcut", "ffmpeg.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Kdenlive", "bin", "ffmpeg.exe"),
    "C:\\Users\\jjard\\claude\\viral-engine\\ffmpeg_bin\\ffmpeg.exe",
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return "ffmpeg";
}

function kokoroCacheExists() {
  const hfCache = path.join(os.homedir(), ".cache", "huggingface", "hub", "models--hexgrad--Kokoro-82M");
  return fs.existsSync(hfCache);
}

async function runKokoroTts({ text, voice, speed, outPath, pythonExe, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const py = pythonExe || process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-kokoro-"));
  const textFile = path.join(tmpDir, "script.txt");
  try {
    fs.writeFileSync(textFile, text, "utf8");
    const args = [
      KOKORO_SCRIPT_PATH,
      "--text-file",
      textFile,
      "--voice",
      voice.kokoroVoice,
      "--speed",
      String(speed),
      "--out",
      outPath,
      "--json",
    ];
    if (kokoroCacheExists()) args.push("--offline");

    const { stdout } = await execFileAsync(py, args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    const lastLine = String(stdout || "").trim().split(/\r?\n/).filter(Boolean).pop() || "{}";
    let parsed = null;
    try {
      parsed = JSON.parse(lastLine);
    } catch {
      parsed = null;
    }
    if (!fs.existsSync(outPath)) {
      throw new Error(parsed?.error || "Kokoro exited without creating the WAV file.");
    }
    return { engine: "kokoro", outPath, meta: parsed };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Builds the PowerShell fallback script using Windows built-in SAPI
 * (tries System.Speech first, falls back to COM SAPI.SpVoice).
 * All inputs come via environment variables / UTF-8 temp file — never string interpolation.
 */
function buildSapiPowerShellScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$text = [System.IO.File]::ReadAllText($env:BL_TTS_TEXT_FILE, [System.Text.Encoding]::UTF8)",
    "$outPath = $env:BL_TTS_OUT_PATH",
    "$hint = $env:BL_TTS_VOICE_HINT",
    "$gender = $env:BL_TTS_VOICE_GENDER",
    "$rate = [int]$env:BL_TTS_RATE",
    "$dir = [System.IO.Path]::GetDirectoryName($outPath)",
    "if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }",
    "try {",
    "  Add-Type -AssemblyName System.Speech",
    "  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "  $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })",
    "  $pick = $voices | Where-Object { $hint -and $_.VoiceInfo.Name -like ('*' + $hint + '*') } | Select-Object -First 1",
    "  if (-not $pick -and $gender) { $pick = $voices | Where-Object { $_.VoiceInfo.Gender.ToString() -eq $gender } | Select-Object -First 1 }",
    "  if ($pick) { $synth.SelectVoice($pick.VoiceInfo.Name) }",
    "  $synth.Rate = $rate",
    "  $synth.SetOutputToWaveFile($outPath)",
    "  $synth.Speak($text)",
    "  $synth.Dispose()",
    "  Write-Output 'SAPI_SYSTEM_SPEECH_OK'",
    "} catch {",
    "  $spVoice = New-Object -ComObject SAPI.SpVoice",
    "  $spStream = New-Object -ComObject SAPI.SpFileStream",
    "  $spStream.Open($outPath, 3, $false)",
    "  $spVoice.AudioOutputStream = $spStream",
    "  $spVoice.Rate = $rate",
    "  $spVoice.Speak($text) | Out-Null",
    "  $spStream.Close()",
    "  Write-Output 'SAPI_COM_OK'",
    "}",
  ].join("\n");
}

async function runSapiTts({ text, voice, speed, outPath, powershellExe = "powershell.exe", timeoutMs = 60_000 }) {
  if (process.platform !== "win32") {
    throw new Error("Windows SAPI fallback is only available on Windows.");
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-sapi-"));
  const textFile = path.join(tmpDir, "script.txt");
  const ps1File = path.join(tmpDir, "speak.ps1");
  try {
    fs.writeFileSync(textFile, text, "utf8");
    fs.writeFileSync(ps1File, buildSapiPowerShellScript(), "utf8");
    // Map speed multiplier (0.75..1.35) to SAPI Rate (-2..+3).
    const sapiRate = Math.max(-3, Math.min(3, Math.round((speed - 1.0) * 10)));
    await execFileAsync(
      powershellExe,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ps1File],
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          BL_TTS_TEXT_FILE: textFile,
          BL_TTS_OUT_PATH: outPath,
          BL_TTS_VOICE_HINT: voice.sapiHint || "",
          BL_TTS_VOICE_GENDER: voice.sapiGender || "",
          BL_TTS_RATE: String(sapiRate),
        },
      },
    );
    if (!fs.existsSync(outPath)) {
      throw new Error("Windows SAPI exited without creating the WAV file.");
    }
    return { engine: "sapi", outPath };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function convertWavToMp3(wavPath, mp3Path, ffmpegPath = defaultFfmpegPath()) {
  fs.mkdirSync(path.dirname(mp3Path), { recursive: true });
  await execFileAsync(
    ffmpegPath,
    ["-y", "-loglevel", "error", "-i", wavPath, "-codec:a", "libmp3lame", "-qscale:a", "4", mp3Path],
    { timeout: 60_000 },
  );
  if (!fs.existsSync(mp3Path) || fs.statSync(mp3Path).size < 256) {
    throw new Error("ffmpeg did not produce a valid MP3 file.");
  }
  return mp3Path;
}

/**
 * Generates a free local voiceover audio file (WAV by default, or MP3 if
 * outPath ends in .mp3) for a spoken script.
 *
 * Preferred: Kokoro (Apache 2.0, CPU).
 * Fallback: Windows SAPI via PowerShell.
 * Tests can inject `speaker` OR `runKokoro` / `runSapi` fakes.
 */
async function synthesizeVoiceover({
  text,
  spokenScript,
  draftId = null,
  voice = null,
  style = null,
  speed = null,
  outPath = null,
  engine = "auto", // "auto" | "kokoro" | "sapi"
  speaker = null,
  runKokoro = null,
  runSapi = null,
  ffmpegConvert = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const spoken = cleanSpokenText(text ?? spokenScript);
  const chosenVoice = voice ? resolveVoice(voice) : style ? resolveVoice(style) : VOICES[DEFAULT_VOICE_ID];
  const resolvedSpeed = resolveSpeed(speed ?? style?.speed);

  const safeDraftId = draftId ? String(draftId).replace(/[^a-zA-Z0-9._-]/g, "-") : `voice-${Date.now()}`;
  const requestedOut = outPath ? path.resolve(outPath) : path.join(getDraftsDir(), `${safeDraftId}.voice.wav`);
  const wantsMp3 = requestedOut.toLowerCase().endsWith(".mp3");
  const wavTarget = wantsMp3 ? requestedOut.replace(/\.mp3$/i, ".wav") : requestedOut;
  fs.mkdirSync(path.dirname(wavTarget), { recursive: true });

  const kokoroFn = typeof runKokoro === "function" ? runKokoro : runKokoroTts;
  const sapiFn = typeof runSapi === "function" ? runSapi : runSapiTts;
  const errors = [];

  let usedEngine = null;
  let fallbackUsed = false;
  let fallbackReason = null;

  const tryEngine = async (engineName, fn) => {
    await fn({ text: spoken, voice: chosenVoice, speed: resolvedSpeed, outPath: wavTarget, timeoutMs });
    const stats = inspectWavFile(wavTarget);
    if (!stats.nonSilent) {
      throw new Error(`${engineName} produced silent audio (duration=${stats.durationSeconds}s, rms=${stats.rms}, peak=${stats.peak}).`);
    }
    return stats;
  };

  let stats = null;
  if (typeof speaker === "function") {
    stats = await tryEngine("custom-speaker", speaker);
    usedEngine = "custom-speaker";
  } else {
    const chain =
      engine === "kokoro"
        ? [["kokoro", kokoroFn]]
        : engine === "sapi"
          ? [["sapi", sapiFn]]
          : [
              ["kokoro", kokoroFn],
              ["sapi", sapiFn],
            ];

    for (let i = 0; i < chain.length; i += 1) {
      const [name, fn] = chain[i];
      try {
        stats = await tryEngine(name, fn);
        usedEngine = name;
        if (i > 0) {
          fallbackUsed = true;
          fallbackReason = errors.join(" | ");
        }
        break;
      } catch (err) {
        errors.push(`${name}: ${String(err?.message || err).slice(0, 220)}`);
      }
    }
  }

  if (!stats || !usedEngine) {
    throw new Error(`Local free voiceover failed (${errors.join("; ")}).`);
  }

  let finalPath = wavTarget;
  let finalFormat = "wav";
  let finalBytes = stats.bytes;

  if (wantsMp3) {
    const convert = typeof ffmpegConvert === "function" ? ffmpegConvert : convertWavToMp3;
    finalPath = await convert(wavTarget, requestedOut);
    finalFormat = "mp3";
    finalBytes = fs.statSync(finalPath).size;
  }

  const licenseInfo = FREE_VOICE_LICENSES[usedEngine] || FREE_VOICE_LICENSES.kokoro;
  return {
    ok: true,
    engine: usedEngine,
    license: licenseInfo.license,
    voice: chosenVoice.id,
    voiceLabel: chosenVoice.label,
    kokoroVoice: chosenVoice.kokoroVoice,
    speed: resolvedSpeed,
    outPath: finalPath,
    wavPath: wavTarget,
    format: finalFormat,
    bytes: finalBytes,
    durationSeconds: stats.durationSeconds,
    sampleRate: stats.sampleRate,
    channels: stats.channels,
    rms: stats.rms,
    peak: stats.peak,
    nonSilent: stats.nonSilent,
    fallbackUsed,
    fallbackReason,
  };
}

module.exports = {
  VOICES,
  VOICE_IDS,
  DEFAULT_VOICE_ID,
  FREE_VOICE_LICENSES,
  normalizeVoiceId,
  voiceForStyle,
  resolveVoice,
  resolveSpeed,
  cleanSpokenText,
  inspectWavFile,
  writeTestToneWav,
  buildSapiPowerShellScript,
  runKokoroTts,
  runSapiTts,
  synthesizeVoiceover,
};
