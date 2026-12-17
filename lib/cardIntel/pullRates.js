"use strict";

// Community-tested pull-rate store and validation.
// Rules:
// - No Pokemon pull rates are official. Every record is labelled community_tested.
// - Every entry MUST carry a source URL, packs counted (> 0), and updatedDate.
// - By default only Perfect Order (privateOwnerOnly) is pre-populated from the verified
//   TCGplayer Infinite article; all other sets start empty until the owner adds a sourced entry.

const fs = require("node:fs");
const path = require("node:path");
const { normalizeName } = require("../cardValue/match");

const DEFAULT_PULL_RATES_FILE = path.join(process.cwd(), "data", "pull-rates.json");

function normalizeSetKey(name) {
  return normalizeName(String(name || "").replace(/^[A-Z]{2,4}\d{1,3}[A-Z]?:\s*/i, "")).replace(/\s+/g, "-");
}

function validatePullRateEntry(raw) {
  if (!raw || typeof raw !== "object") throw new Error("Pull rate data is required.");
  const setName = String(raw.setName || "").trim();
  const sourceName = String(raw.sourceName || "").trim();
  const sourceUrl = String(raw.sourceUrl || "").trim();
  const updatedDate = String(raw.updatedDate || "").trim();
  const packsCounted = Number(raw.packsCounted);

  if (!setName) throw new Error("Set name is required for a pull rate.");
  if (!sourceName) throw new Error("Source name is required for a pull rate.");
  if (!/^https?:\/\/\S+/i.test(sourceUrl)) throw new Error("A valid http(s) source link is required for a pull rate.");
  if (!Number.isInteger(packsCounted) || packsCounted <= 0) throw new Error("Packs counted must be a whole number above 0.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(updatedDate)) throw new Error("Updated date must be YYYY-MM-DD.");

  const rawSlots = Array.isArray(raw.slots) && raw.slots.length
    ? raw.slots
    : Array.isArray(raw.rarities) && raw.rarities.length
      ? [{ slotId: "rare_slot", slotLabel: "Pack draw", independent: true, rarities: raw.rarities }]
      : [];

  if (!rawSlots.length) throw new Error("At least one rarity pull rate is required.");

  const slots = rawSlots.map((slot, idx) => {
    const rarities = (Array.isArray(slot.rarities) ? slot.rarities : []).map((r) => {
      const rarity = String(r.rarity || "").trim();
      const ratePct = Number(r.ratePct);
      const marginPct = r.marginPct == null || r.marginPct === "" ? null : Number(r.marginPct);
      if (!rarity) throw new Error("Each rarity row needs a rarity name.");
      if (!Number.isFinite(ratePct) || ratePct < 0 || ratePct > 100) {
        throw new Error(`Pull rate for "${rarity}" must be between 0 and 100%.`);
      }
      if (marginPct !== null && (!Number.isFinite(marginPct) || marginPct < 0 || marginPct > 100)) {
        throw new Error(`Margin of error for "${rarity}" must be between 0 and 100%.`);
      }
      return {
        rarity,
        ratePct,
        // When a 95% margin isn't explicitly entered, compute exact Wald 95% half-width from packsCounted.
        marginPct: marginPct !== null ? marginPct : Math.round(1.96 * Math.sqrt(((ratePct / 100) * (1 - ratePct / 100)) / packsCounted) * 10000) / 100,
      };
    });
    if (!rarities.length) throw new Error(`Slot ${idx + 1} has no rarities.`);
    const sum = rarities.reduce((acc, r) => acc + r.ratePct, 0);
    if (sum > 100.01) {
      throw new Error(`Slot "${slot.slotLabel || idx + 1}" totals ${sum.toFixed(2)}%, which exceeds 100% for mutually exclusive draws.`);
    }
    return {
      slotId: String(slot.slotId || `slot_${idx + 1}`),
      slotLabel: String(slot.slotLabel || `Slot ${idx + 1}`),
      independent: slot.independent !== false,
      rarities,
    };
  });

  return {
    setKey: raw.setKey ? normalizeSetKey(raw.setKey) : normalizeSetKey(setName),
    setName,
    aliases: Array.isArray(raw.aliases) ? raw.aliases.map((a) => String(a).trim()).filter(Boolean) : [setName],
    groupId: raw.groupId != null && Number.isFinite(Number(raw.groupId)) ? Number(raw.groupId) : null,
    testedType: "community_tested",
    privateOwnerOnly: raw.privateOwnerOnly === true,
    redistributionNote: raw.privateOwnerOnly === true
      ? (raw.redistributionNote || "Owner private use only — keep out of anything sold to others until reuse rights are checked.")
      : null,
    sourceName,
    sourceAuthor: raw.sourceAuthor ? String(raw.sourceAuthor).trim() : null,
    sourceUrl,
    packsCounted,
    packsCountedNote: raw.packsCountedNote ? String(raw.packsCountedNote).trim() : `${packsCounted.toLocaleString("en-US")} packs counted`,
    updatedDate,
    slots,
    notes: raw.notes ? String(raw.notes).trim() : null,
  };
}

function loadBundledPullRates({ filePath = DEFAULT_PULL_RATES_FILE, includePrivateOwnerOnly = true } = {}) {
  if (!fs.existsSync(filePath)) return [];
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const sets = Array.isArray(raw?.sets) ? raw.sets : [];
  return sets
    .filter((entry) => includePrivateOwnerOnly || !entry.privateOwnerOnly)
    .map((entry) => validatePullRateEntry(entry));
}

function findPullRateForSet({ setName, groupId = null, ownerEntries = [], bundledEntries = null, includePrivateOwnerOnly = true } = {}) {
  const all = [
    ...(Array.isArray(ownerEntries) ? ownerEntries : []),
    ...(bundledEntries ?? loadBundledPullRates({ includePrivateOwnerOnly })),
  ];
  const wantKey = normalizeSetKey(setName);
  const wantNorm = normalizeName(setName);

  for (const entry of all) {
    if (groupId != null && entry.groupId != null && String(entry.groupId) === String(groupId)) {
      return entry;
    }
    const keys = new Set([
      entry.setKey,
      normalizeSetKey(entry.setName),
      ...(entry.aliases || []).map(normalizeSetKey),
    ]);
    const norms = new Set([
      normalizeName(entry.setName),
      ...(entry.aliases || []).map(normalizeName),
    ]);
    if ((wantKey && keys.has(wantKey)) || (wantNorm && norms.has(wantNorm))) {
      return entry;
    }
  }
  return null;
}

module.exports = {
  DEFAULT_PULL_RATES_FILE,
  normalizeSetKey,
  validatePullRateEntry,
  loadBundledPullRates,
  findPullRateForSet,
};
