"use strict";
const fs = require("fs");
const path = require("path");

const DEFAULT_SYNC_LOG = path.join(process.cwd(), "logs", "inventory-sync.log");

/**
 * Read the most recent JSONL entry from logs/inventory-sync.log.
 * Returns { lastSyncAt, itemsChecked, itemsChanged } or null if unavailable.
 */
function readLastInventorySync({ logPath = DEFAULT_SYNC_LOG, fsImpl = fs } = {}) {
  try {
    if (!fsImpl.existsSync(logPath)) return null;
    const raw = fsImpl.readFileSync(logPath, "utf8");
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    if (!lines.length) return null;
    const last = JSON.parse(lines[lines.length - 1]);
    const whatnot = last.whatnot || {};
    const changed =
      (Array.isArray(last.applied) ? last.applied.length : 0) +
      (Array.isArray(last.ebayChanged) ? last.ebayChanged.length : 0) +
      (Array.isArray(whatnot.lowered) ? whatnot.lowered.length : 0) +
      (Array.isArray(whatnot.raised) ? whatnot.raised.length : 0) +
      (Array.isArray(whatnot.ebayLowered) ? whatnot.ebayLowered.length : 0);
    return {
      lastSyncAt: last.at || null,
      itemsChecked: Number.isFinite(Number(last.ebayLive)) ? Number(last.ebayLive) : 0,
      itemsChanged: changed,
    };
  } catch {
    return null;
  }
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

module.exports = { readLastInventorySync, formatSyncProof };
