// lib/listofa/aiStep.js
// The one place the Listofa tools talk to a model. It uses BossListers' EXISTING AI step: lib/openaiVision.js decides
// whether AI is on (getOpenAiAccessStatus: OpenAI, or Claude when only an Anthropic key is set) and the same two endpoints
// and the same environment variables are used here for text. With no AI configured nothing is called and callers fall back to
// their free deterministic path. Never reads or logs a key value; tests inject `callModel`.
// AI answers are ESTIMATES: every Listofa tool recomputes the numbers itself and labels the result "estimated_inferred_ai".
const { getOpenAiAccessStatus } = require("../openaiVision");

const TIMEOUT_MS = Number(process.env.LISTOFA_AI_TIMEOUT_MS) || 45000;

function parseJsonLoose(text) {
  const raw = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "");
  try { return JSON.parse(raw); } catch (_) { /* fall through to the first {...} or [...] */ }
  const m = raw.match(/[\[{][\s\S]*[\]}]/);
  if (!m) throw new Error("The AI answer was not JSON");
  return JSON.parse(m[0]);
}

function aiAvailable(accessFn = getOpenAiAccessStatus) {
  try { return Boolean(accessFn().enabled); } catch (_) { return false; }
}

// Text-only call through the provider the existing step picked. Returns the model's text.
async function defaultCallModel(prompt, { fetchImpl = fetch, accessFn = getOpenAiAccessStatus } = {}) {
  const access = accessFn();
  if (!access.enabled) throw Object.assign(new Error("AI is not configured"), { code: "ai_off" });
  const opts = { signal: AbortSignal.timeout(TIMEOUT_MS) };
  if (access.provider === "anthropic") {
    const res = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST", ...opts,
      headers: { "x-api-key": String(process.env.ANTHROPIC_API_KEY).trim(), "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: process.env.ANTHROPIC_VISION_MODEL || "claude-sonnet-5-5", max_tokens: 4096,
        messages: [{ role: "user", content: `${prompt}\n\nRespond with ONLY the JSON, no prose and no code fence.` }] }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`AI request failed (HTTP ${res.status})`);
    return (body.content || []).map((b) => b.text || "").join("\n");
  }
  const res = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST", ...opts,
    headers: { authorization: `Bearer ${String(process.env.OPENAI_API_KEY).trim()}`, "content-type": "application/json" },
    body: JSON.stringify({ model: process.env.OPENAI_VISION_MODEL || "gpt-4o-mini", response_format: { type: "json_object" },
      messages: [{ role: "user", content: prompt }] }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`AI request failed (HTTP ${res.status})`);
  return body.choices && body.choices[0] && body.choices[0].message ? body.choices[0].message.content : "";
}

// Ask for JSON and parse it. Throws code "ai_off" when AI is not configured (callers then use their free path).
async function runAiJson(prompt, { callModel = defaultCallModel } = {}) {
  const text = await callModel(prompt);
  return parseJsonLoose(text);
}

module.exports = { runAiJson, parseJsonLoose, aiAvailable, defaultCallModel };
