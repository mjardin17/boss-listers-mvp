// lib/whereToPost/registry.js
// The destination registry: everything the finder and Joshua save, in one
// editable store (DATA_DIR/whereToPostRegistry.json, gitignored like the
// store pattern in lib/store.js). Seed entries from the verified research
// are merged in on load; Joshua's own additions, joins, posts and results
// live only in the store file — never in git.
//
// Every destination starts joined = false (Joshua has not joined any
// community yet). Nothing posts by itself: this module only records what
// Joshua taps ("I joined", "I posted it") and the results he enters.

const fs = require("fs-extra");
const path = require("path");
const crypto = require("crypto");

const { seedDestinations } = require("./seed");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "whereToPostRegistry.json");

function newId(name) {
  const base = String(name || "dest").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "dest";
  return `${base}_${crypto.randomBytes(3).toString("hex")}`;
}

function emptyState() {
  return { destinations: {}, history: [], addedAt: new Date().toISOString() };
}

/** Pure: seed merged with any stored state. Stored rows win on conflicts. */
function mergeState(stored) {
  const state = emptyState();
  for (const dest of seedDestinations()) {
    state.destinations[dest.id] = normalizeDest(dest);
  }
  if (stored && typeof stored === "object") {
    if (stored.history && Array.isArray(stored.history)) state.history = stored.history;
    const rows = stored.destinations || {};
    for (const [id, row] of Object.entries(rows)) {
      if (!row || typeof row !== "object") continue;
      if (state.destinations[id]) {
        // User edits overlay the seed; joined/last_posted/results always kept.
        state.destinations[id] = { ...state.destinations[id], ...row, id };
      } else {
        state.destinations[id] = normalizeDest({ ...row, id });
      }
    }
  }
  for (const dest of Object.values(state.destinations)) {
    if (typeof dest.joined !== "boolean") dest.joined = false;
    if (!Array.isArray(dest.results)) dest.results = [];
    if (!("last_posted_at" in dest)) dest.last_posted_at = null;
  }
  return state;
}

/** Pure: give a destination every field the recommender expects. */
function normalizeDest(dest) {
  const d = { ...dest };
  d.id = String(d.id || newId(d.name));
  d.platform = String(d.platform || "other").toLowerCase();
  d.name = String(d.name || "").trim();
  d.url = String(d.url || "").trim();
  d.product_types = Array.isArray(d.product_types) ? d.product_types : [];
  d.audience_note = String(d.audience_note || "");
  d.rules_note = String(d.rules_note || "");
  d.allows_selling = ["yes", "no", "unknown"].includes(d.allows_selling) ? d.allows_selling : "unknown";
  d.allows_video = ["yes", "no", "unknown"].includes(d.allows_video) ? d.allows_video : "unknown";
  d.best_post_type = String(d.best_post_type || "unknown");
  d.cadence_limit = String(d.cadence_limit || "unknown");
  d.cadence_days = Number.isFinite(d.cadence_days) ? d.cadence_days : null;
  d.joined = d.joined === true; // default false — no assumed memberships
  d.needsJoin = d.needsJoin !== false; // default true
  d.last_posted_at = d.last_posted_at || null;
  d.results = Array.isArray(d.results) ? d.results : [];
  d.source = String(d.source || "added by Joshua");
  return d;
}

/**
 * Pure: add a destination from the Add form. Required: name + link.
 * Rules are optional; without them allows_selling stays "unknown" and the
 * UI will say "check the group rules first". joined always starts false.
 */
function applyAdd(state, input) {
  const name = String(input?.name || "").trim();
  const url = String(input?.url || "").trim();
  if (!name || !url) return { ok: false, error: "A destination needs a name and a link." };
  if (!/^https?:\/\/\S+$/i.test(url)) return { ok: false, error: "The link must start with http:// or https://." };

  const platform = String(input.platform || "other").toLowerCase().trim();
  const rules = String(input.rules_note || input.rules || "").trim();
  const allowsSelling = rules
    ? (["yes", "no", "unknown"].includes(input.allows_selling) ? input.allows_selling : "unknown")
    : "unknown";

  const dest = normalizeDest({
    id: newId(name),
    platform,
    name,
    url,
    product_types: Array.isArray(input.product_types) ? input.product_types.filter((t) => typeof t === "string") : [],
    audience_note: String(input.audience_note || ""),
    rules_note: rules,
    allows_selling: allowsSelling,
    allows_video: input.allows_video || "unknown",
    best_post_type: String(input.best_post_type || "unknown"),
    cadence_limit: String(input.cadence_limit || "unknown"),
    cadence_days: Number.isFinite(input.cadence_days) ? input.cadence_days : null,
    joined: false,
    needsJoin: input.needsJoin !== false,
    source: "added by Joshua",
  });
  const next = { ...state, destinations: { ...state.destinations, [dest.id]: dest } };
  return { ok: true, destination: dest, state: next };
}

/** Pure: Joshua tapped "I joined". */
function applyJoin(state, id, at = new Date().toISOString()) {
  const dest = state.destinations[id];
  if (!dest) return { ok: false, error: "No such destination." };
  const next = {
    ...state,
    destinations: { ...state.destinations, [id]: { ...dest, joined: true, joined_at: at } },
    history: [...state.history, { at, type: "joined", destinationId: id, name: dest.name }],
  };
  return { ok: true, destination: next.destinations[id], state: next };
}

/**
 * Pure: Joshua tapped "I posted it". Records the post; nothing was sent by
 * the app. `productType` ties the post to a type for ranking.
 */
function applyPosted(state, id, { at = new Date().toISOString(), productType = "", captionVar = null } = {}) {
  const dest = state.destinations[id];
  if (!dest) return { ok: false, error: "No such destination." };
  const next = {
    ...state,
    destinations: {
      ...state.destinations,
      [id]: { ...dest, last_posted_at: at, last_posted_product_type: productType || dest.last_posted_product_type || "" },
    },
    history: [
      ...state.history,
      { at, type: "posted", destinationId: id, name: dest.name, productType: productType || "", captionVar },
    ],
  };
  return { ok: true, destination: next.destinations[id], state: next };
}

/**
 * Pure: record a result Joshua entered (views, saves, messages, sale) —
 * real numbers only; missing fields stay null, never zero-guessed.
 */
function applyResult(state, id, result, at = new Date().toISOString()) {
  const dest = state.destinations[id];
  if (!dest) return { ok: false, error: "No such destination." };
  const num = (v) => (v === undefined || v === null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
  const row = {
    at,
    product_type: String(result?.product_type || ""),
    views: num(result?.views),
    saves: num(result?.saves),
    messages: num(result?.messages),
    sale: result?.sale === true || Number(result?.sale) > 0 ? (Number(result?.sale) > 0 ? Number(result.sale) : true) : false,
    note: String(result?.note || "").slice(0, 300),
  };
  const next = {
    ...state,
    destinations: { ...state.destinations, [id]: { ...dest, results: [...dest.results, row] } },
    history: [...state.history, { at, type: "result", destinationId: id, name: dest.name, result: row }],
  };
  return { ok: true, result: row, destination: next.destinations[id], state: next };
}

/** Pure: remove a destination Joshua added (seed rows can be hidden too). */
function applyRemove(state, id) {
  if (!state.destinations[id]) return { ok: false, error: "No such destination." };
  const destinations = { ...state.destinations };
  delete destinations[id];
  return { ok: true, state: { ...state, destinations } };
}

// --- disk I/O (lazy, like lib/store.js) ---

let memory = null;
let initialized = false;

async function ensureInitialized() {
  if (initialized) return;
  await fs.ensureDir(DATA_DIR);
  let stored = null;
  if (await fs.pathExists(DB_PATH)) {
    try {
      stored = await fs.readJson(DB_PATH);
    } catch {
      stored = null;
    }
  }
  memory = mergeState(stored);
  initialized = true;
}

async function saveFile() {
  await fs.writeJson(DB_PATH, memory, { spaces: 2 });
}

async function getState() {
  await ensureInitialized();
  return memory;
}

async function mutate(fn) {
  await ensureInitialized();
  const res = fn(memory);
  if (res.ok && res.state) {
    memory = res.state;
    await saveFile();
  }
  return res;
}

async function addDestination(input) {
  return mutate((state) => applyAdd(state, input));
}
async function markJoined(id) {
  return mutate((state) => applyJoin(state, id));
}
async function markPosted(id, meta) {
  return mutate((state) => applyPosted(state, id, meta));
}
async function recordResult(id, result) {
  return mutate((state) => applyResult(state, id, result));
}
async function removeDestination(id) {
  return mutate((state) => applyRemove(state, id));
}

module.exports = {
  DB_PATH,
  emptyState,
  mergeState,
  normalizeDest,
  applyAdd,
  applyJoin,
  applyPosted,
  applyResult,
  applyRemove,
  getState,
  addDestination,
  markJoined,
  markPosted,
  recordResult,
  removeDestination,
};
