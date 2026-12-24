"use strict";
// lib/captions.js
// Step 3 of JOB-VOICE-CAPTIONS: timed, phone-readable burned-in captions
// generated directly from a spoken script + audio duration (or optional local
// STT segments). Zero paid APIs, zero external downloads, CPU-only.
//
// Rules:
// - Splits spoken script into short, readable 1-2 line chunks sized for phone
//   screens (1080x1920 vertical shorts and landscape channel cuts).
// - Timings are strictly monotonic, non-overlapping, and aligned to the real
//   voiceover audio length (or STT segment timings when supplied).
// - Caption style (size, position, colour) comes from My Styles
//   (lib/stockCommercials.js).
// - Base Set 2 Charizard 4/130 is blocked unconditionally via lib/listingGuards.js.

const fs = require("node:fs");
const path = require("node:path");
const {
  CAPTION_SIZES,
  CAPTION_POSITIONS,
  CAPTION_COLORS,
  DEFAULT_CAPTION_STYLE,
  normalizeCaptionStyle,
  captionStyleForStyle,
} = require("./stockCommercials");
const { assertListable } = require("./listingGuards");

const DEFAULT_MAX_CHARS_PER_LINE = 24;
const DEFAULT_MAX_LINES_PER_CUE = 2;
const DEFAULT_MAX_WORDS_PER_CUE = 7;
const WORDS_PER_SECOND = 2.5;

const CAPTION_TIMING_LICENSE = Object.freeze({
  engine: "bosslisters-script-align",
  license: "Built-in (first-party repo code, no third-party model weights)",
  cost: "Free, local CPU",
  notes: "Aligns spoken script cues directly against real voiceover WAV duration, or consumes optional local STT segments.",
});

function cleanCaptionText(input) {
  const raw =
    typeof input === "string"
      ? input
      : input && typeof input === "object" && typeof input.spokenText === "string"
        ? input.spokenText
        : Array.isArray(input?.lines)
          ? input.lines.join(" ")
          : "";
  const clean = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("Spoken script text is required to build captions.");
  assertListable({ title: clean, description: clean });
  return clean;
}

/**
 * Wrap a short phrase into at most maxLines lines, each <= maxCharsPerLine when
 * possible without splitting a single word.
 */
function wrapCaptionLines(text, { maxCharsPerLine = DEFAULT_MAX_CHARS_PER_LINE, maxLines = DEFAULT_MAX_LINES_PER_CUE } = {}) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let current = "";
  for (const word of words) {
    const trial = current ? `${current} ${word}` : word;
    if (!current || trial.length <= maxCharsPerLine) {
      current = trial;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);

  // Balance 2 lines so line 1 isn't 23 chars and line 2 just 1 short word.
  if (lines.length === 2 && words.length >= 4) {
    const joined = words.join(" ");
    const target = Math.ceil(joined.length / 2);
    let bestSplit = -1;
    let bestDiff = Infinity;
    for (let i = 1; i < words.length; i += 1) {
      const l1 = words.slice(0, i).join(" ");
      const l2 = words.slice(i).join(" ");
      if (l1.length <= maxCharsPerLine && l2.length <= maxCharsPerLine) {
        const diff = Math.abs(l1.length - target) + Math.abs(l1.length - l2.length);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestSplit = i;
        }
      }
    }
    if (bestSplit > 0) {
      return [words.slice(0, bestSplit).join(" "), words.slice(bestSplit).join(" ")];
    }
  }

  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines - 1);
  kept.push(lines.slice(maxLines - 1).join(" "));
  return kept;
}

/**
 * Split a full spoken script into short, natural phone-readable caption chunks.
 * Breaks first on sentences and clause punctuation, then groups words so every
 * cue stays within maxWordsPerCue and maxCharsPerLine * maxLines.
 */
function splitCaptionChunks(
  text,
  {
    maxCharsPerLine = DEFAULT_MAX_CHARS_PER_LINE,
    maxLines = DEFAULT_MAX_LINES_PER_CUE,
    maxWordsPerCue = DEFAULT_MAX_WORDS_PER_CUE,
  } = {},
) {
  const clean = cleanCaptionText(text);
  const maxChunkChars = Math.max(12, maxCharsPerLine * maxLines);

  // Split into natural clauses while keeping trailing punctuation attached.
  const rawClauses = clean
    .split(/(?<=[.!?;:—–])\s+|(?<=,)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  for (const clause of rawClauses) {
    const words = clause.split(/\s+/).filter(Boolean);
    if (!words.length) continue;

    // If a short trailing clause fits cleanly with the previous chunk when
    // previous chunk didn't end a sentence, leave sentences separate for clarity.
    let buf = [];
    for (const word of words) {
      const nextBuf = [...buf, word];
      const nextText = nextBuf.join(" ");
      if (
        buf.length > 0 &&
        (nextBuf.length > maxWordsPerCue || nextText.length > maxChunkChars)
      ) {
        chunks.push(buf.join(" "));
        buf = [word];
      } else {
        buf = nextBuf;
      }
    }
    if (buf.length) chunks.push(buf.join(" "));
  }

  // Merge tiny 1-2 word orphan chunks into their neighbor if it stays compact
  // and does not cross a hard sentence boundary.
  const merged = [];
  for (const chunk of chunks) {
    const prev = merged[merged.length - 1];
    const chunkWords = chunk.split(/\s+/).length;
    if (
      prev &&
      chunkWords <= 2 &&
      !/[.!?]$/.test(prev) &&
      prev.split(/\s+/).length + chunkWords <= maxWordsPerCue + 1 &&
      prev.length + 1 + chunk.length <= maxChunkChars
    ) {
      merged[merged.length - 1] = `${prev} ${chunk}`;
    } else {
      merged.push(chunk);
    }
  }

  return merged.map((chunk) => ({
    text: chunk,
    lines: wrapCaptionLines(chunk, { maxCharsPerLine, maxLines }),
  }));
}

function resolveCaptionRenderStyle(inputStyle) {
  const normalized =
    inputStyle && typeof inputStyle === "object" && (inputStyle.captionStyle || inputStyle.backgroundId)
      ? captionStyleForStyle(inputStyle)
      : normalizeCaptionStyle(inputStyle);
  const sizeDef = CAPTION_SIZES[normalized.size] || CAPTION_SIZES[DEFAULT_CAPTION_STYLE.size];
  const posDef = CAPTION_POSITIONS[normalized.position] || CAPTION_POSITIONS[DEFAULT_CAPTION_STYLE.position];
  const colorDef = CAPTION_COLORS[normalized.color] || CAPTION_COLORS[DEFAULT_CAPTION_STYLE.color];
  return {
    size: normalized.size,
    position: normalized.position,
    color: normalized.color,
    fontSize: sizeDef.fontSize,
    yCenter: posDef.yCenter,
    fill: colorDef.fill,
    stroke: colorDef.stroke,
    box: colorDef.box,
  };
}

function roundTime(seconds) {
  return Math.round(Math.max(0, Number(seconds) || 0) * 1000) / 1000;
}

function formatSrtTimestamp(seconds) {
  const totalMs = Math.max(0, Math.round(Number(seconds || 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${pad(hr)}:${pad(min)}:${pad(sec)},${pad(ms, 3)}`;
}

function formatSrt(cues) {
  return (Array.isArray(cues) ? cues : [])
    .map((cue, idx) => {
      const body = Array.isArray(cue.lines) && cue.lines.length ? cue.lines.join("\n") : String(cue.text || "");
      return `${idx + 1}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${body}`;
    })
    .join("\n\n") + (cues && cues.length ? "\n" : "");
}

function writeSrtFile(cues, outPath) {
  const target = path.resolve(outPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const content = formatSrt(cues);
  fs.writeFileSync(target, content, "utf8");
  return { outPath: target, bytes: Buffer.byteLength(content, "utf8"), cueCount: (cues || []).length };
}

/**
 * Build timed captions for Remotion (StockCommercialComposition) and Python
 * (scripts/render_stock_background.py).
 *
 * Timings come from:
 *   1. Optional local STT segments (`sttSegments: [{ start, end, text }]`)
 *   2. Real voiceover `audioDurationSeconds` (preferred when no STT pass ran)
 *   3. `totalSeconds` or `spokenScript.estimatedSeconds` / word-rate estimate
 */
function buildTimedCaptions({
  text = null,
  spokenScript = null,
  audioDurationSeconds = null,
  totalSeconds = null,
  startOffsetSeconds = 0,
  captionStyle = null,
  style = null,
  sttSegments = null,
  maxCharsPerLine = DEFAULT_MAX_CHARS_PER_LINE,
  maxLines = DEFAULT_MAX_LINES_PER_CUE,
  maxWordsPerCue = DEFAULT_MAX_WORDS_PER_CUE,
} = {}) {
  const renderStyle = resolveCaptionRenderStyle(captionStyle || style);
  const offset = Math.max(0, Number(startOffsetSeconds) || 0);

  // Path 1: explicit local STT segments (e.g. whisper.cpp tiny output).
  if (Array.isArray(sttSegments) && sttSegments.length > 0) {
    const cleanSegments = sttSegments
      .map((seg) => ({
        start: Number(seg?.start),
        end: Number(seg?.end),
        text: String(seg?.text || "").replace(/\s+/g, " ").trim(),
      }))
      .filter((seg) => seg.text && Number.isFinite(seg.start) && Number.isFinite(seg.end) && seg.end > seg.start);

    if (!cleanSegments.length) {
      throw new Error("STT segments contained no valid timed text.");
    }
    const combined = cleanSegments.map((s) => s.text).join(" ");
    assertListable({ title: combined, description: combined });

    const cues = [];
    let cursor = offset;
    for (const seg of cleanSegments) {
      const subChunks = splitCaptionChunks(seg.text, { maxCharsPerLine, maxLines, maxWordsPerCue });
      const segStart = Math.max(cursor, offset + seg.start);
      const segEnd = Math.max(segStart + 0.15, offset + seg.end);
      const segDur = segEnd - segStart;
      const weights = subChunks.map((c) => Math.max(4, c.text.length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let pos = segStart;
      for (let i = 0; i < subChunks.length; i += 1) {
        const share = i === subChunks.length - 1 ? segEnd - pos : (segDur * weights[i]) / totalWeight;
        const end = i === subChunks.length - 1 ? segEnd : Math.min(segEnd, pos + Math.max(0.12, share));
        cues.push({
          index: cues.length,
          start: roundTime(pos),
          end: roundTime(end),
          text: subChunks[i].text,
          lines: subChunks[i].lines,
        });
        pos = end;
      }
      cursor = segEnd;
    }

    const durationSeconds = roundTime(cues[cues.length - 1].end - offset);
    return {
      cues,
      cueCount: cues.length,
      durationSeconds,
      startOffsetSeconds: roundTime(offset),
      style: renderStyle,
      timingSource: "stt",
      license: CAPTION_TIMING_LICENSE.license,
      srt: formatSrt(cues),
    };
  }

  // Path 2: split script and distribute timings proportionally across audio length.
  const spoken = cleanCaptionText(text ?? spokenScript);
  const chunks = splitCaptionChunks(spoken, { maxCharsPerLine, maxLines, maxWordsPerCue });
  const wordsCount = spoken.split(/\s+/).filter(Boolean).length;
  const realAudio = Number(audioDurationSeconds);
  const fallbackTotal = Number(totalSeconds ?? spokenScript?.estimatedSeconds);
  const hasRealAudio = Number.isFinite(realAudio) && realAudio > 0.2;
  const duration = hasRealAudio
    ? realAudio
    : Number.isFinite(fallbackTotal) && fallbackTotal > 0.2
      ? fallbackTotal
      : Math.max(1.5, wordsCount / WORDS_PER_SECOND);

  const timingSource = hasRealAudio ? "audio-length" : "estimated";

  // Weight each chunk by spoken character length + small punctuation pause.
  const weights = chunks.map((chunk) => {
    const chars = Math.max(4, chunk.text.replace(/\s+/g, "").length);
    const pauseBonus = /[.!?]$/.test(chunk.text) ? 4 : /[,;:—–]$/.test(chunk.text) ? 2 : 0;
    return chars + pauseBonus;
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  const cues = [];
  let cursor = offset;
  const finalEnd = offset + duration;
  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    const rawDur = (duration * weights[i]) / totalWeight;
    const end = isLast ? finalEnd : Math.min(finalEnd - 0.05, cursor + Math.max(0.2, rawDur));
    cues.push({
      index: i,
      start: roundTime(cursor),
      end: roundTime(Math.max(cursor + 0.05, end)),
      text: chunks[i].text,
      lines: chunks[i].lines,
    });
    cursor = cues[cues.length - 1].end;
  }

  return {
    cues,
    cueCount: cues.length,
    durationSeconds: roundTime(duration),
    startOffsetSeconds: roundTime(offset),
    style: renderStyle,
    timingSource,
    license: CAPTION_TIMING_LICENSE.license,
    srt: formatSrt(cues),
  };
}

module.exports = {
  CAPTION_TIMING_LICENSE,
  DEFAULT_MAX_CHARS_PER_LINE,
  DEFAULT_MAX_LINES_PER_CUE,
  DEFAULT_MAX_WORDS_PER_CUE,
  cleanCaptionText,
  wrapCaptionLines,
  splitCaptionChunks,
  resolveCaptionRenderStyle,
  formatSrtTimestamp,
  formatSrt,
  writeSrtFile,
  buildTimedCaptions,
};
