// lib/assistant/providerRouter.ts
// Which AI writes the replies.
//
// One chain for every AI call: local Ollama first, then every free tier in
// order, then paid providers only when explicitly allowed and keyed.
// Failures, rate limits, invalid answers, and timeouts fall through; never
// remove a provider, only reorder or add.
//   1. Local        — Ollama on the owner's own machine
//   2. Gemini       — free tier
//   3. Groq         — free tier, very fast
//   4. OpenRouter   — free-model router only (validated :free model IDs)
//   5. Mistral      — free tier
//   6. GitHub       — free GitHub Models
//   7. NVIDIA       — free starter credits
//   8. HuggingFace  — free router
//   9. DeepSeek     — paid but very cheap, first paid backup
//  10. OpenAI       — paid, only as a backup
//  11. Anthropic    — paid, only as a backup
//
// Every key is read from the server environment at call time. A key is never
// written into a file, returned to the browser, or printed in a log line.

import { z } from "zod";
import { AiReplySchema, type AiReply } from "./types";

export type AiProviderId =
  | "gemini"
  | "groq"
  | "openrouter"
  | "mistral"
  | "github"
  | "nvidia"
  | "huggingface"
  | "local"
  | "deepseek"
  | "openai"
  | "anthropic";

export const PROVIDER_ORDER: AiProviderId[] = [
  "local",
  "gemini",
  "groq",
  "openrouter",
  "mistral",
  "github",
  "nvidia",
  "huggingface",
  "deepseek",
  "openai",
  "anthropic",
];

export const PROVIDER_LABELS: Record<AiProviderId, string> = {
  gemini: "Gemini",
  groq: "Groq",
  openrouter: "OpenRouter free models",
  mistral: "Mistral",
  github: "GitHub Models",
  nvidia: "NVIDIA",
  huggingface: "HuggingFace",
  local: "Local model",
  deepseek: "DeepSeek",
  openai: "OpenAI",
  anthropic: "Anthropic",
};

/** Free OpenAI-compatible providers: one table, one caller. */
type FreeProviderId = "groq" | "openrouter" | "mistral" | "github" | "nvidia" | "huggingface";
const FREE_PROVIDERS: Record<FreeProviderId, { url: string; keyVar: string; modelVar: string; model: string; jsonMode: boolean }> = {
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", keyVar: "GROQ_API_KEY", modelVar: "ASSISTANT_GROQ_MODEL", model: "openai/gpt-oss-120b", jsonMode: true },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", keyVar: "OPENROUTER_API_KEY", modelVar: "ASSISTANT_OPENROUTER_MODEL", model: "openrouter/free", jsonMode: true },
  mistral: { url: "https://api.mistral.ai/v1/chat/completions", keyVar: "MISTRAL_API_KEY", modelVar: "ASSISTANT_MISTRAL_MODEL", model: "mistral-small-latest", jsonMode: true },
  github: { url: "https://models.github.ai/inference/chat/completions", keyVar: "GITHUB_MODELS_TOKEN", modelVar: "ASSISTANT_GITHUB_MODEL", model: "openai/gpt-4.1-mini", jsonMode: true },
  nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", keyVar: "NVIDIA_API_KEY", modelVar: "ASSISTANT_NVIDIA_MODEL", model: "nvidia/nemotron-3.5-lightning-30b-a3b", jsonMode: false },
  huggingface: { url: "https://router.huggingface.co/v1/chat/completions", keyVar: "HF_TOKEN", modelVar: "ASSISTANT_HF_MODEL", model: "meta-llama/Llama-3.1-8B-Instruct", jsonMode: false },
};

// Groq's free photo reader. Two card-sized photos already use most of its free minute.
const GROQ_VISION_MODEL = "qwen/qwen3.8-27b";
const GROQ_MAX_IMAGES = 2;

const FREE_GEMINI_MODELS = new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3.5-flash-lite", "gemini-2.0-flash", "gemini-2.0-flash-lite"]);

function isFreeOpenRouterModel(model: string) {
  return model === "openrouter/free" || /:free$/i.test(model);
}

function isFreeProvider(provider: AiProviderId): provider is FreeProviderId {
  return provider in FREE_PROVIDERS;
}

export type AiRequest = {
  /** The instructions that tell the model how to behave. */
  system?: string;
  /** The question or the facts to write about. */
  prompt: string;
  temperature?: number;
  maxTokens?: number;
  /** Photos for the model to look at. Only vision-capable providers (local, Gemini, Groq, OpenAI, Anthropic) take part. */
  images?: { mediaType: string; base64: string }[];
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
  /** Return a reason to skip a provider without calling it. Nothing is removed from the chain. */
  hold?: (provider: AiProviderId) => string | null | undefined;
  /** Paid providers are fail-closed and require an explicit owner/Lounge allow decision. */
  allowPaid?: boolean;
  /** Restrict this request to the router's vetted free-tier model choices. */
  freeOnly?: boolean;
  /** Optional output validation; a rejection makes the router fall through to the next provider. */
  validateText?: (text: string) => unknown;
  /** Per-provider request timeout. Defaults to 12 seconds. */
  timeoutMs?: number;
};

function envOf(options: ProviderOptions) {
  return options.env || process.env;
}

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** All providers, including local Ollama, get a bounded request with abort propagation. */
function fetchFor(options: ProviderOptions): FetchLike {
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const timeoutMs = Math.max(1, Math.min(120000, Number(options.timeoutMs) || 12000));
  return async (url, init = {}) => {
    const controller = new AbortController();
    const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    const withTimeout = async (promise: Promise<any>, phase: string) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error(`Provider ${phase} timed out after ${timeoutMs}ms.`));
            }, timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const response = await withTimeout(Promise.resolve().then(() => fetchImpl(url, { ...init, signal })), "request");
    if (!response || typeof response !== "object") return response;
    return new Proxy(response, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if ((property === "json" || property === "text") && typeof value === "function") {
          return (...args: any[]) => withTimeout(Promise.resolve().then(() => value.apply(target, args)), "response");
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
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
  const configuredModel = trimmed(env.ASSISTANT_GEMINI_MODEL) || trimmed(env.GEMINI_SEARCH_MODEL);
  const model = options.freeOnly
    ? (configuredModel && FREE_GEMINI_MODELS.has(configuredModel) ? configuredModel : "gemini-2.5-flash")
    : configuredModel || "gemini-2.5-flash";
  const fetchImpl = fetchFor(options);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{
        role: "user",
        parts: [
          ...(request.images || []).map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.base64 } })),
          { text: buildPrompt(request) },
        ],
      }],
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

/** Lists installed Ollama models server-side; callers must keep this behind app authentication. */
export async function listLocalModels(options: ProviderOptions = {}): Promise<string[]> {
  const env = envOf(options);
  const fetchImpl = fetchFor(options);
  let baseUrl = trimmed(env.OLLAMA_BASE_URL) || "http://127.0.0.1:11434";
  while (baseUrl.endsWith("/")) baseUrl = baseUrl.slice(0, -1);
  const res = await fetchImpl(`${baseUrl}/api/tags`, { method: "GET", signal: AbortSignal.timeout(4000) }).catch(() => null);
  if (!res || !res.ok) throw new Error("Ollama is not reachable from this server.");
  const json = await res.json().catch(() => null);
  if (!Array.isArray(json?.models)) return [];
  const names: string[] = json.models.map((entry: any) => trimmed(entry?.name || entry?.model)).filter((name: string) => Boolean(name));
  return [...new Set<string>(names)].slice(0, 100);
}

async function callLocal(request: AiRequest, options: ProviderOptions): Promise<AiResult> {
  const env = envOf(options);
  const fetchImpl = fetchFor(options);
  let baseUrl = trimmed(env.OLLAMA_BASE_URL) || "http://127.0.0.1:11434";
  while (baseUrl.endsWith("/")) baseUrl = baseUrl.slice(0, -1);
  let probe;
  try { probe = await fetchImpl(`${baseUrl}/api/tags`, { method: "GET" }); }
  catch (error: any) { throw new Error(String(error?.message || error).includes("timed out") ? String(error.message) : "No local model is running (Ollama did not answer)."); }
  if (!probe || !probe.ok) throw new Error("No local model is running (Ollama did not answer).");
  const tags = await probe.json().catch(() => null);
  const installed = Array.isArray(tags?.models)
    ? tags.models.map((entry: any) => String(entry?.name || entry?.model || "")).filter(Boolean)
    : [];
  const wanted = trimmed(options.localModel) || trimmed(env.ASSISTANT_LOCAL_MODEL);
  let model = wanted;
  if (!model) {
    const preferred = ["qwen3", "qwen2.5", "llama3.2", "llama3.1", "mistral", "phi4", "gemma3"];
    // Best model first: walk the preference list, not the install order.
    model =
      preferred.map((pick) => installed.find((name: string) => name.toLowerCase().includes(pick))).find(Boolean) ||
      installed[0] ||
      "";
  }
  if (!model) throw new Error("No local model is installed.");
  const res = await fetchImpl(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: buildPrompt(request), ...(request.images?.length ? { images: request.images.map((img) => img.base64) } : {}) }],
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
  const fetchImpl = fetchFor(options);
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
  const fetchImpl = fetchFor(options);
  const messages: { role: string; content: any }[] = [];
  if (request.system) messages.push({ role: "system", content: request.system });
  const userContent = request.images?.length
    ? [{ type: "text", text: request.prompt }, ...request.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } }))]
    : request.prompt;
  messages.push({ role: "user", content: userContent });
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
  const fetchImpl = fetchFor(options);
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
      messages: [{ role: "user", content: request.images?.length
        ? [{ type: "text", text: request.prompt }, ...request.images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } }))]
        : request.prompt }],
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

async function callFree(provider: FreeProviderId, request: AiRequest, options: ProviderOptions): Promise<AiResult> {
  const env = envOf(options);
  const spec = FREE_PROVIDERS[provider];
  const apiKey = trimmed(env[spec.keyVar]);
  if (!apiKey) throw new Error(`${spec.keyVar} is not set.`);
  const images = request.images || [];
  if (images.length > GROQ_MAX_IMAGES) throw new Error(`${PROVIDER_LABELS[provider]} takes ${GROQ_MAX_IMAGES} photos at a time.`);
  const model = images.length ? GROQ_VISION_MODEL : trimmed(env[spec.modelVar]) || spec.model;
  const fetchImpl = fetchFor(options);
  const messages: { role: string; content: any }[] = [];
  if (request.system) messages.push({ role: "system", content: request.system });
  const prompt = `${request.prompt}\n\nAnswer in JSON.`;
  messages.push({
    role: "user",
    content: images.length
      ? [{ type: "text", text: prompt }, ...images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } }))]
      : prompt,
  });
  const res = await fetchImpl(spec.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages,
      temperature: request.temperature ?? 0.4,
      max_tokens: request.maxTokens ?? 1024,
      ...(images.length ? { reasoning_effort: "none" } : {}),
      ...(spec.jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`${PROVIDER_LABELS[provider]} failed (${res.status}): ${String(detail).slice(0, 200)}`);
  }
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content || "";
  if (!text.trim()) throw new Error(`${PROVIDER_LABELS[provider]} sent back an empty answer.`);
  return { provider, model, text };
}

function isPaidProvider(provider: AiProviderId): boolean {
  return provider === "deepseek" || provider === "openai" || provider === "anthropic";
}

function providerHoldReason(provider: AiProviderId, options: ProviderOptions): string | null {
  if (isPaidProvider(provider) && (options.freeOnly === true || options.allowPaid !== true)) return "paid provider not explicitly allowed";
  if (provider === "openrouter") {
    const model = trimmed(envOf(options).ASSISTANT_OPENROUTER_MODEL) || FREE_PROVIDERS.openrouter.model;
    if (!isFreeOpenRouterModel(model)) return "OpenRouter model is not on the free-only allowlist";
  }
  return options.hold?.(provider) || null;
}

function callProvider(provider: AiProviderId, request: AiRequest, options: ProviderOptions): Promise<AiResult> {
  if (request.images?.length && !["gemini", "groq", "local", "openai", "anthropic"].includes(provider)) {
    return Promise.reject(new Error(`${PROVIDER_LABELS[provider]} cannot look at photos.`));
  }
  if (provider === "gemini") return callGemini(request, options);
  if (isFreeProvider(provider)) return callFree(provider, request, options);
  if (provider === "local") return callLocal(request, options);
  if (provider === "deepseek") return callDeepSeek(request, options);
  if (provider === "openai") return callOpenAi(request, options);
  return callAnthropic(request, options);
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
    const held = providerHoldReason(provider, options);
    if (held) {
      skipped.push({ provider, reason: held });
      continue;
    }
    try {
      const result = await callProvider(provider, request, options);
      options.validateText?.(result.text);
      return skipped.length ? { ...result, skipped } : result;
    } catch (error: any) {
      skipped.push({ provider, reason: String(error?.message || error).slice(0, 200) });
    }
  }
  throw new AiUnavailableError(
    "No AI is available. Run a local model, connect a free provider, or explicitly allow a paid provider with its key configured.",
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
    const held = providerHoldReason(provider, options);
    if (held) {
      attempts.push({ provider, reason: held });
      continue;
    }
    try {
      const result = await callProvider(provider, request, options);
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
        : isFreeProvider(provider)
          ? Boolean(trimmed(env[FREE_PROVIDERS[provider].keyVar])) && (provider !== "openrouter" || isFreeOpenRouterModel(trimmed(env.ASSISTANT_OPENROUTER_MODEL) || FREE_PROVIDERS.openrouter.model))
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
      allowed: isPaidProvider(provider) ? options.allowPaid === true : true,
      order: PROVIDER_ORDER.indexOf(provider) + 1,
    };
  });
}
