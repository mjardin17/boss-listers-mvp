"use strict";
// tests/captions.test.js — Step 3 of JOB-VOICE-CAPTIONS
// Tests timed caption chunking & audio-length alignment, optional STT segment
// alignment, SRT output, caption style (size, position, colour) saved in
// My Styles, SVG preview & Python burned-in caption rendering, Remotion prop
// wiring, Buddy tools, and Base Set 2 Charizard 4/130 blocking.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { loadTsModule } = require("../scripts/helpers/load-ts");
const buddyTools = loadTsModule("lib/buddy/tools.ts");

const stock = require("../lib/stockCommercials");
const placement = require("../lib/stockCommercialPlacement");
const captions = require("../lib/captions");
const writer = require("../lib/voiceScriptWriter");

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-captions-"));
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = path.join(dir, "data");
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      if (prev === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test("caption style catalogue validates size, position, color and persists in My Styles", async () => {
  assert.deepEqual(stock.CAPTION_SIZE_IDS, ["medium", "big", "extra"]);
  assert.deepEqual(stock.CAPTION_POSITION_IDS, ["lower", "middle", "top"]);
  assert.deepEqual(stock.CAPTION_COLOR_IDS, ["white", "yellow", "cyan"]);

  assert.deepEqual(stock.normalizeCaptionStyle({}), stock.DEFAULT_CAPTION_STYLE);
  assert.deepEqual(stock.normalizeCaptionStyle({ size: "extra", position: "middle", colour: "yellow" }), {
    size: "extra",
    position: "middle",
    color: "yellow",
  });
  assert.throws(() => stock.normalizeCaptionStyle({ size: "tiny" }), /caption size/);
  assert.throws(() => stock.normalizeCaptionStyle({ position: "sideways" }), /caption position/);
  assert.throws(() => stock.normalizeCaptionStyle({ color: "neon-purple" }), /caption color/);

  await withTempDir(async () => {
    const { saveStyle, listStyles } = require("../lib/stockStyleSettings");
    const saved = saveStyle("t-cap", {
      name: "Card Vault Yellow",
      backgroundId: "cards-holo-sweep-1",
      voice: "michael",
      captionStyle: { size: "extra", position: "lower", color: "yellow" },
    });
    assert.deepEqual(saved.captionStyle, { size: "extra", position: "lower", color: "yellow" });

    const listed = listStyles("t-cap");
    assert.equal(listed[0].name, "Card Vault Yellow");
    assert.deepEqual(listed[0].captionStyle, { size: "extra", position: "lower", color: "yellow" });

    // Legacy saved style without captionStyle stays valid and falls back to defaults.
    const legacy = saveStyle("t-cap", {
      name: "Legacy Diecast",
      backgroundId: "diecast-speed-lines-1",
    });
    assert.equal(legacy.captionStyle, undefined);
    assert.deepEqual(stock.captionStyleForStyle(legacy), stock.DEFAULT_CAPTION_STYLE);
  });
});

test("splitCaptionChunks and buildTimedCaptions produce short phone-readable monotonic cues aligned to audio length", () => {
  const script = writer.buildTemplateScript([
    {
      id: "d1",
      title: "1969 Camaro Die-Cast 1:64",
      series: "Classic Muscle",
      condition: "New in box",
      price: 14.5,
      category: "diecast",
      imageUrl: "https://example.com/camaro.jpg",
    },
  ]);

  const result = captions.buildTimedCaptions({
    spokenScript: script,
    audioDurationSeconds: 22.4,
    captionStyle: { size: "big", position: "lower", color: "yellow" },
  });

  assert.equal(result.timingSource, "audio-length");
  assert.equal(result.durationSeconds, 22.4);
  assert.ok(result.cues.length >= 6, `Expected multiple cues, got ${result.cues.length}`);
  assert.equal(result.style.fontSize, 64);
  assert.equal(result.style.yCenter, 1320);
  assert.equal(result.style.fill, "#ffe44d");

  let prevEnd = 0;
  for (const cue of result.cues) {
    assert.ok(cue.start >= prevEnd - 0.001, "Cues must be non-overlapping and monotonic");
    assert.ok(cue.end > cue.start, "Each cue must have positive duration");
    assert.ok(Array.isArray(cue.lines) && cue.lines.length >= 1 && cue.lines.length <= 2, "1-2 short lines per cue");
    for (const line of cue.lines) {
      assert.ok(line.length <= 32, `Line too long for phone: "${line}"`);
    }
    prevEnd = cue.end;
  }
  assert.ok(Math.abs(result.cues[result.cues.length - 1].end - 22.4) < 0.05);
  assert.ok(result.srt.includes("00:00:00,000 -->"));
});

test("buildTimedCaptions supports optional local STT segments and writes valid SRT files", async () => {
  await withTempDir(async (dir) => {
    const res = captions.buildTimedCaptions({
      sttSegments: [
        { start: 0.0, end: 2.4, text: "Check out this real trading card." },
        { start: 2.5, end: 5.2, text: "Listed in Near Mint condition at twenty dollars." },
      ],
      captionStyle: { size: "medium", position: "top", color: "cyan" },
    });
    assert.equal(res.timingSource, "stt");
    assert.ok(res.cues.length >= 2);
    assert.equal(res.style.yCenter, 320);
    assert.equal(res.style.fill, "#7df9ff");

    const srtPath = path.join(dir, "out.srt");
    const written = captions.writeSrtFile(res.cues, srtPath);
    assert.ok(fs.existsSync(written.outPath));
    assert.ok(written.bytes > 40);
    const srtContent = fs.readFileSync(srtPath, "utf8");
    assert.ok(srtContent.replace(/\s+/g, " ").includes("Check out this real trading card."));
  });
});

test("captions hard-block Base Set 2 Charizard 4/130", () => {
  assert.throws(
    () =>
      captions.buildTimedCaptions({
        text: "Take a look at this Pokemon Base Set 2 Charizard 4/130 holo card.",
        audioDurationSeconds: 18,
      }),
    /can't be listed or posted|Base Set 2/i,
  );
  assert.throws(
    () =>
      captions.buildTimedCaptions({
        sttSegments: [{ start: 0, end: 3, text: "Base Set 2 Charizard 4/130 in great shape" }],
      }),
    /can't be listed or posted|Base Set 2/i,
  );
});

test("buildStockCommercialProps and buildPreviewSvg include burned caption layer when captions are passed", () => {
  const cap = captions.buildTimedCaptions({
    text: "Take a close look at this 2001 Bowman Chrome Ichiro card. Listed in Near Mint condition.",
    audioDurationSeconds: 9,
    captionStyle: { size: "big", position: "lower", color: "yellow" },
  });
  const props = placement.buildStockCommercialProps({
    items: [
      {
        id: "c-cap-1",
        title: "2001 Bowman Chrome Ichiro #351",
        category: "trading_cards",
        price: 40,
        imageUrl: "https://example.com/card.jpg",
      },
    ],
    captions: cap,
  });
  assert.ok(props.captions && props.captions.cues.length > 0);
  const svg = placement.buildPreviewSvg(props);
  assert.ok(svg.includes('data-layer="captions"'));
  assert.ok(svg.includes("#ffe44d"));
});

test("Python video renderer draw_captions burns readable high-contrast pixels onto the frame", () => {
  const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const script = `
import json, sys
import numpy as np
from PIL import Image
sys.path.insert(0, "scripts")
import render_stock_background as rsb

base = Image.new("RGBA", (rsb.W, rsb.H), (20, 20, 40, 255))
no_cap = base.copy()
with_cap = base.copy()
captions = {
  "cues": [
    {"start": 0.0, "end": 2.0, "text": "Clean 1969 Camaro", "lines": ["Clean 1969 Camaro"]}
  ],
  "style": {"fontSize": 64, "yCenter": 1320, "fill": "#ffe44d", "stroke": "#000000"}
}
rsb.draw_captions(no_cap, captions, 3.5)
rsb.draw_captions(with_cap, captions, 0.8)

diff_inactive = int(np.abs(np.asarray(no_cap, dtype=np.int16) - np.asarray(base, dtype=np.int16)).sum())
arr_active = np.asarray(with_cap, dtype=np.int16)
arr_base = np.asarray(base, dtype=np.int16)
diff_active = int(np.abs(arr_active - arr_base).sum())
# Check bright yellow caption pixels exist near y=1320
band = arr_active[1240:1400, 120:960, :3]
yellow_pixels = int(((band[:, :, 0] > 200) & (band[:, :, 1] > 180) & (band[:, :, 2] < 130)).sum())
print(json.dumps({"diff_inactive": diff_inactive, "diff_active": diff_active, "yellow_pixels": yellow_pixels}))
`;
  const stdout = execFileSync(py, ["-c", script], { encoding: "utf8" });
  const result = JSON.parse(stdout.trim());
  assert.equal(result.diff_inactive, 0, "No pixels should change outside a caption cue window");
  assert.ok(result.diff_active > 500_000, "Caption box and text must visibly render onto frame");
  assert.ok(result.yellow_pixels > 1500, `Expected bright yellow caption text pixels, got ${result.yellow_pixels}`);
});

test("Buddy stock_commercial_options and stock_commercial_styles expose and persist captionStyle", async () => {
  const savedStyles = [];
  const deps = {
    listProducts: async () => [],
    listStockStyles: () => [...savedStyles, ...stock.READY_STYLES],
    saveStockStyle: (style) => {
      const entry = { id: `st-${savedStyles.length + 1}`, ...style };
      savedStyles.unshift(entry);
      return entry;
    },
    deleteStockStyle: () => true,
  };

  const opts = await buddyTools.runTool("stock_commercial_options", {}, deps);
  assert.ok(Array.isArray(opts.result.captionSizes) && opts.result.captionSizes.length === 3);
  assert.ok(Array.isArray(opts.result.captionPositions) && opts.result.captionPositions.length === 3);
  assert.ok(Array.isArray(opts.result.captionColors) && opts.result.captionColors.length === 3);
  assert.deepEqual(opts.result.defaultCaptionStyle, stock.DEFAULT_CAPTION_STYLE);

  const saved = await buddyTools.runTool(
    "stock_commercial_styles",
    {
      action: "save",
      name: "Diecast Cyan Captions",
      backgroundId: "diecast-speed-lines-1",
      voice: "adam",
      captionStyle: { size: "extra", position: "middle", color: "cyan" },
    },
    deps,
  );
  assert.equal(saved.result.ok, true);
  assert.deepEqual(saved.result.style.captionStyle, { size: "extra", position: "middle", color: "cyan" });
});
