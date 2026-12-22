const assert = require("node:assert/strict");
const { test } = require("node:test");
const v7 = require("../lib/commercialV7");
const s = require("../lib/commercialSiteScripts");

const product = { title: "Fixture mug", price: "12", description: "Blue glaze, fixture only" };
const geminiReply = (beats) => async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ beats }) }] } }] }) });

test("every site has its own fallback script with a truthful price beat", () => {
  const voices = new Set();
  for (const site of v7.PRESETS) {
    const out = s.fallbackSiteScript(product, site);
    assert.equal(out.beats.length, 4);
    assert.equal(out.beats[2].voice, "Seller-set price: $12.00.");
    assert.ok(out.beats.every((b) => b.headline && b.voice));
    assert.ok(v7.complianceCheck(out.beats.map((b) => b.voice).join(" ")).ok, site);
    voices.add(out.beats[0].voice);
  }
  assert.ok(voices.size >= 6, "sites should not all sound the same");
  assert.equal(s.fallbackSiteScript({ title: "No price" }, "x").beats[2].voice, "Price not set.");
  assert.throws(() => s.fallbackSiteScript(product, "myspace"), /Unknown platform preset/);
});

test("prompt is tailored per site and forbids invented claims and prices", () => {
  const tiktok = s.siteScriptPrompt(product, "tiktok");
  const linkedin = s.siteScriptPrompt(product, "linkedin");
  assert.notEqual(tiktok, linkedin);
  assert.match(tiktok, /TikTok/);
  assert.match(linkedin, /professional/i);
  assert.match(tiktok, /Never invent/);
  assert.match(tiktok, /Do not mention price/);
});

test("Gemini script is used when valid; the price beat stays the seller's own", async () => {
  let seen;
  const out = await s.writeSiteScript(product, "tiktok", {
    apiKey: "test-key",
    fetch: async (url, init) => { seen = { url, init }; return geminiReply([{ headline: "Stop scrolling", voice: "Stop scrolling, look at this mug." }, { headline: "Blue glaze", voice: "That blue glaze up close." }, { headline: "Tap the listing", voice: "Tap the listing to see more." }])(); },
  });
  assert.match(seen.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/.+:generateContent$/);
  assert.equal(seen.init.headers["x-goog-api-key"], "test-key");
  assert.equal(out.generatedBy, "gemini");
  assert.equal(out.beats.length, 4);
  assert.equal(out.beats[0].headline, "Stop scrolling");
  assert.equal(out.beats[2].voice, "Seller-set price: $12.00.");
});

test("bad, hyped or priced Gemini output falls back to the local script", async () => {
  const cases = [
    geminiReply([{ headline: "a", voice: "b" }]),
    geminiReply([{ headline: "Best-selling mug", voice: "Guaranteed to amaze." }, { headline: "x", voice: "y" }, { headline: "z", voice: "w" }]),
    geminiReply([{ headline: "Only $5", voice: "Just $5 today." }, { headline: "x", voice: "y" }, { headline: "z", voice: "w" }]),
    async () => ({ ok: false, status: 429 }),
    async () => { throw new Error("network down"); },
  ];
  for (const fetch of cases) {
    const out = await s.writeSiteScript(product, "reels", { apiKey: "k", fetch });
    assert.equal(out.generatedBy, "local-template");
    assert.match(out.note, /Gemini unavailable/);
  }
  const noKey = await s.writeSiteScript(product, "reels", { apiKey: "", fetch: async () => { throw new Error("should not call"); } });
  assert.equal(noKey.generatedBy, "local-template");
});

test("renderer accepts a per-site script file", () => {
  const py = require("node:fs").readFileSync(require("node:path").join(__dirname, "quick_commercial.py"), "utf8");
  assert.match(py, /--script-json/);
  assert.match(py, /price voice is never AI-written/);
  const { renderSiteWithScript } = require("./commercial");
  assert.equal(typeof renderSiteWithScript, "function");
});

test("voice lines are trimmed to fit each site's scene length", async () => {
  assert.equal(s.fitWords("one two three four five six seven, eight", 6), "one two three four five six.");
  assert.ok(s.voiceWords("tiktok") < s.voiceWords("youtube"));
  const long = "word ".repeat(40).trim();
  const out = await s.writeSiteScript(product, "tiktok", { apiKey: "k", fetch: geminiReply([{ headline: "Hook", voice: long }, { headline: "Detail", voice: long }, { headline: "Close", voice: long }]) });
  for (const i of [0, 1, 3]) assert.ok(out.beats[i].voice.split(" ").length <= s.voiceWords("tiktok"));
  for (const site of v7.PRESETS) {
    for (const b of s.fallbackSiteScript(product, site).beats) assert.ok(b.voice.split(" ").length <= Math.max(s.voiceWords(site), 6), site);
  }
});

test("too-long Gemini lines trigger one retry asking for shorter lines", async () => {
  const long = "word ".repeat(40).trim();
  const prompts = [];
  let call = 0;
  const fetch = async (url, init) => {
    prompts.push(JSON.parse(init.body).contents[0].parts[0].text);
    call++;
    const beats = call === 1 ? [{ headline: "H", voice: long }, { headline: "D", voice: "Short one." }, { headline: "C", voice: "See it." }]
      : [{ headline: "H", voice: "Look at this." }, { headline: "D", voice: "Short one." }, { headline: "C", voice: "See it." }];
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ beats }) }] } }] }) };
  };
  const out = await s.writeSiteScript(product, "tiktok", { apiKey: "k", fetch });
  assert.equal(call, 2);
  assert.match(prompts[1], /too long/);
  assert.equal(out.generatedBy, "gemini");
  assert.equal(out.beats[0].voice, "Look at this.");
  assert.equal(s.fitWords("Look at this card, number 001 out of 196 total", 8), "Look at this card.");
});
