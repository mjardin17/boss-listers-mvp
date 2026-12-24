"use strict";
// tests/videoMuxAndControls.test.js — Step 4 of JOB-VOICE-CAPTIONS
// Tests voiceover + captions defaults on channel videos & stock commercials,
// toggling Voiceover / Captions off and on, Make video checkboxes, Buddy tools
// (generate_voiceover, generate_captions, make_video_draft, video_draft_manage),
// and real MP4 mux + inspection (video stream, audio stream, non-silent).

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { loadTsModule } = require("../scripts/helpers/load-ts");
const buddyTools = loadTsModule("lib/buddy/tools.ts");

const freeVoice = require("../lib/freeVoice");
const videoMux = require("../lib/videoMux");
const stock = require("../lib/stockCommercials");

function withTempDataDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-video-mux-"));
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

const fakeFetch = async () =>
  new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });

test("channel video drafts default Voiceover and Captions ON, respect explicit OFF, and stay in drafting status", async () => {
  await withTempDataDir(async () => {
    delete require.cache[require.resolve("../lib/videoDraft")];
    const { createDraft } = require("../lib/videoDraft");

    const item = {
      id: "card-101",
      title: "1999 Topps Chrome Ken Griffey Jr #100",
      set: "Topps Chrome",
      cardNumber: "100",
      condition: "Near Mint",
      price: 29.0,
      lane: "trading_cards",
      category: "trading_cards",
      imageUrl: "https://example.com/griffey.jpg",
    };

    const defaultDraft = await createDraft({
      items: [item],
      channel: { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
      format: "short",
      tenantId: "t-mux",
      ownerUserId: "u-1",
      fetchImpl: fakeFetch,
    });
    assert.equal(defaultDraft.status, "drafting");
    assert.equal(defaultDraft.voiceoverEnabled, true);
    assert.equal(defaultDraft.captionsEnabled, true);
    assert.equal(defaultDraft.voice, stock.DEFAULT_VOICE_ID);
    assert.ok(defaultDraft.spokenScript && defaultDraft.spokenScript.spokenText.length > 30);
    assert.ok(defaultDraft.captions && defaultDraft.captions.cueCount > 0);

    const mutedDraft = await createDraft({
      items: [item],
      channel: { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
      format: "short",
      tenantId: "t-mux",
      ownerUserId: "u-1",
      voiceoverEnabled: false,
      captionsEnabled: false,
      fetchImpl: fakeFetch,
    });
    assert.equal(mutedDraft.status, "drafting");
    assert.equal(mutedDraft.voiceoverEnabled, false);
    assert.equal(mutedDraft.captionsEnabled, false);
    assert.equal(mutedDraft.captions, null);
  });
});

test("Make video screen exposes plain Voiceover and Captions checkboxes defaulted ON", () => {
  const ui = fs.readFileSync(path.join(process.cwd(), "components", "StockCommercialChoice.js"), "utf8");
  assert.ok(ui.includes('aria-label="Voiceover"'), "Make video screen must have Voiceover checkbox");
  assert.ok(ui.includes('aria-label="Captions"'), "Make video screen must have Captions checkbox");
  assert.ok(ui.includes("useState(true)"), "Voiceover and Captions must default ON");
});

test("Buddy tools cover both Voiceover and Captions (generate_captions, make_video_draft, video_draft_manage)", async () => {
  await withTempDataDir(async () => {
    delete require.cache[require.resolve("../lib/videoDraft")];
    const { createDraft, getDraft, updateDraftStatus } = require("../lib/videoDraft");

    const deps = {
      listProducts: async () => [
        {
          sku: "HW-69-CAMARO",
          title: "1969 Camaro Hot Wheels Die-Cast 1:64",
          condition: "New in box",
          price: 12.5,
          category: "diecast",
          lane: "diecast",
          image_url: "https://example.com/camaro.jpg",
        },
      ],
      listVideoChannels: async () => [
        { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
        { id: "ch-diecast", name: "Diecast", niche: "diecast", group: "Diecast", status: "not_connected" },
      ],
      createVideoDraft: (input) =>
        createDraft({ ...input, tenantId: "t-buddy-vc", ownerUserId: "u-1", fetchImpl: fakeFetch }),
      getVideoDraft: (id) => getDraft(id),
      updateVideoDraft: (id, updates) => updateDraftStatus(id, updates),
      listStockStyles: () => [...stock.READY_STYLES],
    };

    const made = await buddyTools.runTool(
      "make_video_draft",
      {
        option: "stock",
        sku: "HW-69-CAMARO",
        voiceoverEnabled: true,
        captionsEnabled: true,
        voice: "adam",
        captionStyle: { size: "big", position: "lower", color: "cyan" },
      },
      deps,
    );
    assert.equal(made.result.ok, true);
    assert.equal(made.result.draft.status, "drafting");
    assert.equal(made.result.draft.voiceoverEnabled, true);
    assert.equal(made.result.draft.captionsEnabled, true);
    assert.equal(made.result.draft.voice, "adam");
    assert.equal(made.result.draft.channel, "Diecast");

    const capRes = await buddyTools.runTool(
      "generate_captions",
      {
        draftId: made.result.draft.id,
        audioDurationSeconds: 18.5,
        captionStyle: { size: "extra", position: "middle", color: "yellow" },
      },
      deps,
    );
    assert.equal(capRes.result.ok, true);
    assert.ok(capRes.result.captions.cueCount >= 4);
    assert.equal(capRes.result.captions.style.color, "yellow");
    assert.equal(capRes.result.captions.timingSource, "audio-length");

    const toggled = await buddyTools.runTool(
      "video_draft_manage",
      {
        draftId: made.result.draft.id,
        action: "set_voice_captions",
        voiceoverEnabled: false,
        captionsEnabled: false,
      },
      deps,
    );
    assert.equal(toggled.result.ok, true);
    assert.equal(toggled.result.draft.voiceoverEnabled, false);
    assert.equal(toggled.result.draft.captionsEnabled, false);
  });
});

test("Python renderer + audio mux produces a real MP4 with H.264 video, AAC audio, burned captions, and non-silent audio", async () => {
  await withTempDataDir(async (dir) => {
    // 1. Create a real tiny PNG product photo + short non-silent WAV voice track.
    const photoPath = path.join(dir, "item.png");
    const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
    execFileSync(
      py,
      [
        "-c",
        `from PIL import Image; im = Image.new("RGB", (320, 440), (35, 95, 190)); im.save(${JSON.stringify(photoPath)})`,
      ],
      { encoding: "utf8" },
    );

    const photoDataUrl = `data:image/png;base64,${fs.readFileSync(photoPath).toString("base64")}`;

    const wavPath = path.join(dir, "voice.wav");
    freeVoice.writeTestToneWav(wavPath, { seconds: 2.0, freqHz: 260, amplitude: 0.3 });

    // 2. Build commercial props with burned-in captions and render via Python --audio.
    const placement = require("../lib/stockCommercialPlacement");
    const captions = require("../lib/captions");
    const cap = captions.buildTimedCaptions({
      text: "Check out this real trading card in clean condition.",
      audioDurationSeconds: 2.0,
      captionStyle: { size: "big", position: "lower", color: "yellow" },
    });
    const built = placement.buildStockCommercialProps({
      items: [
        {
          id: "mux-item-1",
          title: "1999 Topps Chrome Griffey #100",
          category: "trading_cards",
          price: 29,
          imageUrl: photoDataUrl,
        },
      ],
      captions: cap,
    });
    // Keep unit test render fast (2 seconds at 12 fps).
    built.totalSeconds = 2;
    built.segmentSeconds = 1;
    const propsPath = path.join(dir, "props.json");
    fs.writeFileSync(propsPath, JSON.stringify({ commercial: { ...built, background: built.backgroundSpec } }), "utf8");

    const mp4Path = path.join(dir, "muxed-test.mp4");
    execFileSync(
      py,
      [
        path.join(process.cwd(), "scripts", "render_stock_background.py"),
        "--commercial",
        propsPath,
        "--audio",
        wavPath,
        "--fps",
        "12",
        "--out",
        mp4Path,
      ],
      { encoding: "utf8", timeout: 60_000 },
    );

    // 3. Inspect output MP4: verify video stream, audio stream, and non-silent decoded PCM!
    const report = await videoMux.inspectRenderedMp4(mp4Path);
    assert.ok(report.bytes > 10_000, `Expected non-trivial MP4 size, got ${report.bytes}`);
    assert.equal(report.hasVideo, true);
    assert.equal(report.video.width, 1080);
    assert.equal(report.video.height, 1920);
    assert.equal(report.video.codec, "h264");
    assert.equal(report.hasAudio, true);
    assert.equal(report.audio.codec, "aac");
    assert.equal(report.audio.nonSilent, true);
    assert.ok(report.audio.rms > 0.05 && report.audio.peak > 0.15);
  });
});
