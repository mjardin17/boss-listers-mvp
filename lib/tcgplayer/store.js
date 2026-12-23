"use strict";

// lib/tcgplayer/store.js — tiny JSON persistence for the TCGplayer upload
// feature: read-back imports, SKU cache, grade list, match/consensus caches.
// Same lazy-DIR pattern as lib/store.js (DATA_DIR is not mounted at build).

const fs = require("node:fs/promises");
const path = require("node:path");

function dataDir() {
  return process.env.DATA_DIR || path.join(process.cwd(), "data");
}

function tcgDir() {
  return path.join(dataDir(), "tcgplayer");
}

async function readJson(name, fallback) {
  try {
    const raw = await fs.readFile(path.join(tcgDir(), name), "utf8");
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  } catch (error) {
    if (error && error.code === "ENOENT") return fallback;
    return fallback;
  }
}

async function writeJson(name, value) {
  await fs.mkdir(tcgDir(), { recursive: true });
  await fs.writeFile(path.join(tcgDir(), name), `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return value;
}

/** Read-modify-write helper for the tiny per-tenant records. */
async function updateJson(name, fallback, mutate) {
  const current = await readJson(name, fallback);
  const next = (await mutate(current)) ?? current;
  await writeJson(name, next);
  return next;
}

module.exports = { dataDir, tcgDir, readJson, writeJson, updateJson };
