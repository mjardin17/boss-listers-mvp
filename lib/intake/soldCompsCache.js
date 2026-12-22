// lib/intake/soldCompsCache.js
// Disk cache for SoldComps graded-card lookups, keyed by (card id, grader,
// grade). Never looks the same thing up twice within the refresh age.
//
// Default refresh age: 30 days. A cached price is shown with "price from
// <date>" so Joshua knows how fresh it is. A refresh spends credits only when
// he taps it (see pages/api/card-brain/gradedFinder.js).
//
// Cache files live in SOLDCOMPS_CACHE_DIR (default data/soldcomps-cache/),
// which is git-ignored like the rest of data/. One JSON file per lookup.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_CACHE_DIR = path.join(process.cwd(), "data", "soldcomps-cache");
const DEFAULT_REFRESH_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function cacheDir() {
  return process.env.SOLDCOMPS_CACHE_DIR || DEFAULT_CACHE_DIR;
}

function cacheFile(cardId, grader, grade) {
  const safe = crypto.createHash("sha256").update(`${String(cardId)}|${String(grader)}|${String(grade)}`).digest("hex");
  return path.join(cacheDir(), `${safe}.json`);
}

function parseDate(value) {
  const t = value == null ? null : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

function readCachedGrade({ cardId, grader, grade, maxAgeMs = DEFAULT_REFRESH_AGE_MS, now = Date.now() } = {}) {
  const file = cacheFile(cardId, grader, grade);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return { hit: false, stale: false, result: null, ageDays: null, fetchedAt: null };
  }
  let entry;
  try {
    entry = JSON.parse(raw);
  } catch {
    return { hit: false, stale: false, result: null, ageDays: null, fetchedAt: null };
  }
  const fetchedAt = entry.fetchedAt || null;
  const fetchedMs = parseDate(fetchedAt);
  const ageDays = fetchedMs == null ? null : Math.max(0, (now - fetchedMs) / 86400000);
  const stale = fetchedMs == null || now - fetchedMs > maxAgeMs;
  return {
    hit: true,
    stale,
    result: entry.result || null,
    ageDays: ageDays == null ? null : Math.round(ageDays * 10) / 10,
    fetchedAt,
    creditsCharged: entry.creditsCharged || null,
  };
}

function writeCachedGrade({ cardId, grader, grade, result, fetchedAt = new Date().toISOString(), creditsCharged = null } = {}) {
  fs.mkdirSync(cacheDir(), { recursive: true });
  const file = cacheFile(cardId, grader, grade);
  const entry = { cardId, grader, grade, fetchedAt, creditsCharged, result };
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entry, null, 2), "utf8");
  fs.renameSync(tmp, file);
  return entry;
}

function clearCachedGrade({ cardId, grader, grade } = {}) {
  try {
    fs.unlinkSync(cacheFile(cardId, grader, grade));
    return true;
  } catch {
    return false;
  }
}

function listCachedGrades() {
  try {
    const files = fs.readdirSync(cacheDir()).filter((f) => f.endsWith(".json"));
    return files.map((f) => {
      try {
        const entry = JSON.parse(fs.readFileSync(path.join(cacheDir(), f), "utf8"));
        return { cardId: entry.cardId, grader: entry.grader, grade: entry.grade, fetchedAt: entry.fetchedAt };
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

module.exports = {
  cacheDir,
  DEFAULT_REFRESH_AGE_MS,
  readCachedGrade,
  writeCachedGrade,
  clearCachedGrade,
  listCachedGrades,
};
