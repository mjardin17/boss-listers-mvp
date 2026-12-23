"use strict";
// lib/publishMcp/store.js
// Queue store behind the Publish MCP server. EVERY item created by an MCP
// agent starts as a draft (approved: false). Only Joshua sets the approval
// flag, through his own API/page (approveItem) — no MCP tool can approve.
// Stored in DATA_DIR/publishMcpQueue.json (gitignored, like the other stores).

const fs = require("fs-extra");
const path = require("path");
const { randomUUID } = require("node:crypto");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "publishMcpQueue.json");

const STATUSES = ["draft", "scheduled", "approved", "published", "failed", "skipped"];

function emptyState() {
  return { items: [], updatedAt: new Date().toISOString() };
}

async function readState() {
  try {
    const state = await fs.readJson(DB_PATH);
    if (state && Array.isArray(state.items)) return state;
    return emptyState();
  } catch {
    return emptyState();
  }
}

async function writeState(state) {
  state.updatedAt = new Date().toISOString();
  await fs.ensureDir(DATA_DIR);
  await fs.writeJson(DB_PATH, state, { spaces: 2 });
  return state;
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function clip(v, n) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
}

/** Create a queue item. Always approved: false — agents can never approve. */
async function insertItem({ tool, kind = "post", title, sites = [], caption = null, videoUrl = null, draftId = null, scheduledFor = null, meta = {} }) {
  const state = await readState();
  const now = new Date().toISOString();
  const item = {
    id: `pm-${randomUUID().slice(0, 12)}`,
    tool: clip(tool, 40),
    kind: kind === "schedule" ? "schedule" : "post",
    title: clip(title, 120),
    sites: (Array.isArray(sites) ? sites : []).map((s) => clip(s, 30)),
    caption: caption == null ? null : String(caption).slice(0, 2000),
    videoUrl: videoUrl == null ? null : String(videoUrl).slice(0, 500),
    draftId: draftId == null ? null : clip(draftId, 80),
    status: kind === "schedule" ? "scheduled" : "draft",
    approved: false,
    approval: null, // { by, at } — only Joshua, only via approveItem
    scheduledFor: scheduledFor || null,
    meta: meta && typeof meta === "object" ? meta : {},
    results: [],
    createdAt: now,
    updatedAt: now,
  };
  state.items.unshift(item);
  if (state.items.length > 500) state.items = state.items.slice(0, 500);
  await writeState(state);
  return clone(item);
}

async function getItem(itemId) {
  const state = await readState();
  return clone(state.items.find((i) => i.id === String(itemId)) || null);
}

async function listItems({ status, limit = 50 } = {}) {
  const state = await readState();
  let items = state.items;
  if (status) items = items.filter((i) => i.status === status);
  return clone(items.slice(0, Math.max(1, Math.min(200, Number(limit) || 50))));
}

/**
 * Joshua's approval flag. Called ONLY from his own API (owner session) —
 * never from the MCP server, so agents can never approve for him.
 */
async function approveItem(itemId, { approved = true, by = "joshua" } = {}) {
  const state = await readState();
  const item = state.items.find((i) => i.id === String(itemId));
  if (!item) return null;
  item.approved = Boolean(approved);
  item.approval = approved ? { by: clip(by, 40), at: new Date().toISOString() } : null;
  item.status = approved ? "approved" : item.kind === "schedule" ? "scheduled" : "draft";
  item.updatedAt = new Date().toISOString();
  await writeState(state);
  return clone(item);
}

/** Record per-site execution results on an item. */
async function recordResults(itemId, results = [], { status } = {}) {
  const state = await readState();
  const item = state.items.find((i) => i.id === String(itemId));
  if (!item) return null;
  item.results = Array.isArray(results) ? results : [];
  if (status && STATUSES.includes(status)) item.status = status;
  item.updatedAt = new Date().toISOString();
  await writeState(state);
  return clone(item);
}

/** Scheduled items whose time has come (still unapproved ones stay drafts). */
async function dueScheduled(now = new Date()) {
  const state = await readState();
  const ms = now instanceof Date ? now.getTime() : Date.parse(now) || Date.now();
  return clone(
    state.items.filter(
      (i) =>
        i.kind === "schedule" &&
        i.status === "scheduled" &&
        i.approved === true &&
        i.scheduledFor &&
        Date.parse(i.scheduledFor) <= ms
    )
  );
}

module.exports = {
  DB_PATH,
  STATUSES,
  insertItem,
  getItem,
  listItems,
  approveItem,
  recordResults,
  dueScheduled,
};
