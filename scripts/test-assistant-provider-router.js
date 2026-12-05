const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { extractJson, generateText, generateReply, providerStatus, PROVIDER_ORDER } = loadTsModule(
  "lib/assistant/providerRouter.ts",
);

function geminiResponse(text) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    text: async () => text,
  };
}

function failingFetch(status, body) {
  return async () => ({
    ok: false,
    status,
    json: async () => body || {},
    text: async () => JSON.stringify(body || {}),
  });
}

test("the AI is tried in the order the owner asked for: free cloud, then local, then cheap, then paid", () => {
  assert.deepStrictEqual(PROVIDER_ORDER, [
    "gemini", "groq", "mistral", "github", "nvidia", "huggingface", "local", "deepseek", "openai", "anthropic",
  ]);
});

test("JSON is pulled out of a plain answer, a fenced answer and a noisy answer", () => {
  assert.deepStrictEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepStrictEqual(extractJson('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepStrictEqual(extractJson('Here you go: {"a":3} hope that helps'), { a: 3 });
});

test("an answer with no JSON is refused instead of guessed at", () => {
  assert.throws(() => extractJson("not json at all"));
  assert.throws(() => extractJson(""));
});

test("Gemini writes the reply when its key is on the server", async () => {
  const calls = [];
  const result = await generateText(
    { prompt: "hello" },
    {
      env: { GEMINI_API_KEY: "test-key" },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return geminiResponse('{"subject":"hi","body":"hello"}');
      },
    },
  );
  assert.equal(result.provider, "gemini");
  assert.equal(result.text, '{"subject":"hi","body":"hello"}');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /generativelanguage\.googleapis\.com/);
  // The key goes in the header only — never in the URL and never in the answer.
  assert.equal(calls[0].init.headers["x-goog-api-key"], "test-key");
  assert.ok(!calls[0].url.includes("test-key"));
});

test("when Gemini is not set up the local model takes over", async () => {
  const result = await generateText(
    { prompt: "hello" },
    {
      env: { GEMINI_API_KEY: "", OLLAMA_BASE_URL: "http://127.0.0.1:11434" },
      fetchImpl: async (url) => {
        if (url.endsWith("/api/tags")) {
          return { ok: true, json: async () => ({ models: [{ name: "qwen2.5:7b" }] }) };
        }
        return { ok: true, json: async () => ({ message: { content: "from the local model" } }) };
      },
    },
  );
  assert.equal(result.provider, "local");
  assert.equal(result.text, "from the local model");
  assert.equal(result.skipped[0].provider, "gemini");
});

test("a paid model is only used after the free ones are tried", async () => {
  const result = await generateText(
    { prompt: "hello" },
    {
      env: { OPENAI_API_KEY: "paid-key" },
      fetchImpl: async (url) => {
        if (url.includes("openai.com")) {
          return { ok: true, json: async () => ({ choices: [{ message: { content: "paid answer" } }] }) };
        }
        if (url.endsWith("/api/tags")) return { ok: false, status: 500, json: async () => ({}), text: async () => "" };
        throw new Error("should not be called");
      },
    },
  );
  assert.equal(result.provider, "openai");
  assert.deepStrictEqual(
    result.skipped.map((entry) => entry.provider),
    ["gemini", "groq", "mistral", "github", "nvidia", "huggingface", "local", "deepseek"],
  );
});

test("when nothing is set up the caller is told plainly, and no key is echoed", async () => {
  await assert.rejects(
    () => generateText({ prompt: "hello" }, { env: {}, fetchImpl: async () => { throw new Error("no"); } }),
    (error) => {
      assert.match(error.message, /No AI is available/);
      assert.ok(!JSON.stringify(error.attempted).includes("sk-"));
      return true;
    },
  );
});

test("a reply is checked against the shape before it is used", async () => {
  const result = await generateReply(
    { prompt: "hello" },
    {
      env: { GEMINI_API_KEY: "test-key" },
      fetchImpl: async () => geminiResponse('{"subject":"Re: your order","body":"Sure, I will ship it tomorrow."}'),
    },
  );
  assert.equal(result.reply.subject, "Re: your order");
  assert.match(result.reply.body, /ship it tomorrow/);
});

test("a reply in the wrong shape is thrown away and the next model is tried", async () => {
  let call = 0;
  const result = await generateReply(
    { prompt: "hello" },
    {
      env: { GEMINI_API_KEY: "test-key", OPENAI_API_KEY: "paid-key" },
      fetchImpl: async (url) => {
        call += 1;
        if (url.includes("generativelanguage")) return geminiResponse('{"subject":"only a subject"}');
        if (url.endsWith("/api/tags")) {
          return { ok: false, status: 500, json: async () => ({}), text: async () => "" };
        }
        return { ok: true, json: async () => ({ choices: [{ message: { content: '{"subject":"s","body":"b"}' } }] }) };
      },
    },
  );
  assert.equal(call, 3);
  assert.equal(result.provider, "openai");
  assert.equal(result.reply.body, "b");
});

test("a free cloud model answers before the local model when its key is set", async () => {
  const result = await generateText(
    { prompt: "hello" },
    {
      env: { GROQ_API_KEY: "free-key" },
      fetchImpl: async (url, init) => {
        assert.ok(url.includes("api.groq.com"), "only Groq should be asked");
        assert.equal(init.headers.Authorization, "Bearer free-key");
        return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
      },
    },
  );
  assert.equal(result.provider, "groq");
  assert.deepStrictEqual(result.skipped.map((entry) => entry.provider), ["gemini"]);
});

test("the page is told which models could be used without spending anything", () => {
  const status = providerStatus({ env: { GEMINI_API_KEY: "k" } });
  const gemini = status.find((row) => row.provider === "gemini");
  const openai = status.find((row) => row.provider === "openai");
  const local = status.find((row) => row.provider === "local");
  assert.equal(gemini.ready, true);
  assert.equal(openai.ready, false);
  assert.equal(local.ready, null);
});
