const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");

const router = loadTsModule("lib/assistant/providerRouter.ts");
const commandRules = loadTsModule("lib/assistant/phoneCommand.ts");
const ROOT = path.join(__dirname, "..");

// Mocked Ollama rows are inline fixtures; tests never touch private stock data or a real Ollama service.
test("installed-model discovery is server-side, returns only names, and uses the configured Ollama base URL", async () => {
  const calls = [];
  const models = await router.listLocalModels({
    env: { OLLAMA_BASE_URL: "http://ollama.internal:11434/" },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ models: [{ name: "qwen3:8b", size: 123 }, { model: "llama3.2:latest" }, { name: "" }] }) };
    },
  });
  assert.deepEqual(models, ["qwen3:8b", "llama3.2:latest"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://ollama.internal:11434/api/tags");
  assert.equal(calls[0].options.method, "GET");
});

test("a selected installed model is tried first through the existing free provider router", async () => {
  const calls = [];
  const result = await router.generateText({ prompt: "What is in the Lounge?" }, {
    localModel: "qwen3:8b",
    env: { OLLAMA_BASE_URL: "http://127.0.0.1:11434" },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/api/tags")) return { ok: true, json: async () => ({ models: [{ name: "qwen3:8b" }] }) };
      return { ok: true, json: async () => ({ message: { content: '{"reply":"I will check the Lounge."}' } }) };
    },
  });
  assert.equal(result.provider, "local");
  assert.equal(result.model, "qwen3:8b");
  assert.match(calls[1].url, /\/api\/chat$/);
  assert.equal(JSON.parse(calls[1].options.body).model, "qwen3:8b");
});

test("phone command confirmation only permits private actions, never a selling-site post", () => {
  assert.equal(commandRules.isPhoneCommandAction("lounge_action"), true);
  assert.equal(commandRules.isPhoneCommandAction("set_price"), true);
  for (const denied of ["post_listing", "publish", "delete", "unknown", null]) assert.equal(commandRules.isPhoneCommandAction(denied), false);
});

test("Command stays same-origin, is login-gated, speech-enabled, and the installed PWA opens Command", () => {
  const ui = fs.readFileSync(path.join(ROOT, "components/CommandDesk.js"), "utf8");
  const page = fs.readFileSync(path.join(ROOT, "pages/command.js"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "public/manifest.json"), "utf8"));
  // The chat call lives in the client every chat screen shares.
  assert.match(ui, /sendMessage/);
  const client = fs.readFileSync(path.join(ROOT, "lib/buddy/chatClient.js"), "utf8");
  assert.match(client, /\/api\/buddy\/chat/);
  assert.doesNotMatch(client, /127\.0\.0\.1|localhost|:11434/);
  assert.match(ui, /BuddyBrowser/);
  const browserUi = fs.readFileSync(path.join(ROOT, "components/BuddyBrowser.js"), "utf8");
  assert.match(browserUi, /Do it/);
  assert.match(ui, /\/api\/buddy\/lounge/);
  assert.match(ui, /SpeechRecognition|webkitSpeechRecognition/);
  assert.match(ui, /speechSynthesis/);
  assert.doesNotMatch(ui, /127\.0\.0\.1|localhost|:11434/);
  assert.match(page, /getSession\(\).*accessToken/);
  assert.match(page, /\/login\?next=%2Fcommand/);
  assert.equal(manifest.start_url, "/command");
  assert.equal(manifest.id, "/command");
});
