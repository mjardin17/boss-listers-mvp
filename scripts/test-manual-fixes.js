const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { planPostEverything, PLATFORM_FOR } = require("../lib/postEverythingPlan");
const { isAnalyzeDryRun } = require("../lib/analyzeDryRun");
const { loadTsModule } = require("./helpers/load-ts");

test("a post-everything dry run does not host a photo or write inventory", () => {
  assert.deepEqual(planPostEverything({}), { live: false, hostPhoto: false, writeInventory: false });
  assert.deepEqual(planPostEverything({ confirmLive: "yes" }), { live: false, hostPhoto: false, writeInventory: false });
  assert.deepEqual(planPostEverything({ confirmLive: "PUBLISH_LIVE" }), { live: true, hostPhoto: true, writeInventory: true });
  // The posting logic now lives in the shared core (lib/postEverything.js); the route is a thin wrapper.
  const src = fs.readFileSync(path.join(__dirname, "../lib/postEverything.js"), "utf8");
  assert.match(src, /plan\.hostPhoto/);
  assert.match(src, /plan\.writeInventory/);
  assert.match(src, /if \(plan\.writeInventory\)/);
});

test("every selling channel has a dry-run platform id", () => {
  for (const id of ["ebay", "whatnot", "facebook", "instagram", "etsy", "shopify", "bonanza", "amazon", "tiktok", "woocommerce"]) {
    assert.equal(typeof PLATFORM_FOR[id], "string", id);
  }
});

test("every channel dry run stays off the network", async () => {
  const { MultiPlatformPoster } = require("../lib/multiPlatformPoster");
  const poster = new MultiPlatformPoster();
  let calls = 0;
  const original = global.fetch;
  global.fetch = async () => {
    calls += 1;
    throw new Error("dry run must not fetch");
  };
  const channels = ["ebay", "whatnot", "facebook", "instagram", "etsy", "shopify", "bonanza", "amazon", "tiktok", "woocommerce"];
  try {
    const out = await poster.postToAllPlatforms(
      "t1",
      { sku: "S", title: "Preview card", price: 4, description: "d", image_url: "https://example.test/preview.jpg" },
      channels,
    );
    for (const id of channels) {
      assert.equal(out[id].success, false, id);
      assert.equal(out[id].dryRun, true, id);
    }
    assert.equal(calls, 0);
  } finally {
    global.fetch = original;
  }
});

test("capture dryRun flag is only the explicit preview values", () => {
  assert.equal(isAnalyzeDryRun("true"), true);
  assert.equal(isAnalyzeDryRun("1"), true);
  assert.equal(isAnalyzeDryRun("yes"), true);
  assert.equal(isAnalyzeDryRun(""), false);
  assert.equal(isAnalyzeDryRun("false"), false);
  const src = fs.readFileSync(path.join(__dirname, "../lib/analyzeService.js"), "utf8");
  assert.match(src, /!dryRun && shouldGenerate && outputs\.length/);
  assert.match(src, /!dryRun && shouldGenerate && primaryDraft/);
});

test("capture vision uses the local model when OpenAI is not configured", async () => {
  const saved = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  };
  process.env.OPENAI_API_KEY = "";
  process.env.ANTHROPIC_API_KEY = "";
  const file = path.join(os.tmpdir(), `bl-vision-${process.pid}.jpg`);
  fs.writeFileSync(file, Buffer.from("not-a-real-image"));
  const { analyzeProductImages } = require("../lib/openaiVision");
  try {
    const result = await analyzeProductImages({
      images: [{ fullpath: file, mimetype: "image/jpeg" }],
      localRuntime: {
        probeOllama: async () => ({ reachable: true, models: [{ name: "qwen2.5vl:3b" }], visionModel: "qwen2.5vl:3b" }),
        pickVisionModel: () => "qwen2.5vl:3b",
        readFile: () => Buffer.from("img"),
        chatOllama: async ({ model, imageBase64 }) => {
          assert.equal(model, "qwen2.5vl:3b");
          assert.ok(imageBase64);
          return JSON.stringify({
            itemTitle: "Vintage baseball card",
            productName: "Vintage baseball card",
            brand: "Topps",
            category: "Sports cards",
            confidence: 0.8,
            summary: "A card",
            ocrText: ["Topps"],
          });
        },
      },
    });
    assert.equal(result.itemTitle, "Vintage baseball card");
    assert.equal(result.brand, "Topps");
    assert.equal(result.__visionMeta.provider, "local");
    assert.equal(result.__visionMeta.model, "qwen2.5vl:3b");
  } finally {
    fs.rmSync(file, { force: true });
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("keyword research returns ideas for a normal seed", () => {
  const { generateKeywordMetrics } = loadTsModule("lib/youtube-keywords/scoring.ts");
  const rows = generateKeywordMetrics("vintage baseball cards");
  assert.ok(rows.length >= 10);
  assert.equal(rows[0].seedKeyword, "vintage baseball cards");
  assert.ok(rows.every((row) => row.relatedKeyword && row.magicScore >= 1));
});

test("instagram is listed and a missing token does not call Graph", async () => {
  const saved = {
    IG_ACCESS_TOKEN: process.env.IG_ACCESS_TOKEN,
    INSTAGRAM_ACCESS_TOKEN: process.env.INSTAGRAM_ACCESS_TOKEN,
  };
  delete process.env.IG_ACCESS_TOKEN;
  delete process.env.INSTAGRAM_ACCESS_TOKEN;
  const { CHANNELS } = require("../lib/channels/registry");
  const { InstagramConnector } = require("../lib/channels/apiConnectors");
  assert.ok(CHANNELS.some((channel) => channel.id === "instagram" && channel.label === "Instagram"));
  let calls = 0;
  const original = global.fetch;
  global.fetch = async () => {
    calls += 1;
    throw new Error("should not fetch");
  };
  try {
    const status = await new InstagramConnector().testConnection();
    assert.equal(status.status, "not_connected");
    assert.equal(calls, 0);
  } finally {
    global.fetch = original;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("instagram live check uses the bearer token and reports the username", async () => {
  const saved = process.env.IG_ACCESS_TOKEN;
  process.env.IG_ACCESS_TOKEN = "test-token";
  delete process.env.INSTAGRAM_ACCESS_TOKEN;
  const { InstagramConnector } = require("../lib/channels/apiConnectors");
  const original = global.fetch;
  const seen = [];
  global.fetch = async (url, init) => {
    seen.push({ url: String(url), auth: init && init.headers && init.headers.Authorization });
    if (String(url).includes("/media")) {
      return { ok: true, json: async () => ({ data: [{ id: "1" }, { id: "2" }] }) };
    }
    return { ok: true, json: async () => ({ id: "9", username: "example_shop" }) };
  };
  try {
    const status = await new InstagramConnector().testConnection();
    assert.equal(status.status, "connected");
    assert.match(status.detail, /@example_shop/);
    assert.equal(seen.length, 1, "status check makes one small profile read");
    assert.match(seen[0].url, /\/me\?fields=username,id/);
    assert.ok(seen.every((call) => call.auth === "Bearer test-token"));
    assert.ok(seen.every((call) => !call.url.includes("test-token")));
  } finally {
    global.fetch = original;
    if (saved === undefined) delete process.env.IG_ACCESS_TOKEN;
    else process.env.IG_ACCESS_TOKEN = saved;
  }
});
