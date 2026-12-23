"use strict";
// lib/signinSites.js
// One site list shared by BossListers and Shelfline (JOB-SIGNIN-HUB).
// Sites are defined in config/sites.json — adding a site is ONE entry, no code change.
// Per-site sign-in status is tracked locally in DATA_DIR/signinSites.json (gitignored).
// Statuses: signed_in | signed_out | never_checked | check_failed.
// A signedInCheck is a URL + something visible only when signed in — never a password field.

const fs = require("fs-extra");
const path = require("node:path");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const STATUS_FILE = path.join(DATA_DIR, "signinSites.json");
const CONFIG_FILE = path.join(process.cwd(), "config", "sites.json");

// How long a "signed_in" status is trusted before the watcher re-checks (24 hours).
const STATUS_STALE_MS = 24 * 60 * 60 * 1000;

let config = null;
let statuses = null;
let initialized = false;

async function ensureInitialized() {
  if (initialized) return;
  await fs.ensureDir(DATA_DIR);

  // Load config/sites.json (the one source of truth for site definitions).
  try {
    config = await fs.readJson(CONFIG_FILE);
  } catch (error) {
    if (error.code === "ENOENT") {
      config = { version: "2026-12-22.1", sites: [] };
    } else {
      throw error;
    }
  }

  // Load persisted per-site status (or start empty).
  try {
    statuses = await fs.readJson(STATUS_FILE);
    if (!Array.isArray(statuses)) statuses = [];
  } catch {
    statuses = [];
  }

  initialized = true;
}

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

function statusFor(siteId) {
  if (!statuses) return { status: "never_checked", lastChecked: null };
  const entry = statuses.find((s) => s.id === siteId);
  if (!entry) return { status: "never_checked", lastChecked: null };
  return { status: entry.status, lastChecked: entry.lastChecked || null };
}

function isStale(entry) {
  if (!entry.lastChecked) return true;
  return Date.now() - new Date(entry.lastChecked).getTime() > STATUS_STALE_MS;
}

async function saveStatuses() {
  await fs.writeJson(STATUS_FILE, statuses, { spaces: 2 });
}

async function setSiteStatus(siteId, status, lastChecked = null) {
  await ensureInitialized();
  const existing = statuses.findIndex((s) => s.id === siteId);
  const entry = {
    id: siteId,
    status,
    lastChecked: lastChecked || new Date().toISOString(),
  };
  if (existing >= 0) {
    statuses[existing] = entry;
  } else {
    statuses.push(entry);
  }
  await saveStatuses();
  return clone(entry);
}

function normalize(value) {
  return Array.isArray(value) ? value : value ? [String(value)] : [];
}

// Check one site's sign-in state by fetching its signedInCheck URL.
// Returns { status, detail } — never touches passwords or credentials.
async function checkSite(site) {
  const check = site.signedInCheck;
  if (!check || !check.url || check.url === "check") {
    return { status: "never_checked", detail: "No check configured for this site yet." };
  }
  const signedInNeedles = normalize(check.visibleWhenSignedIn);
  const signedOutNeedles = normalize(check.visibleWhenSignedOut);
  const resp = await fetch(check.url, {
    method: "GET",
    headers: { "Cache-Control": "no-cache", "Accept": "text/html,*/*" },
    signal: AbortSignal.timeout(15000),
  });
  const html = resp.ok ? await resp.text() : "";
  const lower = html.toLowerCase();
  const showsSignedOut = signedOutNeedles.some((n) => lower.includes(String(n).toLowerCase()));
  const showsSignedIn = signedInNeedles.some((n) => lower.includes(String(n).toLowerCase()));
  const status = !showsSignedOut && showsSignedIn ? "signed_in" : "signed_out";
  const detail =
    status === "signed_in" ? "Signed in." : showsSignedOut ? "Sign-in page detected." : "Signed-in indicator not found.";
  return { status, detail };
}

// Clear every persisted site status (used by "Sign out everywhere").
// Returns how many entries were cleared.
async function clearAllStatuses() {
  await ensureInitialized();
  const count = statuses.length;
  statuses = [];
  await saveStatuses();
  return count;
}

async function listSites() {
  await ensureInitialized();
  const sites = (config.sites || []).map((site) => {
    const st = statusFor(site.id);
    return {
      id: site.id,
      name: site.name,
      group: site.group,
      loginUrl: site.loginUrl,
      signedInCheck: site.signedInCheck,
      notes: site.notes,
      status: st.status,
      lastChecked: st.lastChecked,
    };
  });
  return clone(sites);
}

async function getSite(siteId) {
  await ensureInitialized();
  const sites = await listSites();
  return sites.find((s) => s.id === siteId) || null;
}

async function markChecked(siteId, status, lastChecked) {
  return setSiteStatus(siteId, status, lastChecked);
}

module.exports = {
  ensureInitialized,
  listSites,
  getSite,
  setSiteStatus,
  markChecked,
  checkSite,
  clearAllStatuses,
  statusFor,
  isStale,
  CONFIG_FILE,
  STATUS_FILE,
};
