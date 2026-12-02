// lib/assistant/providerRouter.ts
// Which AI writes the replies.
//
// The order is the rule the owner asked for:
//   1. Gemini      — free tier, best quality per dollar, tried first
//   2. Local       — Ollama on the owner's own Windows machine, free forever
//   3. DeepSeek    — paid but very cheap, first paid backup
//   4. OpenAI      — paid, only as a backup
//   5. Anthropic   — paid, only as a backup
//
// Every key is read from the server environment at call time. A key is never
// written into a file, returned to the browser, or printed in a log line.

import { z } from "zod";
import { AiReplySchema, type AiReply } from "./types";

export type AiProviderId = "gemini" | "local" | "deepseek" | "openai" | "anthropic";

export const PROVIDER_ORDER: AiProviderId[] = ["gemini", "local", "deepseek", "openai", "anthropic"];

export const PROVIDER_LABELS: Record<AiProviderId, string> = {
  gemini: "Gemini",
  local: "Local model",
  deepseek: "DeepSeek",
  openai: "OpenAI",
  anthropic: "Anthropic",
};

export type AiRequest = {
  /** The instructions that tell the model how to behave. */
  system?: string;
  /** The question or the facts to write about. */
  prompt: string;
  temperature?: number;
  maxTokens?: number;
};

export type AiResult = {
  provider: AiProviderId;
  model: string;
  text: string;
  /** Set when an earlier provider was tried first and did not work. */
  skipped?: { provider: AiProviderId; reason: string }[];
};

export class AiUnavailableError extends Error {
  readonly attempted: { provider: AiProviderId; reason: string }[];

  constructor(message: string, attempted: { provider: AiProviderId; reason: string }[] = []) {
    super(message);
    this.name = "AiUnavailableError";
    this.attempted = attempted;
  }
}

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

export type ProviderOptions = {
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  /** Used by the local provider; defaults to whatever Ollama reports. */
  localModel?: string | null;
};

function envOf(options: ProviderOptions) {
  return options.env || process.env;
}

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** Pulls the first JSON object out of a model answer that may have prose around it. */
export function extractJson(text: string): unknown {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("The AI sent back nothing.");
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch {
    // Fall back to the first balanced {...} block.
    const start = candidate.indexOf("{");
    if (start === -1) throw new Error("The AI did not send back JSON.");
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < candidate.length; i += 1) {
      const char = candidate[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) return JSON.parse(candidate.slice(start, i + 1));
      }
    }
    throw new Error("The AI did not send back valid JSON.");
  }
}

function buildPrompt(request: AiRequest) {
  return request.system ? `${request.system}\n\n${request.prompt}` : request.prompt;
}

async function callGemini(request: AiRequest, options: ProviderOptions): Promise<AiResult> {
  const env = envOf(options);
  const apiKey = trimmed(env.GEMINI_API_KEY);
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set.");
  const model = trimmed(env.ASSISTANT_GEMINI_MODEL) || trimmed(env.GEMINI_SEARCH_MODEL) || "gemini-2.5-flash";
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: buildPrompt(request) }] }],
      generationConfig: {
        temperature: request.temperature ?? 0.4,
        maxOutputTokens: request.maxTokens ?? 1024,
        responseMimeType: "application/json",
      },
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Gemini failed (${res.status}): ${String(detail).slice(0, 200)}`);
  }
  const json = await res.json();
  const text = json?.candidates?.[0]?.content?.parts?.map((part: any) => part?.text || "").join("") || "";
  if (!text.trim()) throw new Error("Gemini sent back an empty answer.");
  return { provider: "gemini", model, text };
}

async function callLocal(request: AiRequest, options: ProviderOptions): Promise<AiResult> {
  const env = envOf(options);
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const baseUrl = (trimmed(env.OLLAMA_BASE_URL) || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const probe = await fetchImpl(`${baseUrl}/api/tags`, { method: "GET" }).catch(() => null);
  if (!probe || !probe.ok) throw new Error("No local model is running (Ollama did not answer).");
  const tags = await probe.json().catch(() => null);
  const installed = Array.isArray(tags?.models)
    ? tags.models.map((entry: any) => String(entry?.name || entry?.model || "")).filter(Boolean)
    : [];
  const wanted = trimmed(options.localModel) || trimmed(env.ASSISTANT_LOCAL_MODEL);
  let model = wanted;
  if (!model) {
    const preferred = ["qwen3", "qwen2.5", "llama3.2", "llama3.1", "mistral", "phi4", "gemma3"];
    model =
      installed.find((name: string) => preferred.some((pick) => name.toLowerCase().includes(pick))) ||
      installed[0] ||
      "";
  }
  if (!model) throw new Error("No local model is installed.");
  const res = await fetchImpl(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: buildPrompt(request) }],
      stream: false,
      format: "json",
      options: { temperature: request.temperature ?? 0.4 },
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`The local model failed (${res.status}): ${String(detail).slice(0, 200)}`);
  }
  const json = await res.json();
  const text = json?.message?.content || "";
  if (!text.trim()) throw new Error("The local model sent back an empty answer.");
  return { provider: "local", model, text };
}

async function callDeepSeek(request: AiRequest, options: ProviderOptions): Promise<AiResult> {
  const env = envOf(options);
  const apiKey = trimmed(env.DEEPSEEK_API_KEY);
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY is not set.");
  const model = trimmed(env.ASSISTANT_DEEPSEEK_MODEL) || "deepseek-chat";
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const messages: { role: string; content: string }[] = [];
  if (request.system) messages.push({ role: "system", content: request.system });
  messages.push({ role: "user", content: `${request.prompt}

Answer in JSON.` });
  const res = await fetchImpl("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages,
      temperature: request.temperature ?? 0.4,
      max_tokens: request.maxTokens ?? 1024,
      response_format: { type: "json_object" },
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`DeepSeek failed (${res.status}): ${String(detail).slice(0, 200)}`);
  }
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content || "";
  if (!text.trim()) throw new Error("DeepSeek sent back an empty answer.");
  return { provider: "deepseek", model, text };
}

async function callOpenAi(request: AiRequest, options: ProviderOptions): Promise<AiResult> {
  const env = envOf(options);
  const apiKey = trimmed(env.OPENAI_API_KEY);
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set.");
  const model = trimmed(env.ASSISTANT_OPENAI_MODEL) || trimmed(env.OPENAI_VISION_MODEL) || "gpt-4o-mini";
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const messages: { role: string; content: string }[] = [];
  if (request.system) messages.push({ role: "system", content: request.system });
  messages.push({ role: "user", content: request.prompt });
  const res = await fetchImpl("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages,
      temperature: request.temperature ?? 0.4,
      max_tokens: request.maxTokens ?? 1024,
      response_format: { type: "json_object" },
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`OpenAI failed (${res.status}): ${String(detail).slice(0, 200)}`);
  }
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content || "";
  if (!text.trim()) throw new Error("OpenAI sent back an empty answer.");
  return { provider: "openai", model, text };
}

async function callAnthropic(request: AiRequest, options: ProviderOptions): Promise<AiResult> {
  const env = envOf(options);
  const apiKey = trimmed(env.ANTHROPIC_API_KEY);
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set.");
  const model = trimmed(env.ASSISTANT_ANTHROPIC_MODEL) || trimmed(env.ANTHROPIC_VISION_MODEL) || "claude-sonnet-5-5";
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const res = await fetchImpl("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: request.maxTokens ?? 1024,
      temperature: request.temperature ?? 0.4,
      system: request.system || undefined,
      messages: [{ role: "user", content: request.prompt }],
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Anthropic failed (${res.status}): ${String(detail).slice(0, 200)}`);
  }
  const json = await res.json();
  const text = (json?.content || []).map((part: any) => part?.text || "").join("");
  if (!text.trim()) throw new Error("Anthropic sent back an empty answer.");
  return { provider: "anthropic", model, text };
}

/**
 * Asks the providers in order until one answers. The first one that works
 * wins; the ones that did not are listed so the page can say which model
 * actually wrote the reply.
 */
export async function generateText(request: AiRequest, options: ProviderOptions = {}): Promise<AiResult> {
  if (!request.prompt || !request.prompt.trim()) throw new Error("There is nothing to ask the AI.");
  const skipped: { provider: AiProviderId; reason: string }[] = [];
  for (const provider of PROVIDER_ORDER) {
    try {
      let result: AiResult;
      if (provider === "gemini") result = await callGemini(request, options);
      else if (provider === "local") result = await callLocal(request, options);
      else if (provider === "deepseek") result = await callDeepSeek(request, options);
      else if (provider === "openai") result = await callOpenAi(request, options);
      else result = await callAnthropic(request, options);
      return skipped.length ? { ...result, skipped } : result;
    } catch (error: any) {
      skipped.push({ provider, reason: String(error?.message || error).slice(0, 200) });
    }
  }
  throw new AiUnavailableError(
    "No AI is available. Connect Gemini, run a local model, or set a paid key on the server.",
    skipped,
  );
}

/**
 * Asks for a reply and checks the shape with Zod before anything else sees it.
 * A malformed answer is treated as a failed attempt, so the next provider
 * gets a turn.
 */
export async function generateReply(
  request: AiRequest,
  options: ProviderOptions = {},
): Promise<{ reply: AiReply; provider: AiProviderId; model: string; skipped?: { provider: AiProviderId; reason: string }[] }> {
  const attempts: { provider: AiProviderId; reason: string }[] = [];
  for (const provider of PROVIDER_ORDER) {
    try {
      let result: AiResult;
      if (provider === "gemini") result = await callGemini(request, options);
      else if (provider === "local") result = await callLocal(request, options);
      else if (provider === "deepseek") result = await callDeepSeek(request, options);
      else if (provider === "openai") result = await callOpenAi(request, options);
      else result = await callAnthropic(request, options);
      const parsed = extractJson(result.text);
      const reply = AiReplySchema.parse(parsed);
      const skipped = [...attempts, ...(result.skipped || [])];
      return { reply, provider: result.provider, model: result.model, ...(skipped.length ? { skipped } : {}) };
    } catch (error: any) {
      attempts.push({ provider, reason: String(error?.message || error).slice(0, 200) });
    }
  }
  throw new AiUnavailableError(
    "No AI could write a reply in the right shape. Check the model, then try again.",
    attempts,
  );
}

/** Which providers this server could use right now, without spending anything. */
export function providerStatus(options: ProviderOptions = {}) {
  const env = envOf(options);
  return PROVIDER_ORDER.map((provider) => {
    const ready =
      provider === "gemini"
        ? Boolean(trimmed(env.GEMINI_API_KEY))
        : provider === "deepseek"
          ? Boolean(trimmed(env.DEEPSEEK_API_KEY))
          : provider === "openai"
          ? Boolean(trimmed(env.OPENAI_API_KEY))
          : provider === "anthropic"
            ? Boolean(trimmed(env.ANTHROPIC_API_KEY))
            : "local"; // the local model is checked when it is actually used
    return {
      provider,
      label: PROVIDER_LABELS[provider],
      ready: provider === "local" ? null : ready,
      order: PROVIDER_ORDER.indexOf(provider) + 1,
    };
  });
}
