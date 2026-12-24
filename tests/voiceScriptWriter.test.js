"use strict";
// tests/voiceScriptWriter.test.js — Step 1 of JOB-VOICE-CAPTIONS
// Tests the 15-45s spoken script writer with fake models, the real
// lib/assistant/providerRouter.ts (HTTP faked), plain template fallback,
// truth/no-invented-claims checks, roundups, hook variants, videoDraft
// integration, Buddy tool wiring, and the Base Set 2 Charizard 4/130 block.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadTsModule } = require("../scripts/helpers/load-ts");
const { generateText: realRouterGenerateText } = loadTsModule("lib/assistant/providerRouter.ts");
const buddyTools = loadTsModule("lib/buddy/tools.ts");

const writer = require("../lib/voiceScriptWriter");

const REAL_CARD = {
  id: "card-101",
  sku: "CARD-101",
  title: "1999 Topps Chrome Ken Griffey Jr. #100",
  set: "Topps Chrome",
  cardNumber: "100",
  year: 1999,
  condition: "Near Mint",
  price: 24.5,
  priceMedian: 26,
  priceSource: "eBay sold",
  category: "trading_cards",
  frontImage: "https://example.com/griffey-front.jpg",
  backImage: "https://example.com/griffey-back.jpg",
};

const REAL_DIECAST_ROUNDUP = [
  {
    id: "dc-1",
    sku: "DC-1",
    title: "1969 Camaro SS Die-Cast 1:64",
    series: "Muscle Mania",
    condition: "Sealed",
    price: 9.99,
    category: "diecast",
    imageUrl: "https://example.com/camaro.jpg",
  },
  {
    id: "dc-2",
    sku: "DC-2",
    title: "1970 Dodge Charger R/T 1:64",
    series: "Street Beasts",
    condition: "Carded",
    price: 11.5,
    category: "diecast",
    imageUrl: "https://example.com/charger.jpg",
  },
  {
    id: "dc-3",
    sku: "DC-3",
    title: "1995 Mazda RX-7 1:64",
    series: "J-Imports",
    condition: "Loose",
    category: "diecast",
    imageUrl: "https://example.com/rx7.jpg",
  },
];

const NO_PRICE_CARD = {
  id: "card-noprice",
  title: "2023 Bowman Chrome Prospect #42",
  set: "Bowman Chrome",
  cardNumber: "42",
  condition: "Excellent",
  category: "trading_cards",
  imageUrl: "https://example.com/bowman.jpg",
};

const BLOCKED_CHARIZARD = {
  id: "blocked-zard",
  sku: "ZARD-4-130",
  title: "Pokemon Charizard Base Set 2 Holo 4/130",
  set: "Base Set 2",
  cardNumber: "4/130",
  condition: "Lightly Played",
  price: 199.99,
  category: "trading_cards",
  imageUrl: "https://example.com/card.jpg",
};

function makeFakeModelPayload({ hook, factsLines, closing, hookVariants }) {
  return JSON.stringify({
    hook,
    hookVariants: hookVariants || [
      hook,
      "Here is a closer look at this item straight from our desk.",
      "Let's walk through the real details on this piece today.",
    ],
    factsLines,
    closing,
  });
}

test("fake model via real providerRouter.ts writes a 15-45s spoken script using freeOnly + allowPaid:false", async () => {
  const seenUrls = [];
  const validJson = makeFakeModelPayload({
    hook: "Take a closer look at this 1999 Topps Chrome Ken Griffey Jr. number 100 card on the desk today.",
    factsLines: [
      "This real card from 1999 Topps Chrome is in Near Mint condition and is currently listed at $24.50.",
      "Recent eBay sold comps sit around $26 as a reference only, and we included two real front and back photos.",
    ],
    closing: "Check the listing link below to inspect the real photos and full details.",
  });

  const fakeFetch = async (url) => {
    seenUrls.push(url);
    if (url.endsWith("/api/tags")) {
      return { ok: true, status: 200, json: async () => ({ models: [{ name: "qwen2.5:7b" }] }), text: async () => "" };
    }
    if (url.endsWith("/api/chat")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ message: { content: validJson } }),
        text: async () => validJson,
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const script = await writer.writeSpokenScript({
    item: REAL_CARD,
    channel: { name: "Cards", niche: "cards" },
    generateText: realRouterGenerateText,
    providerOptions: {
      env: { OLLAMA_BASE_URL: "http://127.0.0.1:11434", OPENAI_API_KEY: "should-never-be-called" },
      fetchImpl: fakeFetch,
    },
  });

  assert.equal(script.mode, "single");
  assert.equal(script.generatedBy, "provider:local");
  assert.equal(script.provider, "local");
  assert.equal(script.model, "qwen2.5:7b");
  assert.equal(script.fallbackReason, null);
  assert.ok(script.estimatedSeconds >= 15 && script.estimatedSeconds <= 45, `duration ${script.estimatedSeconds}s`);
  assert.equal(script.lines[0], script.hook);
  assert.equal(script.lines[script.lines.length - 1], script.closing);
  assert.equal(script.hookVariants.length, 3);
  assert.ok(script.spokenText.includes("$24.50"));
  assert.ok(!seenUrls.some((u) => u.includes("openai.com")), "paid providers must never be called");
});

test("falls back to plain 15-45s template when no free model answers (never uses paid providers)", async () => {
  const seenUrls = [];
  const deadFetch = async (url) => {
    seenUrls.push(url);
    return { ok: false, status: 503, json: async () => ({}), text: async () => "unavailable" };
  };

  const script = await writer.writeSpokenScript({
    item: REAL_CARD,
    channel: { name: "Cards", niche: "cards" },
    generateText: realRouterGenerateText,
    providerOptions: {
      env: { OPENAI_API_KEY: "sk-paid", ANTHROPIC_API_KEY: "ant-paid", DEEPSEEK_API_KEY: "ds-paid" },
      fetchImpl: deadFetch,
    },
  });

  assert.equal(script.generatedBy, "local-template");
  assert.equal(script.provider, null);
  assert.ok(script.fallbackReason);
  assert.ok(script.estimatedSeconds >= 15 && script.estimatedSeconds <= 45, `duration ${script.estimatedSeconds}s`);
  assert.ok(script.hook.includes("Ken Griffey Jr."));
  assert.ok(script.spokenText.includes("Near Mint"));
  assert.ok(script.spokenText.includes("$24.50"));
  assert.ok(script.closing.toLowerCase().includes("listing link"));
  assert.equal(script.hookVariants.length, 3);
  assert.ok(!seenUrls.some((u) => /openai|anthropic|deepseek/.test(u)), "paid endpoints must never be contacted");
});

test("roundup script covers multiple real items within 15-45 seconds (model and template)", async () => {
  // Template fallback path
  const tpl = await writer.writeSpokenScript({
    items: REAL_DIECAST_ROUNDUP,
    channel: { name: "Diecast", niche: "diecast" },
    generateText: async () => {
      throw new Error("no model online");
    },
  });

  assert.equal(tpl.mode, "roundup");
  assert.equal(tpl.generatedBy, "local-template");
  assert.ok(tpl.estimatedSeconds >= 15 && tpl.estimatedSeconds <= 45, `roundup duration ${tpl.estimatedSeconds}s`);
  assert.ok(tpl.spokenText.includes("1969 Camaro SS"));
  assert.ok(tpl.spokenText.includes("1970 Dodge Charger"));
  assert.ok(tpl.spokenText.includes("1995 Mazda RX-7"));
  assert.ok(tpl.spokenText.includes("$9.99"));
  assert.ok(tpl.spokenText.includes("$11.50"));
  assert.equal(tpl.factsUsed.length, 3);

  // Hook variant switching (Upgrade 1)
  const alt = writer.selectHookVariant(tpl, 1);
  assert.equal(alt.hook, tpl.hookVariants[1]);
  assert.equal(alt.lines[0], tpl.hookVariants[1]);
  assert.notEqual(alt.hook, tpl.hook);
  assert.ok(alt.estimatedSeconds >= 15 && alt.estimatedSeconds <= 45);
});

test("rejects hallucinated prices, rarity, sales counts, or bad duration from a fake model and falls back cleanly", async () => {
  const cases = [
    {
      name: "invented price when item has no price",
      item: NO_PRICE_CARD,
      payload: makeFakeModelPayload({
        hook: "Look at this 2023 Bowman Chrome Prospect number 42 card we pulled today for the channel.",
        factsLines: [
          "This card from Bowman Chrome is in Excellent condition and sells for $49.99 right now.",
          "Check out the real photo we took straight from the desk before it goes into the store.",
        ],
        closing: "Check the listing link below for full photos and details.",
      }),
    },
    {
      name: "invented rarity claim",
      item: NO_PRICE_CARD,
      payload: makeFakeModelPayload({
        hook: "Look at this ultra rare 2023 Bowman Chrome Prospect number 42 card we pulled today.",
        factsLines: [
          "This card from Bowman Chrome is in Excellent condition and is a true holy grail for collectors.",
          "Check out the real photo we took straight from the desk before it goes into the store.",
        ],
        closing: "Check the listing link below for full photos and details.",
      }),
    },
    {
      name: "invented sales count",
      item: NO_PRICE_CARD,
      payload: makeFakeModelPayload({
        hook: "Look at this 2023 Bowman Chrome Prospect number 42 card we have on the desk today.",
        factsLines: [
          "This Bowman Chrome card is in Excellent condition and over 250 sold this week already.",
          "Every photo shown here is of the exact real card in hand with no stock stand-ins.",
        ],
        closing: "Check the listing link below for full photos and details.",
      }),
    },
    {
      name: "wrong invented price ($999 instead of $24.50)",
      item: REAL_CARD,
      payload: makeFakeModelPayload({
        hook: "Take a look at this 1999 Topps Chrome Ken Griffey Jr. number 100 card on the desk today.",
        factsLines: [
          "This card from 1999 Topps Chrome is in Near Mint condition and is listed for $999.00.",
          "We photographed the exact front and back so you can inspect the card before buying.",
        ],
        closing: "Check the listing link below for full photos and details.",
      }),
    },
    {
      name: "too short (under 15 seconds)",
      item: NO_PRICE_CARD,
      payload: makeFakeModelPayload({
        hook: "Quick card look.",
        factsLines: ["2023 Bowman Chrome Prospect number 42, Excellent."],
        closing: "See the listing.",
      }),
    },
  ];

  for (const tc of cases) {
    const fakeModel = async (_req, opts) => {
      opts.validateText?.(tc.payload);
      return { provider: "gemini", model: "fake-model", text: tc.payload };
    };
    const res = await writer.writeSpokenScript({
      item: tc.item,
      generateText: fakeModel,
    });
    assert.equal(res.generatedBy, "local-template", `${tc.name} must fall back to template`);
    assert.ok(res.fallbackReason, `${tc.name} records fallbackReason`);
    assert.ok(res.estimatedSeconds >= 15 && res.estimatedSeconds <= 45, `${tc.name} duration ${res.estimatedSeconds}s`);
    if (tc.item === NO_PRICE_CARD) {
      assert.equal(writer.extractMentionedDollarAmounts(res.spokenText).length, 0, `${tc.name} must make zero price claims`);
    }
  }
});

test("sold-comps number is only included when a real sold source returned it (Upgrade 3)", async () => {
  const unverifiedComp = {
    id: "unverified-1",
    title: "2022 Prizm Basketball Base #15",
    set: "Prizm",
    cardNumber: "15",
    condition: "Near Mint",
    priceMedian: 18.0,
    priceSource: "guess", // not a real sold source
    category: "trading_cards",
    imageUrl: "https://example.com/prizm.jpg",
  };
  const noSourceComp = {
    ...unverifiedComp,
    id: "nosource-1",
    priceSource: "",
  };
  const verifiedComp = {
    ...unverifiedComp,
    id: "verified-1",
    priceSource: "eBay sold",
  };

  const s1 = writer.buildTemplateScript([unverifiedComp]);
  const s2 = writer.buildTemplateScript([noSourceComp]);
  const s3 = writer.buildTemplateScript([verifiedComp]);

  assert.equal(writer.extractMentionedDollarAmounts(s1.spokenText).length, 0);
  assert.equal(writer.extractMentionedDollarAmounts(s2.spokenText).length, 0);
  assert.deepEqual(writer.extractMentionedDollarAmounts(s3.spokenText), [18]);
  assert.ok(s3.spokenText.toLowerCase().includes("ebay sold"));
});

test("Base Set 2 Charizard 4/130 is NEVER allowed in script writer, roundups, model output, or Buddy tool", async () => {
  await assert.rejects(
    () => writer.writeSpokenScript({ item: BLOCKED_CHARIZARD }),
    (err) => err.statusCode === 403 && err.blockedRuleId === "base-set-2-charizard-4-130",
  );
  await assert.rejects(
    () => writer.writeSpokenScript({ items: [REAL_CARD, BLOCKED_CHARIZARD] }),
    (err) => err.statusCode === 403 && err.blockedRuleId === "base-set-2-charizard-4-130",
  );
  assert.throws(
    () => writer.buildTemplateScript([BLOCKED_CHARIZARD]),
    (err) => err.statusCode === 403 && err.blockedRuleId === "base-set-2-charizard-4-130",
  );

  // Even if a rogue model injects the blocked card name into output for another item, it is rejected.
  const rogueText = makeFakeModelPayload({
    hook: "Forget this card, check out a Base Set 2 Charizard 4/130 instead on our channel today.",
    factsLines: [
      "This Bowman Chrome Prospect number 42 is in Excellent condition and ready to view on the desk.",
      "Every real photo shown here comes directly from our shop camera with no stock stand-ins.",
    ],
    closing: "Check the listing link below for full photos and details.",
  });
  const rogueResult = await writer.writeSpokenScript({
    item: NO_PRICE_CARD,
    generateText: async (_req, opts) => {
      opts.validateText?.(rogueText);
      return { provider: "local", model: "rogue", text: rogueText };
    },
  });
  assert.equal(rogueResult.generatedBy, "local-template");
  assert.ok(!/charizard/i.test(rogueResult.spokenText));

  // Buddy tool blocks it too.
  const blockedRes = await buddyTools.runTool(
    "write_video_script",
    { sku: "ZARD-4-130" },
    { listProducts: async () => [BLOCKED_CHARIZARD] },
  );
  assert.match(blockedRes.result.error, /can't be listed or posted/i);
});

test("videoDraft.createDraft attaches spokenScript and Buddy write_video_script tool uses fake model", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-voice-step1-"));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = tmpDir;
  try {
    delete require.cache[require.resolve("../lib/videoDraft")];
    const { createDraft } = require("../lib/videoDraft");

    const draft = await createDraft({
      items: [REAL_CARD],
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      tenantId: "t-voice",
      ownerUserId: "u-voice",
      fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" }),
      generateText: async () => {
        throw new Error("offline in test");
      },
    });
    assert.ok(draft.spokenScript, "draft should include spokenScript");
    assert.equal(draft.spokenScript.generatedBy, "local-template");
    assert.ok(draft.spokenScript.estimatedSeconds >= 15 && draft.spokenScript.estimatedSeconds <= 45);
    assert.equal(draft.status, "drafting");
    assert.equal(draft.publishedAt, null);

    // Buddy tool write_video_script with a fake writer
    const buddyRes = await buddyTools.runTool(
      "write_video_script",
      { sku: "CARD-101", channel: "Cards" },
      {
        listProducts: async () => [REAL_CARD],
        writeSpokenScript: (input) =>
          writer.writeSpokenScript({
            ...input,
            generateText: async () => ({
              provider: "local",
              model: "fake-qwen",
              text: makeFakeModelPayload({
                hook: "Here is a close look at the 1999 Topps Chrome Ken Griffey Jr. number 100 card on our desk.",
                factsLines: [
                  "It is listed in Near Mint condition at $24.50, with recent eBay sold comps around $26 for reference.",
                  "Two real front and back photos are included so you can check the card yourself before buying.",
                ],
                closing: "Check the listing link below for full photos and details.",
              }),
            }),
          }),
      },
    );
    assert.equal(buddyRes.result.ok, true);
    assert.equal(buddyRes.result.script.provider, "local");
    assert.equal(buddyRes.result.script.model, "fake-qwen");
    assert.ok(buddyRes.result.script.estimatedSeconds >= 15 && buddyRes.result.script.estimatedSeconds <= 45);
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
