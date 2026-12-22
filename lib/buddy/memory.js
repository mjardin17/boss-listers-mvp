"use strict";

// The existing Buddy lesson ledger remains the source of behavioral rules.
// This adds Supabase-backed facts and episodic task/sale/price history beside it.
const { createClient } = require("@supabase/supabase-js");
const DEFAULT_MODEL = "nomic-embed-text";
const SAFE_KINDS = new Set(["fact", "rule", "task", "result", "sale", "price", "proposal"]);
const SECRET_RE = /\b(password|passcode|one.?time code|verification code|cvv|cvc|api[_-]?key|access[_-]?token|refresh[_-]?token)\b|(?:\d[ -]?){13,19}/i;
const OLLAMA_BASE = (env = process.env) => String(env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
const memoryClient = (env = process.env) => createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

function cleanText(value, max = 1400) {
  const text = String(value || "").replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[email]").replace(/(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/g, "[phone]").replace(/\s+/g, " ").trim().slice(0, max);
  if (SECRET_RE.test(text)) throw new Error("Buddy memory cannot store passwords, codes, payment details, or secret keys.");
  return text;
}
function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return -1;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += Number(a[i]) * Number(b[i]); aa += Number(a[i]) ** 2; bb += Number(b[i]) ** 2; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : -1;
}
async function readModelTags({ env = process.env, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${OLLAMA_BASE(env)}/api/tags`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Ollama model check failed (HTTP ${res.status}).`);
  const body = await res.json();
  return (body.models || []).map((m) => m.name || m.model).filter(Boolean);
}
function hasModel(models, name) { return models.some((m) => m === name || m === `${name}:latest` || m.startsWith(`${name}:`)); }
async function ensureEmbeddingModel({ env = process.env, fetchImpl = fetch, model = DEFAULT_MODEL, timeoutMs = 600_000 } = {}) {
  let models = await readModelTags({ env, fetchImpl });
  if (hasModel(models, model)) return { model: models.find((m) => hasModel([m], model)), pulled: false };
  const res = await fetchImpl(`${OLLAMA_BASE(env)}/api/pull`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: model, stream: true }), signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Ollama could not download ${model} (HTTP ${res.status}).`);
  if (res.body?.getReader) {
    const reader = res.body.getReader();
    while (true) { const { done } = await reader.read(); if (done) break; }
  } else if (typeof res.text === "function") await res.text();
  models = await readModelTags({ env, fetchImpl });
  if (!hasModel(models, model)) throw new Error(`Ollama finished downloading ${model}, but it is not listed yet.`);
  return { model: models.find((m) => hasModel([m], model)), pulled: true };
}
async function embedText(text, { env = process.env, fetchImpl = fetch, model = DEFAULT_MODEL, ensure = true } = {}) {
  if (ensure) await ensureEmbeddingModel({ env, fetchImpl, model });
  const res = await fetchImpl(`${OLLAMA_BASE(env)}/api/embed`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, input: cleanText(text, 4000) }), signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`Local memory embedding failed (HTTP ${res.status}).`);
  const data = await res.json();
  const vector = data.embeddings?.[0] || data.embedding;
  if (!Array.isArray(vector) || !vector.length || vector.some((n) => !Number.isFinite(Number(n)))) throw new Error("Ollama returned an invalid memory embedding.");
  return vector.map(Number);
}
async function writeMemory({ tenantId, kind, content, metadata = {}, db, env = process.env, fetchImpl = fetch, makeEmbedding = embedText, at = new Date().toISOString() } = {}) {
  if (!tenantId) throw new Error("A tenant is required to save Buddy memory.");
  if (!SAFE_KINDS.has(kind)) throw new Error("Unknown Buddy memory type.");
  const text = cleanText(content);
  if (!text) throw new Error("Write something for Buddy to remember.");
  const embedding = await makeEmbedding(text, { env, fetchImpl });
  const client = db || memoryClient(env);
  const { data, error } = await client.from("buddy_memory").insert({ tenant_id: tenantId, kind, content: text, embedding, metadata, created_at: at }).select("id,kind,content,metadata,created_at").single();
  if (error) throw new Error("Buddy memory could not be saved. Apply the additive Buddy memory migration.");
  return data;
}
async function listMemory({ tenantId, db, env = process.env, limit = 300 } = {}) {
  if (!tenantId) throw new Error("A tenant is required to read Buddy memory.");
  const client = db || memoryClient(env);
  const { data, error } = await client.from("buddy_memory").select("id,kind,content,embedding,metadata,created_at").eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(Math.min(500, Math.max(1, limit)));
  if (error) throw new Error("Buddy memory could not be loaded.");
  return data || [];
}
async function findRelevantMemory(query, { tenantId, db, env = process.env, fetchImpl = fetch, makeEmbedding = embedText, limit = 8, maxRows = 400 } = {}) {
  if (!tenantId) return [];
  const rows = await listMemory({ tenantId, db, env, limit: maxRows });
  if (!rows.length) return [];
  let queryVector;
  try { queryVector = await makeEmbedding(cleanText(query, 1200), { env, fetchImpl }); } catch { queryVector = null; }
  const terms = new Set(cleanText(query, 1200).toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  return rows.map((row) => {
    const score = queryVector && Array.isArray(row.embedding) ? cosine(queryVector, row.embedding) : -1;
    const lower = row.content.toLowerCase();
    const lexical = [...terms].filter((term) => lower.includes(term)).length / Math.max(1, terms.size);
    const age = Math.max(0, Date.now() - Date.parse(row.created_at || 0));
    const recency = 0.025 * Math.exp(-age / (120 * 86400000));
    return { ...row, _score: score >= 0 ? score * 0.85 + lexical * 0.13 + recency : lexical + recency };
  }).sort((a, b) => b._score - a._score).slice(0, limit).map(({ _score, ...row }) => row);
}
async function patchMemory({ tenantId, id, patch, db, env = process.env } = {}) {
  if (!tenantId || !id) throw new Error("A memory item is required.");
  const client = db || memoryClient(env);
  const { data, error } = await client.from("buddy_memory").update(patch || {}).eq("tenant_id", tenantId).eq("id", id).select("id,kind,content,metadata,created_at").single();
  if (error) throw new Error("Buddy memory could not be updated.");
  return data;
}
async function removeMemory({ tenantId, id, db, env = process.env } = {}) {
  if (!tenantId || !id) throw new Error("A memory item is required.");
  const client = db || memoryClient(env);
  const { error } = await client.from("buddy_memory").delete().eq("tenant_id", tenantId).eq("id", id);
  if (error) throw new Error("Buddy memory could not be deleted.");
  return true;
}
async function recordOutcome({ tenantId, task, result, status = "done", source = "browser-task", metadata = {}, ...deps } = {}) {
  const cleanTask = cleanText(task, 500);
  const cleanResult = cleanText(result, 900);
  return writeMemory({ kind: status === "failed" ? "result" : source === "price-change" ? "price" : "task", content: `${source} ${status}: ${cleanTask}. Result: ${cleanResult}`, metadata: { source, status, ...metadata }, ...deps, tenantId });
}
async function persistLesson({ tenantId, lesson, ...deps } = {}) {
  if (!lesson?.text) return null;
  return writeMemory({ tenantId, kind: "rule", content: `${lesson.kind}: ${lesson.text}`, metadata: { lessonText: lesson.text, enteredBy: "buddy-learning" }, ...deps });
}
async function recordFailureRule({ tenantId, task, result, ...deps } = {}) {
  const text = cleanText(`Avoid repeating ${String(task || "that task").slice(0, 80)} without fixing this failure: ${String(result || "it failed").slice(0, 120)}.`, 300);
  const { saveLesson } = require("./lessons.ts");
  const added = saveLesson({ kind: "avoid", text }).added;
  if (added && tenantId) await persistLesson({ tenantId, lesson: added, ...deps });
  return added;
}
function memoryPrompt(rows = []) {
  return rows.slice(0, 8).map((row) => `- [${row.kind}] ${row.content}`).join("\n");
}
module.exports = { DEFAULT_MODEL, SAFE_KINDS, cleanText, cosine, ensureEmbeddingModel, embedText, writeMemory, listMemory, findRelevantMemory, patchMemory, removeMemory, recordOutcome, persistLesson, recordFailureRule, memoryPrompt, hasModel };
