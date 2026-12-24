// lib/localAi.js
// Local-first helpers for Ollama (localhost:11434) and Pinokio apps.
// Used by Omni-Lister to prefer free local models, then fall back to cloud.

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const PROBE_TIMEOUT_MS = 2000;
const CHAT_TIMEOUT_MS = 60_000;

const VISION_NAME_RE =
  /(vision|\bvl\b|-vl|:vl|vl-|llava|bakllava|moondream|minicpm-?v|qwen2\.?5-?vl|qwen3-?vl|qwen2-vl|pixtral|internvl|glm-?4v|granite3\.2-vision|paligemma|llama3\.2-vision|llama-3\.2-vision)/i;

// Gemma 3/4 and Llama 4 are multimodal; avoid matching gemma2 / llama3.1.
const VISION_FAMILY_RE = /(^|[:\/-])(gemma3|gemma4|llama4)([:\/-]|$)/i;
const EMBED_RE = /(embed|embedding|nomic-embed|mxbai|all-minilm|\bbge-|\be5-)/i;

const VISION_RANK = [
  /qwen3-?vl/i,
  /qwen2\.?5-?vl/i,
  /qwen2-vl/i,
  /llama3\.2-vision/i,
  /llama4/i,
  /gemma4/i,
  /gemma3/i,
  /pixtral/i,
  /llava/i,
  /moondream/i,
  /minicpm/i,
  /internvl/i,
  /glm-?4v/i,
];

const TEXT_RANK = [
  /qwen2\.5/i,
  /qwen3/i,
  /llama3\.3/i,
  /llama3\.2/i,
  /llama3\.1/i,
  /mistral/i,
  /deepseek/i,
  /phi-?4/i,
  /phi-?3/i,
  /gemma2/i,
  /gemma/i,
  /llama/i,
];

// BRIA RMBG deliberately excluded: its license bars commercial use.
const PINOKIO_BG_RE =
  /(rembg|rmbg|birefnet|background-?remov|inspyrenet|transparent-background|carvekit|u2net|photoroom)/i;
const PINOKIO_IMAGE_RE =
  /(comfyui|automatic1111|a1111|sd-?webui|stable-diffusion|forge|fooocus|invokeai|sd.?next|\bflux\b|swarmui)/i;
const PINOKIO_VIDEO_RE =
  /(hunyuan|wan\b|cogvideo|animatediff|svd|ltx-?video|videocrafter|mochi|runway|kling|framepack|ltxvideo|wan2)/i;
const PINOKIO_LLM_RE =
  /(ollama|text-generation-webui|kobold|open-webui|lmstudio|lm-studio|tabbyapi|vllm)/i;

// Well-known local AI HTTP ports. 8765 is the existing RMBG sidecar, not Pinokio.
const KNOWN_LOCAL_PORTS = [
  { port: 7860, kind: "image-gen", label: "Automatic1111 / Gradio" },
  { port: 7861, kind: "image-gen", label: "Gradio" },
  { port: 7865, kind: "image-gen", label: "Fooocus / Gradio" },
  { port: 8188, kind: "image-gen", label: "ComfyUI" },
  { port: 9090, kind: "image-gen", label: "InvokeAI" },
  { port: 5000, kind: "unknown", label: "localhost:5000" },
  { port: 7000, kind: "background-removal", label: "rembg-style" },
  { port: 7272, kind: "background-removal", label: "rembg-style" },
  { port: 42000, kind: "pinokio-host", label: "Pinokio" },
];

function ollamaBaseUrl() {
  const raw = (process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_URL).trim();
  return raw.replace(/\/+$/, "") || DEFAULT_OLLAMA_URL;
}

function modelNames(models) {
  return (models || [])
    .map((m) => (typeof m === "string" ? m : m && (m.name || m.model)))
    .filter(Boolean);
}

function hasModel(models, wanted) {
  if (!wanted) return null;
  const needle = String(wanted).trim();
  if (!needle) return null;
  const names = modelNames(models);
  const exact = names.find((n) => n === needle);
  if (exact) return exact;
  const prefix = names.find(
    (n) => n === `${needle}:latest` || n.startsWith(`${needle}:`) || n.split(":")[0] === needle
  );
  return prefix || null;
}

function isEmbedModel(name) {
  return EMBED_RE.test(name || "");
}

function isVisionModel(name) {
  if (!name || isEmbedModel(name)) return false;
  return VISION_NAME_RE.test(name) || VISION_FAMILY_RE.test(name);
}

function rankIndex(name, patterns) {
  const idx = patterns.findIndex((re) => re.test(name));
  return idx === -1 ? patterns.length : idx;
}

function preferLarger(a, b) {
  const size = (n) => {
    const m = String(n).match(/(\d+(?:\.\d+)?)\s*b\b/i);
    return m ? parseFloat(m[1]) : 0;
  };
  return size(b) - size(a) || String(a).localeCompare(String(b));
}

function pickVisionModel(models) {
  const names = modelNames(models).filter((n) => !isEmbedModel(n));
  const preferred = hasModel(names, process.env.OLLAMA_VISION_MODEL);
  if (preferred) return preferred;
  const vision = names.filter(isVisionModel);
  if (!vision.length) return null;
  vision.sort((a, b) => rankIndex(a, VISION_RANK) - rankIndex(b, VISION_RANK) || preferLarger(a, b));
  return vision[0];
}

function pickTextModel(models) {
  const names = modelNames(models).filter((n) => !isEmbedModel(n));
  const preferred = hasModel(names, process.env.OLLAMA_MODEL);
  if (preferred) return preferred;
  if (!names.length) return null;
  const textFirst = names.filter((n) => !isVisionModel(n));
  const pool = textFirst.length ? textFirst : names;
  pool.sort((a, b) => rankIndex(a, TEXT_RANK) - rankIndex(b, TEXT_RANK) || preferLarger(a, b));
  return pool[0];
}

function pickOllamaModel(models, { vision = false } = {}) {
  return vision ? pickVisionModel(models) : pickTextModel(models);
}

async function fetchWithTimeout(url, options = {}) {
  const { timeoutMs = PROBE_TIMEOUT_MS, ...rest } = options;
  return fetch(url, {
    ...rest,
    signal: rest.signal || AbortSignal.timeout(timeoutMs),
  });
}

async function probeOllama() {
  const baseUrl = ollamaBaseUrl();
  try {
    const res = await fetchWithTimeout(`${baseUrl}/api/tags`, {
      method: "GET",
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    if (!res.ok) {
      return { reachable: false, baseUrl, models: [], error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    const models = Array.isArray(data.models) ? data.models : [];
    return {
      reachable: true,
      baseUrl,
      models,
      visionModel: pickVisionModel(models),
      textModel: pickTextModel(models),
    };
  } catch (err) {
    return {
      reachable: false,
      baseUrl,
      models: [],
      visionModel: null,
      textModel: null,
      error: err && err.name === "TimeoutError" ? "timeout" : (err && err.message) || "unreachable",
    };
  }
}

function stripBase64(imageBase64) {
  if (!imageBase64 || typeof imageBase64 !== "string") return null;
  const trimmed = imageBase64.trim();
  const comma = trimmed.indexOf(",");
  if (trimmed.startsWith("data:") && comma !== -1) {
    return trimmed.slice(comma + 1).replace(/\s+/g, "");
  }
  return trimmed.replace(/\s+/g, "");
}

async function chatOllama({ model, prompt, imageBase64, timeoutMs = CHAT_TIMEOUT_MS } = {}) {
  if (!model || !prompt) {
    throw new Error("model and prompt are required");
  }
  const baseUrl = ollamaBaseUrl();
  const message = { role: "user", content: prompt };
  const raw = stripBase64(imageBase64);
  if (raw) message.images = [raw];

  const res = await fetchWithTimeout(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    timeoutMs,
    body: JSON.stringify({
      model,
      messages: [message],
      stream: false,
      format: "json",
      options: { temperature: 0.2 },
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Ollama chat failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data && data.message && data.message.content;
  if (!text || typeof text !== "string") {
    throw new Error("Ollama returned an empty response");
  }
  return text;
}

function defaultPinokioHomes() {
  const homes = [];
  if (process.env.PINOKIO_HOME && process.env.PINOKIO_HOME.trim()) {
    homes.push(process.env.PINOKIO_HOME.trim());
  }
  const configPath = path.join(os.homedir(), ".pinokio", "config.json");
  try {
    if (fs.existsSync(configPath)) {
      const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (cfg && cfg.home) homes.push(String(cfg.home));
    }
  } catch {
    // ignore unreadable config
  }
  if (process.platform === "win32") homes.push("C:\\pinokio");
  homes.push(path.join(os.homedir(), "pinokio"));
  return [...new Set(homes.map((h) => path.resolve(h)))];
}

function resolvePinokioHome() {
  const configured = defaultPinokioHomes();
  const existing = configured.find((h) => {
    try {
      return fs.existsSync(h);
    } catch {
      return false;
    }
  });
  return {
    home: existing || configured[0] || null,
    homeExists: Boolean(existing),
    candidates: configured,
  };
}

function classifyPinokioApp(name, meta = {}) {
  const hay = `${name} ${meta.title || ""} ${meta.description || ""}`;
  if (PINOKIO_BG_RE.test(hay)) return "background-removal";
  if (PINOKIO_VIDEO_RE.test(hay)) return "video";
  if (PINOKIO_IMAGE_RE.test(hay)) return "image-gen";
  if (PINOKIO_LLM_RE.test(hay)) return "llm";
  return "other";
}

function readPinokioMeta(appDir) {
  const meta = {};
  for (const file of ["pinokio.json", "info.json", "config.json"]) {
    const full = path.join(appDir, file);
    try {
      if (!fs.existsSync(full)) continue;
      const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
      if (parsed && typeof parsed === "object") {
        if (parsed.title) meta.title = String(parsed.title);
        if (parsed.name) meta.name = String(parsed.name);
        if (parsed.description) meta.description = String(parsed.description);
        if (parsed.version) meta.version = String(parsed.version);
      }
    } catch {
      // skip invalid json
    }
  }
  const jsPath = path.join(appDir, "pinokio.js");
  try {
    if (fs.existsSync(jsPath)) {
      const src = fs.readFileSync(jsPath, "utf8").slice(0, 8000);
      const title = src.match(/\btitle\s*:\s*["'`]([^"'`]+)["'`]/);
      const description = src.match(/\bdescription\s*:\s*["'`]([^"'`]+)["'`]/);
      if (title && !meta.title) meta.title = title[1];
      if (description && !meta.description) meta.description = description[1];
    }
  } catch {
    // never eval pinokio.js
  }
  return meta;
}

async function probePort(port) {
  const urls = [`http://127.0.0.1:${port}/`, `http://127.0.0.1:${port}`];
  for (const url of urls) {
    try {
      const res = await fetchWithTimeout(url, { method: "GET", timeoutMs: PROBE_TIMEOUT_MS });
      return { port, live: true, status: res.status, url: `http://127.0.0.1:${port}` };
    } catch {
      // try next
    }
  }
  return { port, live: false };
}

async function discoverPinokioApps() {
  const { home, homeExists, candidates } = resolvePinokioHome();
  const apps = [];
  if (homeExists && home) {
    const apiDir = path.join(home, "api");
    try {
      if (fs.existsSync(apiDir)) {
        const entries = fs.readdirSync(apiDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
          const appDir = path.join(apiDir, entry.name);
          const meta = readPinokioMeta(appDir);
          const kind = classifyPinokioApp(entry.name, meta);
          apps.push({
            id: entry.name,
            dir: appDir,
            kind,
            heavy: kind === "video",
            title: meta.title || meta.name || entry.name,
            description: meta.description || null,
          });
        }
      }
    } catch (err) {
      // unreadable api dir
      return { home, homeExists, candidates, apps, livePorts: [], error: err.message };
    }
  }

  const livePorts = [];
  for (const known of KNOWN_LOCAL_PORTS) {
    const probed = await probePort(known.port);
    if (probed.live) {
      livePorts.push({
        port: known.port,
        kind: known.kind,
        label: known.label,
        status: probed.status,
        url: probed.url,
      });
    }
  }

  return { home, homeExists, candidates, apps, livePorts };
}

function extractJsonObject(text) {
  if (!text || typeof text !== "string") {
    throw new Error("empty model response");
  }
  let clean = text.trim();
  if (clean.startsWith("```json")) {
    clean = clean.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  } else if (clean.startsWith("```")) {
    clean = clean.replace(/^```\s*/i, "").replace(/```$/i, "").trim();
  }
  try {
    return JSON.parse(clean);
  } catch {
    const start = clean.indexOf("{");
    const end = clean.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(clean.slice(start, end + 1));
    }
    throw new Error("Could not parse JSON from model response");
  }
}

async function tryPinokioRemoveBg({ imageBase64, inputPath, outputPath } = {}) {
  if (!outputPath) return null;
  const { apps, livePorts } = await discoverPinokioApps();
  const bgPorts = livePorts.filter((p) => p.kind === "background-removal");
  const hasBgApp = apps.some((a) => a.kind === "background-removal");
  if (!bgPorts.length && !hasBgApp) return null;

  let bytes = null;
  if (imageBase64) {
    bytes = Buffer.from(stripBase64(imageBase64), "base64");
  } else if (inputPath && fs.existsSync(inputPath)) {
    bytes = fs.readFileSync(inputPath);
  }
  if (!bytes || !bytes.length) return null;

  const endpoints = [];
  for (const p of bgPorts) {
    endpoints.push(`${p.url}/api/remove`, `${p.url}/remove`, `${p.url}/remove-bg`);
  }
  // If a rembg-style app is installed but we didn't classify a live port,
  // try the two most common rembg ports anyway (already probed; only if live).
  for (const url of endpoints) {
    try {
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes,
        timeoutMs: CHAT_TIMEOUT_MS,
      });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 32) continue;
      // PNG or WebP magic; skip JSON error bodies.
      const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      const isWebp = buf.slice(0, 4).toString("ascii") === "RIFF";
      const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
      if (!isPng && !isWebp && !isJpeg) continue;
      fs.writeFileSync(outputPath, buf);
      return { ok: true, provider: "pinokio", bytes: buf.length };
    } catch {
      // try next endpoint
    }
  }
  return null;
}

async function getLocalAiStatus() {
  const ollama = await probeOllama();
  const pinokio = await discoverPinokioApps();
  return {
    ollama: {
      baseUrl: ollama.baseUrl,
      reachable: ollama.reachable,
      error: ollama.error || null,
      models: modelNames(ollama.models),
      visionModel: ollama.visionModel || null,
      textModel: ollama.textModel || null,
    },
    pinokio: {
      home: pinokio.home,
      homeExists: pinokio.homeExists,
      apps: (pinokio.apps || []).map((a) => ({
        id: a.id,
        title: a.title,
        kind: a.kind,
        heavy: Boolean(a.heavy),
        description: a.description,
      })),
      livePorts: pinokio.livePorts || [],
    },
  };
}

module.exports = {
  ollamaBaseUrl,
  probeOllama,
  pickVisionModel,
  pickTextModel,
  pickOllamaModel,
  chatOllama,
  extractJsonObject,
  resolvePinokioHome,
  discoverPinokioApps,
  tryPinokioRemoveBg,
  getLocalAiStatus,
  isVisionModel,
};
