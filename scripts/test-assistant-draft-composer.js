const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { composeDraft, buildFactsText, buildSystemPrompt, buildUserPrompt } = loadTsModule(
  "lib/assistant/draftComposer.ts",
);

const MESSAGE = {
  id: "ebay:c1",
  source: "ebay",
  conversationId: "c1",
  subject: "Question about the sneakers",
  body: "Are the blue sneakers still available?",
  from: "jbuyer",
  to: "seller",
  receivedAt: "2026-11-25T08:00:00.000Z",
  unread: true,
  orderId: null,
  itemTitle: null,
  itemUrl: null,
};

const ORDER = {
  id: "ebay:o1",
  source: "ebay",
  status: "AWAITING_SHIPMENT",
  buyer: "jbuyer",
  itemTitle: "Blue sneakers",
  itemCount: 1,
  total: 42,
  currency: "USD",
  placedAt: "2026-11-24T10:00:00.000Z",
  shipBy: "2026-11-26T10:00:00.000Z",
  trackingNumber: null,
  needsShipping: true,
};

function gemini(text) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    text: async () => text,
  });
}

test("the facts given to the model are the real ones and nothing else", () => {
  const facts = buildFactsText({ message: MESSAGE, order: ORDER });
  assert.match(facts, /Item: Blue sneakers/);
  assert.match(facts, /Total paid: 42 USD/);
  assert.match(facts, /Must ship by: 2026-11-26/);
  assert.ok(!facts.includes("tracking"));
});

test("with no order there are no made-up order facts", () => {
  const facts = buildFactsText({ message: MESSAGE });
  assert.ok(!facts.includes("Total paid"));
  assert.match(facts, /Subject: Question about the sneakers/);
});

test("the model is told never to guess", () => {
  const prompt = buildSystemPrompt(null);
  assert.match(prompt, /never guess/i);
  assert.match(prompt, /never promise anything on your own/i);
  assert.match(prompt, /JSON only/);
});

test("the buyer's own words go into the prompt", () => {
  const prompt = buildUserPrompt({ message: MESSAGE, order: ORDER });
  assert.match(prompt, /Are the blue sneakers still available\?/);
  assert.match(prompt, /Blue sneakers/);
});

test("the reply comes back from Gemini when it is set up", async () => {
  const result = await composeDraft(
    { message: MESSAGE, order: ORDER },
    {
      env: { GEMINI_API_KEY: "test-key" },
      fetchImpl: gemini('{"subject":"Re: Question about the sneakers","body":"Yes, they are available and ship tomorrow."}'),
    },
  );
  assert.equal(result.provider, "gemini");
  assert.match(result.reply.body, /available/);
  assert.match(result.facts, /Blue sneakers/);
});

test("if Gemini fails the paid model is used instead", async () => {
  const result = await composeDraft(
    { message: MESSAGE, order: ORDER },
    {
      env: { GEMINI_API_KEY: "test-key", OPENAI_API_KEY: "paid-key" },
      allowPaid: true,
      fetchImpl: async (url) => {
        if (url.includes("generativelanguage")) {
          return { ok: false, status: 500, json: async () => ({}), text: async () => "boom" };
        }
        if (url.endsWith("/api/tags")) {
          return { ok: false, status: 500, json: async () => ({}), text: async () => "" };
        }
        return {
          ok: true,
          json: async () => ({ choices: [{ message: { content: '{"subject":"s","body":"b"}' } }] }),
        };
      },
    },
  );
  assert.equal(result.provider, "openai");
  assert.equal(result.reply.body, "b");
});
