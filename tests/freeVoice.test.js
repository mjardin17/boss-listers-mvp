"use strict";
// tests/freeVoice.test.js — Step 2 of JOB-VOICE-CAPTIONS
// Tests the local free voice engine with fake speakers (Kokoro preferred,
// Windows SAPI fallback), WAV inspection (length + non-silent check),
// voice choice saved in My Styles, Buddy tool wiring, and the Base Set 2
// Charizard 4/130 block.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadTsModule } = require("../scripts/helpers/load-ts");
const buddyTools = loadTsModule("lib/buddy/tools.ts");

const stock = require("../lib/stockCommercials");
const freeVoice = require("../lib/freeVoice");
const writer = require("../lib/voiceScriptWriter");

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-free-voice-"));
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

test("voice catalogue has 3 local voices, normalizes aliases, and rejects unknown voices", () => {
  assert.deepEqual(stock.VOICE_IDS, ["michael", "bella", "adam"]);
  assert.equal(stock.normalizeVoiceId("michael"), "michael");
  assert.equal(stock.normalizeVoiceId("af_bella"), "bella");
  assert.equal(stock.normalizeVoiceId("AM_ADAM"), "adam");
  assert.equal(stock.normalizeVoiceId(""), stock.DEFAULT_VOICE_ID);
  assert.throws(() => stock.normalizeVoiceId("robot-9000"), /Pick michael, bella, adam/);
  assert.equal(freeVoice.FREE_VOICE_LICENSES.kokoro.license, "Apache-2.0");
});

test("voice choice is saved in My Styles and preserved across list/save while keeping legacy styles valid", async () => {
  await withTempDir(async () => {
    const { saveStyle, listStyles } = require("../lib/stockStyleSettings");

    const saved = saveStyle("t-voice", {
      name: "Card Vault Warm",
      backgroundId: "cards-holo-sweep-1",
      fontSize: "big",
      speed: "calm",
      voice: "bella",
    });
    assert.equal(saved.voice, "bella");

    const listed = listStyles("t-voice");
    assert.equal(listed[0].name, "Card Vault Warm");
    assert.equal(listed[0].voice, "bella");

    // Legacy style without explicit voice still saves cleanly and resolves to default voice
    const legacy = saveStyle("t-voice", {
      name: "Classic Diecast",
      backgroundId: "diecast-speed-lines-1",
    });
    assert.equal(legacy.voice, undefined);
    assert.equal(stock.voiceForStyle(legacy), stock.DEFAULT_VOICE_ID);

    assert.throws(
      () => saveStyle("t-voice", { name: "Bad Voice", backgroundId: "cards-holo-sweep-1", voice: "paid-clone" }),
      /Pick michael, bella, adam/,
    );
  });
});

test("synthesizeVoiceover uses Kokoro first (fake speaker) and verifies WAV length + non-silent audio", async () => {
  await withTempDir(async (dir) => {
    const outPath = path.join(dir, "card-drop.wav");
    const calls = [];
    const script = writer.buildTemplateScript([
      {
        id: "c1",
        title: "2001 Bowman Chrome Ichiro Suzuki #351",
        set: "Bowman Chrome",
        cardNumber: "351",
        condition: "Near Mint",
        price: 38.0,
        category: "trading_cards",
        imageUrl: "https://example.com/ichiro.jpg",
      },
    ]);

    const res = await freeVoice.synthesizeVoiceover({
      spokenScript: script,
      style: { voice: "bella", speed: "calm" },
      outPath,
      runKokoro: async ({ text, voice, speed, outPath: target }) => {
        calls.push({ engine: "kokoro", text, voice: voice.id, kokoroVoice: voice.kokoroVoice, speed });
        freeVoice.writeTestToneWav(target, { seconds: 3.5, amplitude: 0.3 });
      },
      runSapi: async () => {
        throw new Error("SAPI should not be called when Kokoro succeeds");
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.engine, "kokoro");
    assert.equal(res.license, "Apache-2.0");
    assert.equal(res.voice, "bella");
    assert.equal(res.kokoroVoice, "af_bella");
    assert.equal(res.speed, 0.92);
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.nonSilent, true);
    assert.ok(res.durationSeconds >= 3.4 && res.durationSeconds <= 3.6);
    assert.ok(res.bytes > 100_000);
    assert.ok(res.rms > 0.1 && res.peak > 0.25);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kokoroVoice, "af_bella");
  });
});

test("falls back to Windows SAPI when Kokoro fails OR produces silent audio", async () => {
  await withTempDir(async (dir) => {
    // Case 1: Kokoro unavailable -> SAPI succeeds
    const out1 = path.join(dir, "fallback-1.wav");
    const r1 = await freeVoice.synthesizeVoiceover({
      text: "Here is a clean look at this 1969 Camaro die-cast car.",
      voice: "adam",
      outPath: out1,
      runKokoro: async () => {
        throw new Error("ModuleNotFoundError: No module named kokoro");
      },
      runSapi: async ({ outPath: target, voice }) => {
        assert.equal(voice.id, "adam");
        freeVoice.writeTestToneWav(target, { seconds: 2.2, amplitude: 0.25 });
      },
    });
    assert.equal(r1.engine, "sapi");
    assert.equal(r1.fallbackUsed, true);
    assert.match(r1.fallbackReason, /No module named kokoro/);
    assert.equal(r1.nonSilent, true);
    assert.ok(r1.durationSeconds >= 2.1);

    // Case 2: Kokoro writes all-zero (silent) WAV -> rejected -> SAPI succeeds
    const out2 = path.join(dir, "fallback-2.wav");
    const r2 = await freeVoice.synthesizeVoiceover({
      text: "Check out this sealed die-cast pickup truck.",
      voice: "michael",
      outPath: out2,
      runKokoro: async ({ outPath: target }) => {
        freeVoice.writeTestToneWav(target, { seconds: 2.0, amplitude: 0 }); // completely silent!
      },
      runSapi: async ({ outPath: target }) => {
        freeVoice.writeTestToneWav(target, { seconds: 2.0, amplitude: 0.2 });
      },
    });
    assert.equal(r2.engine, "sapi");
    assert.equal(r2.fallbackUsed, true);
    assert.match(r2.fallbackReason, /silent audio/i);
    assert.equal(r2.nonSilent, true);

    // Case 3: Both fail -> clear error
    await assert.rejects(
      () =>
        freeVoice.synthesizeVoiceover({
          text: "Test script line.",
          outPath: path.join(dir, "fail.wav"),
          runKokoro: async () => {
            throw new Error("kokoro down");
          },
          runSapi: async () => {
            throw new Error("sapi down");
          },
        }),
      /Local free voiceover failed/,
    );
  });
});

test("supports optional MP3 output via ffmpeg converter and validates SAPI PowerShell script safety", async () => {
  await withTempDir(async (dir) => {
    const mp3Path = path.join(dir, "drop.mp3");
    const res = await freeVoice.synthesizeVoiceover({
      text: "Take a closer look at this trading card from our current stock.",
      outPath: mp3Path,
      runKokoro: async ({ outPath: wavPath }) => {
        freeVoice.writeTestToneWav(wavPath, { seconds: 1.8, amplitude: 0.25 });
      },
      ffmpegConvert: async (wavPath, targetMp3) => {
        assert.ok(fs.existsSync(wavPath));
        fs.writeFileSync(targetMp3, Buffer.alloc(4096, 0x42));
        return targetMp3;
      },
    });
    assert.equal(res.format, "mp3");
    assert.equal(res.outPath, mp3Path);
    assert.equal(res.bytes, 4096);
    assert.equal(res.nonSilent, true);

    const ps1 = freeVoice.buildSapiPowerShellScript();
    assert.ok(ps1.includes("BL_TTS_TEXT_FILE"), "SAPI script reads text safely from env file path");
    assert.ok(ps1.includes("System.Speech.Synthesis.SpeechSynthesizer"));
    assert.ok(ps1.includes("SAPI.SpVoice"));
  });
});

test("Base Set 2 Charizard 4/130 is blocked from voice synthesis and Buddy generate_voiceover", async () => {
  await withTempDir(async (dir) => {
    await assert.rejects(
      () =>
        freeVoice.synthesizeVoiceover({
          text: "Check out this Base Set 2 Charizard 4/130 holo card.",
          outPath: path.join(dir, "blocked.wav"),
          speaker: async () => {
            throw new Error("speaker should never run for blocked item");
          },
        }),
      (err) => err.statusCode === 403 && err.blockedRuleId === "base-set-2-charizard-4-130",
    );

    const buddyBlocked = await buddyTools.runTool(
      "generate_voiceover",
      { text: "Base Set 2 Charizard 4/130 spotlight" },
      { listProducts: async () => [] },
    );
    assert.match(buddyBlocked.result.error, /can't be listed or posted/i);
  });
});

test("Buddy tools: stock_commercial_options lists voices, stock_commercial_styles saves voice, generate_voiceover uses My Styles voice", async () => {
  await withTempDir(async (dir) => {
    const { saveStyle, listStyles, deleteStyle } = require("../lib/stockStyleSettings");
    const deps = {
      listProducts: async () => [],
      listStockStyles: () => listStyles("t-buddy"),
      saveStockStyle: (style) => saveStyle("t-buddy", style),
      deleteStockStyle: (id) => deleteStyle("t-buddy", id),
      synthesizeVoiceover: (input) =>
        freeVoice.synthesizeVoiceover({
          ...input,
          outPath: path.join(dir, "buddy-voice.wav"),
          runKokoro: async ({ outPath }) => {
            freeVoice.writeTestToneWav(outPath, { seconds: 2.5, amplitude: 0.3 });
          },
        }),
    };

    const opts = await buddyTools.runTool("stock_commercial_options", { category: "cards" }, deps);
    assert.equal(opts.result.voices.length, 3);
    assert.equal(opts.result.defaultVoice, "michael");

    const saved = await buddyTools.runTool(
      "stock_commercial_styles",
      {
        action: "save",
        name: "Card Vault Bella",
        backgroundId: "cards-sparkle-burst-1",
        fontSize: "big",
        speed: "calm",
        voice: "bella",
      },
      deps,
    );
    assert.equal(saved.result.ok, true);
    assert.equal(saved.result.style.voice, "bella");

    const vo = await buddyTools.runTool(
      "generate_voiceover",
      {
        text: "Take a closer look at this 1999 Topps Chrome baseball card.",
        styleId: saved.result.style.id,
      },
      deps,
    );
    assert.equal(vo.result.ok, true);
    assert.equal(vo.result.voiceover.voice, "bella");
    assert.equal(vo.result.voiceover.engine, "kokoro");
    assert.equal(vo.result.voiceover.nonSilent, true);
    assert.ok(vo.result.voiceover.durationSeconds >= 2.4);
  });
});
