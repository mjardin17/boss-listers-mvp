import test from "node:test";
import assert from "node:assert/strict";
import { identifyCard, scoreCandidate, statusForScore } from "../lib/cardIdentification.js";
import { enforceCardScanRateLimit } from "../lib/cardScanRateLimit.js";

const fields = {
  cardGame: "Pokemon", sport: null, league: null, player: "Oddish", team: null,
  set: "Base Set", subset: null, series: null, cardNumber: "58", year: "1999",
  manufacturer: "Nintendo", brand: null, parallel: null, variant: null,
  foil: null, holo: null, refractor: null, reverseHolo: null,
  serialNumber: null, printRun: null, rookieCard: null, autograph: null,
  memorabilia: null, patch: null, edition: null, language: null,
  graded: false, gradingCompany: null, grade: null, certificationNumber: null,
  conditionNotes: null,
};

test("evidence score weights identity-critical fields more heavily", () => {
  assert.equal(scoreCandidate({ player: "Oddish", set: "Base Set", cardNumber: "58", year: "1999", manufacturer: "Nintendo" }), 80);
  assert.equal(statusForScore(100, false, 1), "confirmed");
  assert.equal(statusForScore(100, true, 1), "needs_review");
  assert.equal(statusForScore(100, false, 2), "needs_review");
  assert.equal(statusForScore(0, false, 1), "unknown");
});

test("missing Gemini key returns unknown without making a provider request", async () => {
  let calls = 0;
  const result = await identifyCard({
    frontBytes: Buffer.from("fake"),
    frontMime: "image/jpeg",
    apiKey: "",
    fetchImpl: async () => { calls += 1; throw new Error("must not call"); },
  });
  assert.equal(result.status, "unknown");
  assert.equal(result.confidenceScore, 0);
  assert.equal(calls, 0);
});

test("Gemini key is sent in header, not URL; unsafe field types are discarded", async () => {
  let captured;
  const result = await identifyCard({
    frontBytes: Buffer.from("fake"),
    frontMime: "image/jpeg",
    apiKey: "test-secret-key",
    model: "gemini-test-model",
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: { parts: [{ text: JSON.stringify({
              candidates: [{ ...fields, player: { injected: true }, graded: "false", year: 1999 }],
              frontOcrText: "x".repeat(5000),
            }) }] },
          }],
        }),
      };
    },
  });
  assert.equal(captured.url.includes("test-secret-key"), false);
  assert.equal(captured.options.headers["x-goog-api-key"], "test-secret-key");
  assert.equal(result.fields.player, null);
  assert.equal(result.fields.graded, null);
  assert.equal(result.fields.year, "1999");
  assert.equal(result.evidence.frontOcrText.length, 4000);
});

test("ambiguous candidates and conflicting front/back text require review", async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: { parts: [{ text: JSON.stringify({
          candidates: [fields, { ...fields, parallel: "Holo" }],
          frontBackTextConflict: false,
        }) }] },
      }],
    }),
  });
  const result = await identifyCard({
    frontBytes: Buffer.from("fake"),
    frontMime: "image/jpeg",
    apiKey: "test-key",
    fetchImpl,
  });
  assert.equal(result.status, "needs_review");
  assert.equal(result.candidates.length, 2);
});

test("malformed provider response remains unknown", async () => {
  const result = await identifyCard({
    frontBytes: Buffer.from("fake"),
    frontMime: "image/jpeg",
    apiKey: "test-key",
    fetchImpl: async () => ({ ok: true, json: async () => null }),
  });
  assert.equal(result.status, "unknown");
  assert.equal(result.confidenceScore, 0);
});

test("card scan rate limiter allows 12 requests and blocks the 13th per tenant/user key", () => {
  const key = `rate-limit-test-${Date.now()}-${Math.random()}`;
  for (let i = 0; i < 12; i += 1) enforceCardScanRateLimit(key);
  assert.throws(() => enforceCardScanRateLimit(key), (error) => error.status === 429);
});

test("with no Gemini key, Claude reads the card and fenced JSON is accepted", async () => {
  let captured;
  const result = await identifyCard({
    frontBytes: Buffer.from("fake"),
    frontMime: "image/jpeg",
    apiKey: "",
    anthropicApiKey: "test-anthropic-key",
    claudeModel: "claude-test",
    fetchImpl: async (url, options) => {
      captured = { url, options };
      const text = "```json\n" + JSON.stringify({ candidates: [fields], frontOcrText: "Oddish 58/102" }) + "\n```";
      return { ok: true, json: async () => ({ content: [{ type: "text", text }] }) };
    },
  });
  assert.equal(captured.url, "https://api.anthropic.com/v1/messages");
  assert.equal(captured.options.headers["x-api-key"], "test-anthropic-key");
  assert.equal(JSON.parse(captured.options.body).model, "claude-test");
  assert.equal(result.fields.player, "Oddish");
  assert.notEqual(result.status, "unknown");
});

test("Gemini is preferred when both keys are set", async () => {
  let url;
  await identifyCard({
    frontBytes: Buffer.from("fake"),
    frontMime: "image/jpeg",
    apiKey: "gemini-key",
    anthropicApiKey: "anthropic-key",
    fetchImpl: async (u) => {
      url = u;
      return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ candidates: [fields] }) }] } }] }) };
    },
  });
  assert.match(url, /generativelanguage\.googleapis\.com/);
});

test("card reader falls back to a backup model when the first one fails", async () => {

  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (seen.length === 1) return { ok: false, status: 404, text: async () => "model retired" };
    const body = { frontOcrText: "Kyogre 036/159", candidates: [{ player: "Kyogre", set: "Crown Zenith", cardNumber: "036/159", year: "2023", cardGame: "Pokémon" }] };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(body) }] } }] }) };
  };
  const r = await identifyCard({ frontBytes: Buffer.from([1, 2]), frontMime: "image/jpeg", apiKey: "k", fetchImpl });
  assert.equal(seen.length, 2);
  assert.notEqual(r.status, "unknown");
});
