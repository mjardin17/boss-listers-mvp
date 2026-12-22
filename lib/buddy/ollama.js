"use strict";

const { spawn: nodeSpawn, spawnSync } = require("node:child_process");

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function localOllamaUrl(env = process.env) {
  return String(env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
}

function isLoopbackUrl(value) {
  try { return ["localhost", "127.0.0.1", "::1"].includes(new URL(value).hostname); } catch { return false; }
}

async function probeOllama({ url = localOllamaUrl(), fetchImpl = globalThis.fetch } = {}) {
  try {
    const response = await fetchImpl(`${url}/api/tags`, { signal: AbortSignal.timeout(1200) });
    if (!response.ok) return { reachable: false, models: [] };
    const data = await response.json();
    return { reachable: true, models: Array.isArray(data?.models) ? data.models : [] };
  } catch { return { reachable: false, models: [] }; }
}

/** Start Ollama only when its local service is down and the executable is present. */
async function ensureOllama({
  env = process.env,
  probe = () => probeOllama({ url: localOllamaUrl(env) }),
  installed = () => {
    try { return spawnSync("ollama", ["--version"], { stdio: "ignore", timeout: 2000 }).status === 0; }
    catch { return false; }
  },
  spawn = nodeSpawn,
  sleep = sleepDefault,
  attempts = 12,
  intervalMs = 500,
} = {}) {
  let state = await probe();
  if (state.reachable) return { ...state, started: false, installed: true };
  if (!isLoopbackUrl(localOllamaUrl(env)) || !installed()) return { ...state, started: false, installed: false };
  let child;
  try {
    child = spawn("ollama", ["serve"], { detached: true, windowsHide: true, stdio: "ignore" });
    child?.on?.("error", () => {});
    child?.unref?.();
  } catch { return { ...state, started: false, installed: true }; }
  for (let i = 0; i < attempts; i += 1) {
    await sleep(intervalMs);
    state = await probe();
    if (state.reachable) return { ...state, started: true, installed: true };
  }
  return { ...state, started: true, installed: true };
}

module.exports = { ensureOllama, probeOllama, localOllamaUrl, isLoopbackUrl };
