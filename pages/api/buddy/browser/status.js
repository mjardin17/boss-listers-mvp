const { requireOwnerSession } = require("../../../../lib/requireSession");
const { listLocalModels, providerStatus } = require("../../../../lib/assistant/providerRouter");
const { pickOllamaModel } = require("../../../../lib/localAi");

const MODELS = [
  { id: "qwen2.5:7b", job: "Browser planning and reasoning" },
  { id: "qwen2.5vl:3b", job: "Looking at browser screenshots" },
  { id: "llama3.2:3b", job: "Fast small tasks" },
  { id: "phi4-mini", job: "Fast small tasks" },
  { id: "gemma3:4b", job: "Installed local model" },
  { id: "llama3", job: "Installed local model" },
  { id: "dolphin3:8b", job: "Installed local model" },
];

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  let models = [];
  let reachable = false;
  try { models = await listLocalModels(); reachable = true; } catch {}
  const contains = (base) => models.some((name) => name.toLowerCase() === base.toLowerCase() || name.toLowerCase() === `${base.toLowerCase()}:latest` || name.toLowerCase().startsWith(`${base.toLowerCase()}:`));
  const providers = providerStatus({ allowPaid: false, env: process.env })
    .filter((row) => ["gemini", "groq", "openrouter"].includes(row.provider))
    .map(({ provider, label, ready }) => ({ provider, label, ready }));
  return res.status(200).json({
    ok: true,
    ollama: { reachable, baseUrl: process.env.OLLAMA_BASE_URL || "http://localhost:11434", thinkingModel: pickOllamaModel(models), visionModel: pickOllamaModel(models, { vision: true }) },
    models: MODELS.map((model) => ({ ...model, installed: contains(model.id), available: reachable && contains(model.id) })),
    otherInstalled: models.filter((name) => !MODELS.some((model) => contains(model.id) && name.toLowerCase().startsWith(model.id.toLowerCase().split(":")[0]))),
    cloudFallbacks: providers,
    paidModels: { allowed: false, note: "Buddy's browser task chain does not call paid providers." },
  });
}
