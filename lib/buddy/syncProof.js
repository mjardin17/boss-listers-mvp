"use strict";
const fs = require("fs");
const path = require("path");

const DEFAULT_SYNC_LOG = path.join(process.cwd(), "logs", "inventory-sync.log");

/** Find the most recent full run summary line in logs/inventory-sync.log (skipping per-item change lines). */
function readLastRunEntry({ logPath = DEFAULT_SYNC_LOG, fsImpl = fs } = {}) {
  try {
    if (!fsImpl.existsSync(logPath)) return null;
    const raw = fsImpl.readFileSync(logPath, "utf8");
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const entry = JSON.parse(lines[i]);
        if (entry && typeof entry === "object" && ("ebayLive" in entry || Array.isArray(entry.applied))) {
          return entry;
        }
      } catch {
        // ignore malformed line and continue backwards
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Compute normalized per-run counts: created, updated, setToZero, skipped.
 * Works for both legacy log entries and entries containing whatnot creates and channelCreates.
 */
function summarizeSyncRun(entry) {
  if (!entry || typeof entry !== "object") return null;
  const applied = Array.isArray(entry.applied) ? entry.applied : [];
  const ebayChanged = Array.isArray(entry.ebayChanged) ? entry.ebayChanged : [];
  const held = Array.isArray(entry.held) ? entry.held : [];
  const whatnot = entry.whatnot && typeof entry.whatnot === "object" ? entry.whatnot : {};
  const wnCreated = Array.isArray(whatnot.created) ? whatnot.created : [];
  const wnLowered = Array.isArray(whatnot.lowered) ? whatnot.lowered : [];
  const wnRaised = Array.isArray(whatnot.raised) ? whatnot.raised : [];
  const wnEbayLowered = Array.isArray(whatnot.ebayLowered) ? whatnot.ebayLowered : [];
  const wnSkipped = Array.isArray(whatnot.skipped) ? whatnot.skipped : [];
  const wnHeld = Array.isArray(whatnot.held) ? whatnot.held : [];
  const etsyPushed = Array.isArray(entry.etsy?.pushed) ? entry.etsy.pushed : [];
  const tiktokPushed = Array.isArray(entry.tiktok?.pushed) ? entry.tiktok.pushed : [];
  const channelCreates = entry.channelCreates && typeof entry.channelCreates === "object" ? entry.channelCreates : {};

  let otherCreated = 0;
  let otherSkipped = 0;
  for (const ch of Object.values(channelCreates)) {
    if (!ch || typeof ch !== "object") continue;
    if (Array.isArray(ch.created)) otherCreated += ch.created.length;
    if (Array.isArray(ch.skipped)) otherSkipped += ch.skipped.filter((s) => !s?.blocked).length;
  }

  const created = wnCreated.length + otherCreated;

  const setToZero =
    applied.filter((a) => Number(a?.to) === 0).length +
    ebayChanged.filter((e) => e?.ended === true || Number(e?.set) === 0).length +
    wnLowered.filter((w) => Number(w?.to) === 0).length +
    wnEbayLowered.filter((w) => w?.ended === true || Number(w?.to) === 0).length;

  const updated =
    applied.filter((a) => Number(a?.to) !== 0).length +
    ebayChanged.filter((e) => !(e?.ended === true || Number(e?.set) === 0)).length +
    wnLowered.filter((w) => Number(w?.to) !== 0).length +
    wnRaised.length +
    wnEbayLowered.filter((w) => !(w?.ended === true || Number(w?.to) === 0)).length +
    etsyPushed.length +
    tiktokPushed.length;

  const skipped =
    wnSkipped.filter((s) => !s?.blocked).length +
    held.length +
    wnHeld.length +
    otherSkipped;

  return {
    at: entry.at || null,
    ebayLive: Number.isFinite(Number(entry.ebayLive)) ? Number(entry.ebayLive) : 0,
    created,
    updated,
    setToZero,
    skipped,
  };
}

/**
 * Read the most recent JSONL entry from logs/inventory-sync.log.
 * Returns { lastSyncAt, itemsChecked, itemsChanged } or null if unavailable.
 */
function readLastInventorySync({ logPath = DEFAULT_SYNC_LOG, fsImpl = fs } = {}) {
  const last = readLastRunEntry({ logPath, fsImpl });
  if (!last) return null;
  const whatnot = last.whatnot || {};
  const channelCreates = last.channelCreates && typeof last.channelCreates === "object" ? last.channelCreates : {};
  let otherCreated = 0;
  for (const ch of Object.values(channelCreates)) {
    if (Array.isArray(ch?.created)) otherCreated += ch.created.length;
  }
  const changed =
    (Array.isArray(last.applied) ? last.applied.length : 0) +
    (Array.isArray(last.ebayChanged) ? last.ebayChanged.length : 0) +
    (Array.isArray(whatnot.created) ? whatnot.created.length : 0) +
    (Array.isArray(whatnot.lowered) ? whatnot.lowered.length : 0) +
    (Array.isArray(whatnot.raised) ? whatnot.raised.length : 0) +
    (Array.isArray(whatnot.ebayLowered) ? whatnot.ebayLowered.length : 0) +
    otherCreated;
  return {
    lastSyncAt: last.at || null,
    itemsChecked: Number.isFinite(Number(last.ebayLive)) ? Number(last.ebayLive) : 0,
    itemsChanged: changed,
  };
}

/** Read the most recent run's structured report counts (created, updated, setToZero, skipped). */
function readLastSyncReport({ logPath = DEFAULT_SYNC_LOG, fsImpl = fs } = {}) {
  const last = readLastRunEntry({ logPath, fsImpl });
  return summarizeSyncRun(last);
}

/** Format one concise sync report line per run (created, updated, set to 0, skipped). */
function formatSyncReportLine(report) {
  if (!report || !report.at) return "Sync report: none recorded yet.";
  return `Sync report (${report.at}): ${report.created} created, ${report.updated} updated, ${report.setToZero} set to 0, ${report.skipped} skipped (${report.ebayLive} eBay live).`;
}

/**
 * Format the single-line "sync proof" summary for the Morning Run report.
 */
function formatSyncProof({ sync, connections } = {}) {
  const syncPart = sync && sync.lastSyncAt
    ? `last stock sync ${sync.lastSyncAt}, ${sync.itemsChecked} items checked, ${sync.itemsChanged} changed`
    : "last stock sync none recorded";
  const okCount = Number.isFinite(Number(connections?.ok)) ? Number(connections.ok) : 0;
  const brokenCount = Number.isFinite(Number(connections?.broken)) ? Number(connections.broken) : 0;
  return `Sync proof: ${syncPart}; connections ${okCount} OK vs ${brokenCount} broken.`;
}

module.exports = {
  readLastRunEntry,
  summarizeSyncRun,
  readLastInventorySync,
  readLastSyncReport,
  formatSyncReportLine,
  formatSyncProof,
};
