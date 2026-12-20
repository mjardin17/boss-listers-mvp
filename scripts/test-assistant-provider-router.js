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

test("the one provider chain runs local first, all free tiers in order, then paid backups", () => {
  assert.deepStrictEqual(PROVIDER_ORDER, [
    "local", "gemini", "groq", "openrouter", "mistral", "github", "nvidia", "huggingface", "deepseek", "openai", "anthropic",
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
        if (url.endsWith("/api/tags")) return { ok: false, status: 500, json: async () => ({}), text: async () => "" };
        return geminiResponse('{"subject":"hi","body":"hello"}');
      },
    },
  );
  assert.equal(result.provider, "gemini");
  assert.equal(result.text, '{"subject":"hi","body":"hello"}');
  assert.equal(calls.length, 2);
  const call = calls.find((entry) => entry.url.includes("generativelanguage"));
  assert.ok(call);
  // The key goes in the header only — never in the URL and never in the answer.
  assert.equal(call.init.headers["x-goog-api-key"], "test-key");
  assert.ok(!call.url.includes("test-key"));
});

test("the local model wins first when it is installed, even if Gemini is also missing", async () => {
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
  assert.deepStrictEqual(result.skipped, undefined);
});

test("a paid model is only used after the free ones are tried", async () => {
  const result = await generateText(
    { prompt: "hello" },
    {
      env: { OPENAI_API_KEY: "paid-key" },
      allowPaid: true,
      fetchImpl: async (url) => {
        if (url.endsWith("/api/tags")) return { ok: false, status: 500, json: async () => ({}), text: async () => "" };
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
    ["local", "gemini", "groq", "openrouter", "mistral", "github", "nvidia", "huggingface", "deepseek"],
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
      allowPaid: true,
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

test("local Ollama is attempted before free cloud providers", async () => {
  const result = await generateText(
    { prompt: "hello" },
    {
      env: { GROQ_API_KEY: "free-key" },
      fetchImpl: async (url, init) => {
        if (url.endsWith("/api/tags")) return { ok: false, status: 500, json: async () => ({}), text: async () => "" };
        assert.ok(url.includes("api.groq.com"), "Groq should be the first configured cloud fallback");
        assert.equal(init.headers.Authorization, "Bearer free-key");
        return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
      },
    },
  );
  assert.equal(result.provider, "groq");
  assert.deepStrictEqual(result.skipped.map((entry) => entry.provider), ["local", "gemini"]);
});

test("paid providers stay blocked even with a key until the owner explicitly allows them", async () => {
  const calls = [];
  await assert.rejects(() => generateText({ prompt: "hello" }, {
    env: { OPENAI_API_KEY: "present-key" },
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.endsWith("/api/tags")) return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
      throw new Error("no free provider configured");
    },
  }), (error) => {
    assert.equal(error.attempted.find((item) => item.provider === "openai").reason, "paid provider not explicitly allowed");
    return true;
  });
  assert.equal(calls.some((url) => url.includes("openai.com")), false);
});

test("a timed-out provider falls through to the next configured free provider", async () => {
  const result = await generateText({ prompt: "hello" }, {
    timeoutMs: 5,
    env: { GROQ_API_KEY: "free-key" },
    fetchImpl: async (url, init) => {
      if (url.endsWith("/api/tags")) return new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
      if (url.includes("api.groq.com")) return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
      throw new Error("unexpected provider");
    },
  });
  assert.equal(result.provider, "groq");
  assert.match(result.skipped[0].reason, /timed out/i);
});

test("a provider whose response body stalls times out and falls through", async () => {
  const result = await generateText({ prompt: "hello" }, {
    timeoutMs: 5,
    env: { GEMINI_API_KEY: "free-key", GROQ_API_KEY: "free-key" },
    fetchImpl: async (url) => {
      if (url.endsWith("/api/tags")) return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
      if (url.includes("generativelanguage")) return { ok: true, json: () => new Promise(() => {}), text: async () => "" };
      if (url.includes("api.groq.com")) return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
      throw new Error("unexpected provider");
    },
  });
  assert.equal(result.provider, "groq");
  assert.match(result.skipped.find((item) => item.provider === "gemini").reason, /response timed out/i);
});

test("a rate-limited provider falls through to the next configured free provider", async () => {
  const result = await generateText({ prompt: "hello" }, {
    env: { GEMINI_API_KEY: "free-key", GROQ_API_KEY: "free-key" },
    fetchImpl: async (url) => {
      if (url.endsWith("/api/tags")) return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
      if (url.includes("generativelanguage")) return { ok: false, status: 429, json: async () => ({}), text: async () => "rate limited" };
      if (url.includes("api.groq.com")) return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
      throw new Error("unexpected provider");
    },
  });
  assert.equal(result.provider, "groq");
  assert.match(result.skipped.find((item) => item.provider === "gemini").reason, /429/);
});

test("invalid JSON from a provider is treated as failure and the next provider is tried", async () => {
  const result = await generateText({ prompt: "Return JSON", }, {
    validateText: (text) => extractJson(text),
    env: { GEMINI_API_KEY: "free-key", GROQ_API_KEY: "free-key" },
    fetchImpl: async (url) => {
      if (url.endsWith("/api/tags")) return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
      if (url.includes("generativelanguage")) return geminiResponse("not JSON");
      if (url.includes("api.groq.com")) return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
      throw new Error("unexpected provider");
    },
  });
  assert.equal(result.provider, "groq");
  assert.deepStrictEqual(result.skipped.map((item) => item.provider), ["local", "gemini"]);
});

test("an explicitly allowed paid vision provider remains in the image chain", async () => {
  let body;
  const result = await generateText({ prompt: "read this photo", images: [{ mediaType: "image/jpeg", base64: "AQID" }] }, {
    env: { ANTHROPIC_API_KEY: "paid-key" },
    allowPaid: true,
    fetchImpl: async (url, init) => {
      if (url.endsWith("/api/tags")) return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
      assert.ok(url.includes("api.anthropic.com"));
      body = JSON.parse(init.body);
      return { ok: true, json: async () => ({ content: [{ type: "text", text: '{"read":"ok"}' }] }) };
    },
  });
  assert.equal(result.provider, "anthropic");
  assert.equal(body.messages[0].content[1].source.data, "AQID");
  assert.equal(result.skipped.some((item) => item.provider === "deepseek"), true);
});

test("OpenRouter fallback defaults to the free router model and never calls a paid model name", async () => {
  const calls = [];
  const result = await generateText({ prompt: "hello" }, {
    env: { OPENROUTER_API_KEY: "mock-free-key" },
    freeOnly: true,
    allowPaid: false,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/api/tags")) return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
      assert.ok(url.includes("openrouter.ai"));
      assert.equal(JSON.parse(init.body).model, "openrouter/free");
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
    },
  });
  assert.equal(result.provider, "openrouter");
  assert.equal(calls.filter((call) => call.url.includes("openrouter.ai")).length, 1);
  const paidCalls = [];
  await assert.rejects(() => generateText({ prompt: "no paid models" }, {
    env: { OPENROUTER_API_KEY: "mock-key", ASSISTANT_OPENROUTER_MODEL: "openai/gpt-4o" },
    freeOnly: true,
    allowPaid: true,
    fetchImpl: async (url) => { paidCalls.push(url); throw new Error("should not reach paid OpenRouter"); },
  }), (error) => { assert.equal(error.attempted.find((row) => row.provider === "openrouter").reason, "OpenRouter model is not on the free-only allowlist"); return true; });
  assert.equal(paidCalls.some((url) => url.includes("openrouter.ai")), false);
});

test("the page is told which models could be used without spending anything", () => {
  const status = providerStatus({ env: { GEMINI_API_KEY: "k", OPENAI_API_KEY: "paid-key" } });
  const gemini = status.find((row) => row.provider === "gemini");
  const openai = status.find((row) => row.provider === "openai");
  const local = status.find((row) => row.provider === "local");
  assert.equal(gemini.ready, true);
  assert.equal(openai.ready, true);
  assert.equal(openai.allowed, false);
  assert.equal(providerStatus({ env: { OPENAI_API_KEY: "paid-key" }, allowPaid: true }).find((row) => row.provider === "openai").allowed, true);
  assert.equal(local.ready, null);
});

test("photos fall back to Groq's free reader, two at a time", async () => {
  const photo = { mediaType: "image/jpeg", base64: "YQ==" };
  const sent = [];
  const options = {
    freeOnly: true,
    env: { GROQ_API_KEY: "practice" },
    hold: (provider) => (provider === "local" ? "off" : null),
    fetchImpl: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
    },
  };
  const result = await generateText({ prompt: "Read these", images: [photo, photo] }, options);
  assert.equal(result.provider, "groq");
  assert.equal(sent[0].body.messages[0].content.filter((part) => part.type === "image_url").length, 2);
  sent.length = 0;
  await assert.rejects(generateText({ prompt: "Read these", images: [photo, photo, photo] }, options));
  assert.equal(sent.length, 0, "three photos are never sent, because the free plan refuses them");
});
