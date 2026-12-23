"use strict";
// lib/shelflineClient.js
// Client for Shelfline (Joshua's Google AI Studio app) channel and draft API.
// Env: SHELFLINE_URL (base URL), SHELFLINE_KEY (API key, header X-Shelfline-Key).
// BossListers never stores YouTube tokens — Shelfline holds channel connections.
// All functions are safe to call when Shelfline is off: they return { ok: false, offline: true }.

const CACHE_TTL_MS = 5 * 60 * 1000; // cache channel list for 5 minutes
const STATS_CACHE_TTL_MS = 3 * 60 * 1000; // cache stats for 3 minutes

let channelsCache = { data: null, fetchedAt: 0 };
let statsCache = { data: null, fetchedAt: 0 };

const path = require("node:path");
const fs = require("fs-extra");
const SETTINGS_PATH = path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "shelflineSettings.json");

async function readStoredSettings() {
  try {
    const data = await fs.readJson(SETTINGS_PATH);
    return { url: data.url || "", key: data.key || "" };
  } catch { return { url: "", key: "" }; }
}

async function writeStoredSettings({ url, key }) {
  await fs.ensureDir(path.dirname(SETTINGS_PATH));
  await fs.writeJson(SETTINGS_PATH, { url, key, updatedAt: new Date().toISOString() }, { spaces: 2 });
}

function baseUrl(env = process.env) {
  const stored = env._shelflineStored || { url: "", key: "" };
  return String(env.SHELFLINE_URL || stored.url || "").replace(/\/+$/, "");
}

function apiKey(env = process.env) {
  const stored = env._shelflineStored || { url: "", key: "" };
  return String(env.SHELFLINE_KEY || stored.key || "").trim();
}

function headers(env = process.env) {
  const key = apiKey(env);
  const h = { "Content-Type": "application/json" };
  if (key) h["X-Shelfline-Key"] = key;
  return h;
}

function isConfigured(env = process.env) {
  return Boolean(baseUrl(env) && apiKey(env));
}

async function fetchJson(fetchImpl, url, opts = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...opts, signal: controller.signal, headers: { ...headers(), ...(opts.headers || {}) } });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  } catch (err) {
    return { ok: false, status: 0, error: String(err.message || err), body: {} };
  } finally {
    clearTimeout(timer);
  }
}

// Read the channel list from Shelfline GET /api/channels/list.
// Cached briefly (5 min). Returns { ok, channels, offline, cached }.
// Channels have: id, name, niche, group, connected, uploadsLeft.
async function listChannels(fetchImpl = fetch, env = process.env) {
  if (!isConfigured(env)) {
    return { ok: false, offline: true, reason: "Shelfline not configured (set SHELFLINE_URL and SHELFLINE_KEY).", channels: [] };
  }
  const now = Date.now();
  if (channelsCache.data && now - channelsCache.fetchedAt < CACHE_TTL_MS) {
    return { ok: true, channels: channelsCache.data, cached: true };
  }
  const result = await fetchJson(fetchImpl, `${baseUrl(env)}/api/channels/list`, { method: "GET" });
  if (!result.ok) {
    return { ok: false, offline: true, reason: `Shelfline channels list returned HTTP ${result.status}.`, channels: [] };
  }
  const channels = Array.isArray(result.body.channels) ? result.body.channels : [];
  channelsCache = { data: channels, fetchedAt: now };
  return { ok: true, channels, cached: false };
}

// Clear the channel cache (call after a channel connection changes).
function clearChannelsCache() {
  channelsCache = { data: null, fetchedAt: 0 };
}

// Clear the stats cache (call when fresh stats are needed right away).
function clearStatsCache() {
  statsCache = { data: null, fetchedAt: 0 };
}

// Read per-post stats from Shelfline GET /api/stats.
// Returns { ok, stats, offline, cached, reason }.
// Each stat: { draftId, site, channel, postedAt, views, likes, comments,
// watchTimeSeconds, link }. Real numbers only: when Shelfline is not
// configured or returns nothing, callers show "no stats yet".
async function getStats(fetchImpl = fetch, env = process.env) {
  if (!isConfigured(env)) {
    return { ok: false, offline: true, reason: "Shelfline not configured (set SHELFLINE_URL and SHELFLINE_KEY).", stats: [] };
  }
  const now = Date.now();
  if (statsCache.data && now - statsCache.fetchedAt < STATS_CACHE_TTL_MS) {
    return { ok: true, stats: statsCache.data, cached: true };
  }
  const result = await fetchJson(fetchImpl, `${baseUrl(env)}/api/stats`, { method: "GET" });
  if (!result.ok) {
    return { ok: false, offline: true, reason: `Shelfline stats returned HTTP ${result.status}.`, stats: [] };
  }
  const raw = Array.isArray(result.body.stats) ? result.body.stats : Array.isArray(result.body) ? result.body : [];
  const stats = raw
    .filter((s) => s && s.draftId)
    .map((s) => ({
      draftId: String(s.draftId),
      site: s.site ? String(s.site) : null,
      channel: s.channel ? String(s.channel) : null,
      postedAt: s.postedAt ? String(s.postedAt) : null,
      views: Number.isFinite(Number(s.views)) ? Number(s.views) : null,
      likes: Number.isFinite(Number(s.likes)) ? Number(s.likes) : null,
      comments: Number.isFinite(Number(s.comments)) ? Number(s.comments) : null,
      watchTimeSeconds: Number.isFinite(Number(s.watchTimeSeconds)) ? Number(s.watchTimeSeconds) : null,
      link: s.link ? String(s.link) : null,
    }));
  statsCache = { data: stats, fetchedAt: now };
  return { ok: true, stats, cached: false };
}

// POST a draft to Shelfline /api/drafts.
// Returns { ok, draftId, status, offline, error }.
// Draft fields: title, description, tags, thumbnailFrame, videoFilePath, channelId, items[], source: "bosslisters".
async function postDraft(draft, fetchImpl = fetch, env = process.env) {
  if (!isConfigured(env)) {
    return { ok: false, offline: true, reason: "Shelfline not configured. Draft saved locally; send later." };
  }
  const result = await fetchJson(fetchImpl, `${baseUrl(env)}/api/drafts`, {
    method: "POST",
    body: JSON.stringify(draft),
  });
  if (!result.ok) {
    return { ok: false, offline: false, error: `Shelfline draft POST returned HTTP ${result.status}: ${result.body.error || ""}`.trim() };
  }
  return { ok: true, draftId: result.body.id || result.body.draftId, status: result.body.status || "draft" };
}

// Poll draft status from Shelfline GET /api/drafts/:id.
// Returns { ok, status, url, error, offline }.
// status: draft | approved | published (with link) | failed (with reason)
async function getDraftStatus(draftId, fetchImpl = fetch, env = process.env) {
  if (!isConfigured(env)) {
    return { ok: false, offline: true, reason: "Shelfline not configured." };
  }
  const result = await fetchJson(fetchImpl, `${baseUrl(env)}/api/drafts/${encodeURIComponent(draftId)}`, { method: "GET" });
  if (!result.ok) {
    return { ok: false, offline: false, error: `Shelfline draft GET returned HTTP ${result.status}: ${result.body.error || ""}`.trim() };
  }
  return {
    ok: true,
    status: result.body.status || "draft",
    url: result.body.videoUrl || result.body.url || null,
    error: result.body.error || null,
  };
}

async function loadStoredSettingsIntoEnv(env = process.env) {
  const stored = await readStoredSettings();
  if (stored.url && !env.SHELFLINE_URL) env.SHELFLINE_URL = stored.url;
  if (stored.key && !env.SHELFLINE_KEY) env.SHELFLINE_KEY = stored.key;
  env._shelflineStored = stored;
  return stored;
}

module.exports = {
  listChannels,
  clearChannelsCache,
  postDraft,
  getDraftStatus,
  getStats,
  clearStatsCache,
  isConfigured,
  baseUrl,
  readStoredSettings,
  writeStoredSettings,
  loadStoredSettingsIntoEnv,
  CACHE_TTL_MS,
  STATS_CACHE_TTL_MS,
};
