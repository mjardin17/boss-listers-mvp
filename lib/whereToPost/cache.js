// lib/whereToPost/cache.js
// Finder results are cached 7 days per item type (data/whereToPostCache.json)
// so searches stay cheap. A Refresh bypasses the cache and re-searches.
// Nothing in the cache is ever shown without its cachedAt timestamp.

const fs = require("fs-extra");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "whereToPostCache.json");
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

function emptyCache() {
  return { entries: {} };
}

/** Pure: get a fresh (within ttl) cache entry or null. */
function readCache(cache, key, { now = new Date(), ttlMs = TTL_MS } = {}) {
  const entry = cache?.entries?.[key];
  if (!entry || !entry.at) return null;
  const age = now.getTime() - new Date(entry.at).getTime();
  if (!Number.isFinite(age) || age < 0 || age > ttlMs) return null;
  return entry;
}

/** Pure: store a cache entry stamped with `now`. */
function writeCache(cache, key, value, { now = new Date() } = {}) {
  const entries = { ...(cache?.entries || {}) };
  entries[key] = { at: now.toISOString(), value };
  return { ...emptyCache(), entries };
}

/** Pure: drop entries older than the TTL (housekeeping on save). */
function pruneCache(cache, { now = new Date(), ttlMs = TTL_MS } = {}) {
  const entries = {};
  for (const [key, entry] of Object.entries(cache?.entries || {})) {
    const age = now.getTime() - new Date(entry.at).getTime();
    if (Number.isFinite(age) && age >= 0 && age <= ttlMs) entries[key] = entry;
  }
  return { ...emptyCache(), entries };
}

async function loadCache() {
  await fs.ensureDir(DATA_DIR);
  if (!(await fs.pathExists(DB_PATH))) return emptyCache();
  try {
    return await fs.readJson(DB_PATH);
  } catch {
    return emptyCache();
  }
}

async function saveCache(cache) {
  await fs.ensureDir(DATA_DIR);
  await fs.writeJson(DB_PATH, cache, { spaces: 2 });
}

module.exports = { DB_PATH, TTL_MS, emptyCache, readCache, writeCache, pruneCache, loadCache, saveCache };
