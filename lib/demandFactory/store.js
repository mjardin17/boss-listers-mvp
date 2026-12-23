"use strict";
// lib/demandFactory/store.js
// File-backed draft store for the demand factory. Every record starts as a
// DRAFT and needs Joshua's Approve before anything lists or posts. Nothing
// in this file lists, posts, or publishes.

const path = require("path");
const { randomUUID } = require("node:crypto");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DIR = path.join(DATA_DIR, "demandFactory");

let initialized = false;
async function ensureInitialized() {
  if (initialized) return;
  await require("fs-extra").ensureDir(DIR);
  initialized = true;
}

function fileFor(kind) { return path.join(DIR, `${kind}.json`); }
function clone(o) { return JSON.parse(JSON.stringify(o)); }

async function readAll(kind) {
  await ensureInitialized();
  try { return await require("fs-extra").readJson(fileFor(kind)); }
  catch { return []; }
}

async function writeAll(kind, rows) {
  await ensureInitialized();
  await require("fs-extra").writeJson(fileFor(kind), rows, { spaces: 2 });
}

async function insert(kind, record) {
  const rows = await readAll(kind);
  const now = new Date().toISOString();
  const { status: _ignored, ...rest } = record;
  const row = { id: record.id || randomUUID(), status: "draft", createdAt: now, updatedAt: now, ...rest };
  rows.push(row);
  await writeAll(kind, rows);
  return clone(row);
}

async function get(kind, id) {
  const rows = await readAll(kind);
  const found = rows.find((r) => r.id === id);
  return found ? clone(found) : null;
}

async function list(kind, { tenantId, status, limit = 100 } = {}) {
  const rows = await readAll(kind);
  return rows
    .filter((r) => (!tenantId || r.tenantId === tenantId) && (!status || r.status === status))
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .slice(0, limit)
    .map(clone);
}

async function update(kind, id, updates) {
  const rows = await readAll(kind);
  const idx = rows.findIndex((r) => r.id === id);
  if (idx < 0) return null;
  rows[idx] = { ...rows[idx], ...updates, updatedAt: new Date().toISOString() };
  await writeAll(kind, rows);
  return clone(rows[idx]);
}

async function approve(kind, id) {
  return update(kind, id, { status: "approved", approvedAt: new Date().toISOString() });
}

async function markLive(kind, id, extra = {}) {
  return update(kind, id, { status: "live", ...extra });
}

module.exports = { DATA_DIR, DIR, ensureInitialized, insert, get, list, update, approve, markLive, readAll, writeAll };
