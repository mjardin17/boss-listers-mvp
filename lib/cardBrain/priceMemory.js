"use strict";

// Part 4: PRICE MEMORY.
// Tracks daily prices for cards in the owner's vault (starting from existing card_value_daily),
// open Buy Offers, and watch list. Supports reading chosen TCGCSV archive days (~4 MB/day)
// behind the same approve-first command (scripts/card_brain_setup.py).
//
// HARD RULES:
// - Real observed prices only. NEVER fills or interpolates a missing day.
// - Shows price movement over 7, 30, and 90 days and flags jumps.
// - Archive downloads NEVER happen automatically here; they stay behind the approve-first CLI.
// - Sold prices slot stays empty ("Sold prices: not connected").

const fs = require("node:fs");
const path = require("node:path");
const { emptySoldSlot } = require("../cardIntel/priceCheck");
const { buildSetupCommand, DEFAULT_MEMORY_DIR } = require("./pictureMemory");

const ARCHIVE_DAY_EST_BYTES = 4 * 1024 * 1024; // ~4 MB per day
const MIN_FREE_DISK_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB safety floor
const DEFAULT_JUMP_THRESHOLD_PCT = 25;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(d) {
  return typeof d === "string" && DATE_RE.test(d.trim()) ? d.trim() : null;
}

function dateMinus(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function dateDiffDays(fromStr, toStr) {
  const a = Date.parse(`${fromStr}T00:00:00.000Z`);
  const b = Date.parse(`${toStr}T00:00:00.000Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

function numericPrice(v) {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * Builds the tracked card list across:
 *   1. Vault cards (`card_vault`)
 *   2. Open buy offers (`card_buy_offers` in draft/offered status)
 *   3. Watch list (`card_brain_watchlist`)
 */
function collectTrackedCards({ vaultCards = [], openOffers = [], watchlist = [] } = {}) {
  const byKey = new Map();

  const put = (key, entry, origin) => {
    const cleanKey = String(key || "").trim();
    if (!cleanKey) return;
    const prev = byKey.get(cleanKey);
    if (prev) {
      if (!prev.origins.includes(origin)) prev.origins.push(origin);
      if (!prev.productId && entry.productId) prev.productId = entry.productId;
      if (!prev.subTypeName && entry.subTypeName) prev.subTypeName = entry.subTypeName;
      return;
    }
    byKey.set(cleanKey, {
      cardKey: cleanKey,
      name: entry.name || cleanKey,
      set: entry.set || null,
      cardNumber: entry.cardNumber || null,
      productId: entry.productId ?? null,
      subTypeName: entry.subTypeName || null,
      origins: [origin],
    });
  };

  for (const card of vaultCards) {
    const id = String(card.id || "");
    put(id, {
      name: card.fields?.player || card.fields?.name || id,
      set: card.fields?.set || null,
      cardNumber: card.fields?.cardNumber || null,
      productId: card.product_id ?? card.productId ?? null,
      subTypeName: card.sub_type_name ?? card.subTypeName ?? null,
    }, "vault");
  }

  for (const offer of openOffers) {
    if (!["draft", "offered"].includes(String(offer?.status || ""))) continue;
    for (const item of (Array.isArray(offer.items) ? offer.items : [])) {
      const key = item.productId
        ? `prod:${item.productId}:${item.version || "Normal"}`
        : (item.catalogId || `${item.name || "card"}:${item.set || ""}:${item.number || ""}`);
      put(key, {
        name: item.name || item.player || key,
        set: item.set || null,
        cardNumber: item.number || item.cardNumber || null,
        productId: item.productId ?? null,
        subTypeName: item.version || item.variant || null,
      }, "open_offer");
    }
  }

  for (const item of watchlist) {
    put(item.card_key || item.cardKey, {
      name: item.name || item.card_key,
      set: item.set_name || item.setName || null,
      cardNumber: item.card_number || item.cardNumber || null,
      productId: item.product_id ?? item.productId ?? null,
      subTypeName: item.sub_type_name || item.subTypeName || null,
    }, "watchlist");
  }

  return [...byKey.values()];
}

/**
 * Merges rows from existing `card_value_daily` and `card_brain_price_history` without inventing any missing day.
 */
function mergeDailyPriceRows({ cardValueDaily = [], brainPriceHistory = [] } = {}) {
  const byCardDate = new Map();
  for (const row of cardValueDaily) {
    const day = validDate(String(row.snapshot_date || "").slice(0, 10));
    const cardKey = String(row.card_id || row.card_key || "").trim();
    if (!day || !cardKey) continue;
    byCardDate.set(`${cardKey}\u0000${day}`, {
      card_key: cardKey,
      snapshot_date: day,
      market_price: numericPrice(row.market_price),
      low_price: numericPrice(row.low_price),
      product_id: row.product_id ?? null,
      sub_type_name: row.sub_type_name ?? null,
      source: "card_value_daily",
    });
  }
  for (const row of brainPriceHistory) {
    const day = validDate(String(row.snapshot_date || "").slice(0, 10));
    const cardKey = String(row.card_key || row.cardKey || "").trim();
    if (!day || !cardKey) continue;
    const key = `${cardKey}\u0000${day}`;
    // Prefer an explicit real price over null; otherwise keep latest source
    const prev = byCardDate.get(key);
    const nextPrice = numericPrice(row.market_price ?? row.marketPrice);
    if (!prev || (prev.market_price == null && nextPrice != null) || nextPrice != null) {
      byCardDate.set(key, {
        card_key: cardKey,
        snapshot_date: day,
        market_price: nextPrice,
        low_price: numericPrice(row.low_price ?? row.lowPrice),
        product_id: row.product_id ?? row.productId ?? prev?.product_id ?? null,
        sub_type_name: row.sub_type_name ?? row.subTypeName ?? prev?.sub_type_name ?? null,
        source: String(row.source || "tcgcsv"),
      });
    }
  }
  return [...byCardDate.values()].sort((a, b) => a.snapshot_date.localeCompare(b.snapshot_date));
}

/**
 * Analyzes real observed daily price history for ONE card across 7, 30, and 90 days.
 * HARD RULE: A missing day ALWAYS stays missing (`marketPrice: null, missing: true`).
 * Never forward-fills, back-fills, or interpolates missing days.
 */
function analyzeCardPriceHistory(observations = [], {
  asOfDate = null,
  jumpThresholdPct = DEFAULT_JUMP_THRESHOLD_PCT,
} = {}) {
  const byDate = new Map();
  for (const obs of (Array.isArray(observations) ? observations : [])) {
    const day = validDate(String(obs.snapshot_date ?? obs.date ?? "").slice(0, 10));
    if (!day) continue;
    const price = numericPrice(obs.market_price ?? obs.marketPrice);
    byDate.set(day, {
      date: day,
      marketPrice: price,
      lowPrice: numericPrice(obs.low_price ?? obs.lowPrice),
      source: obs.source || "tcgcsv",
      missing: price === null,
    });
  }

  const observedDates = [...byDate.keys()].sort();
  const latestDate = validDate(asOfDate) || observedDates.at(-1) || null;
  if (!latestDate) {
    return {
      latestDate: null,
      latestPrice: null,
      observedDays: 0,
      missingDays: [],
      series: [],
      movement: { days7: null, days30: null, days90: null },
      jumpFlag: false,
      jumpPct: null,
      jumpReason: null,
      soldSlot: emptySoldSlot(),
    };
  }

  // Build explicit day-by-day calendar between earliest observed (capped at 90d before latestDate) and latestDate
  // with missing days explicitly marked `{ date, marketPrice: null, missing: true }`.
  const earliestObserved = observedDates[0] || latestDate;
  const windowStart = earliestObserved < dateMinus(latestDate, 90) ? dateMinus(latestDate, 90) : earliestObserved;
  const series = [];
  const missingDays = [];
  const span = Math.max(0, Math.min(90, dateDiffDays(windowStart, latestDate) || 0));
  for (let offset = span; offset >= 0; offset -= 1) {
    const day = dateMinus(latestDate, offset);
    const hit = byDate.get(day);
    if (hit && hit.marketPrice !== null) {
      series.push(hit);
    } else {
      series.push({ date: day, marketPrice: null, lowPrice: null, source: null, missing: true });
      missingDays.push(day);
    }
  }

  const latestRow = byDate.get(latestDate);
  const latestPrice = latestRow && !latestRow.missing ? latestRow.marketPrice : null;

  function windowMove(daysAgo) {
    const targetDate = dateMinus(latestDate, daysAgo);
    const pastRow = byDate.get(targetDate);
    const pastPrice = pastRow && !pastRow.missing ? pastRow.marketPrice : null;
    if (latestPrice === null || pastPrice === null) {
      return {
        windowDays: daysAgo,
        targetDate,
        toDate: latestDate,
        fromPrice: pastPrice,
        toPrice: latestPrice,
        delta: null,
        pct: null,
        missing: true,
        reason: latestPrice === null
          ? `No price recorded on ${latestDate} (never filled in).`
          : `No price recorded on ${targetDate} (missing day stays missing).`,
      };
    }
    const delta = Math.round((latestPrice - pastPrice) * 100) / 100;
    const pct = pastPrice > 0 ? Math.round(((latestPrice - pastPrice) / pastPrice) * 1000) / 10 : null;
    return {
      windowDays: daysAgo,
      targetDate,
      toDate: latestDate,
      fromPrice: pastPrice,
      toPrice: latestPrice,
      delta,
      pct,
      missing: false,
      reason: null,
    };
  }

  const days7 = windowMove(7);
  const days30 = windowMove(30);
  const days90 = windowMove(90);

  // Jump detection: check 7d move, 30d move, and largest jump between two observed points within 7 days.
  let jumpFlag = false;
  let jumpPct = null;
  let jumpReason = null;

  if (!days7.missing && days7.pct !== null && Math.abs(days7.pct) >= jumpThresholdPct) {
    jumpFlag = true;
    jumpPct = days7.pct;
    jumpReason = `Price ${days7.pct > 0 ? "jumped" : "dropped"} ${days7.pct > 0 ? "+" : ""}${days7.pct}% over 7 days ($${days7.fromPrice.toFixed(2)} -> $${days7.toPrice.toFixed(2)}).`;
  } else if (!days30.missing && days30.pct !== null && Math.abs(days30.pct) >= jumpThresholdPct * 1.5) {
    jumpFlag = true;
    jumpPct = days30.pct;
    jumpReason = `Price ${days30.pct > 0 ? "jumped" : "dropped"} ${days30.pct > 0 ? "+" : ""}${days30.pct}% over 30 days ($${days30.fromPrice.toFixed(2)} -> $${days30.toPrice.toFixed(2)}).`;
  } else if (latestPrice !== null) {
    // Also catch a sudden spike between the previous real observation (within 7 days) and latestDate
    const recentObs = observedDates
      .filter((d) => d < latestDate && (dateDiffDays(d, latestDate) || 999) <= 7 && byDate.get(d)?.marketPrice > 0);
    if (recentObs.length) {
      const prevDate = recentObs.at(-1);
      const prevPrice = byDate.get(prevDate).marketPrice;
      const pct = Math.round(((latestPrice - prevPrice) / prevPrice) * 1000) / 10;
      if (Math.abs(pct) >= jumpThresholdPct) {
        jumpFlag = true;
        jumpPct = pct;
        jumpReason = `Price ${pct > 0 ? "jumped" : "dropped"} ${pct > 0 ? "+" : ""}${pct}% between ${prevDate} and ${latestDate} ($${prevPrice.toFixed(2)} -> $${latestPrice.toFixed(2)}).`;
      }
    }
  }

  return {
    latestDate,
    latestPrice,
    observedDays: observedDates.filter((d) => !byDate.get(d).missing).length,
    missingDays,
    series,
    movement: { days7, days30, days90 },
    jumpFlag,
    jumpPct,
    jumpReason,
    soldSlot: emptySoldSlot(),
  };
}

/**
 * Plans an approve-first TCGCSV archive download for chosen days (~4 MB/day).
 * Never downloads anything itself.
 */
function planTcgcsvArchiveDays({ dates = [], freeDiskBytes = null } = {}) {
  const cleanDays = [...new Set((Array.isArray(dates) ? dates : String(dates || "").split(",")).map((d) => String(d).trim()).filter(Boolean))];
  const invalid = cleanDays.filter((d) => !DATE_RE.test(d));
  if (invalid.length) {
    return { ok: false, error: `Invalid date(s): ${invalid.join(", ")}. Use YYYY-MM-DD.`, days: [] };
  }
  const estimatedBytes = cleanDays.length * ARCHIVE_DAY_EST_BYTES;
  const diskChecked = freeDiskBytes != null && Number.isFinite(Number(freeDiskBytes));
  const projectedFree = diskChecked ? Number(freeDiskBytes) - estimatedBytes : null;
  const diskOk = !diskChecked || (Number(freeDiskBytes) >= MIN_FREE_DISK_BYTES && projectedFree >= MIN_FREE_DISK_BYTES);

  return {
    ok: diskOk,
    approved: false,
    reason: diskOk ? null : "low_disk",
    days: cleanDays,
    urls: cleanDays.map((day) => `https://tcgcsv.com/archive/tcgplayer/prices-${day}.ppmd.7z`),
    estimatedBytes,
    estimatedMB: Math.round((estimatedBytes / (1024 * 1024)) * 10) / 10,
    minFreeDiskGB: 5.0,
    command: cleanDays.length ? buildSetupCommand({ skipPictures: true, tcgcsvDays: cleanDays }) : null,
  };
}

/**
 * Parses rows from an already-downloaded local TCGCSV archive file (JSON or CSV) for one chosen day.
 * Only keeps real numeric prices for the requested tracked cards; never invents prices.
 */
function parseArchiveDayRows(rawRows = [], { snapshotDate, trackedCards = [] } = {}) {
  const day = validDate(snapshotDate);
  if (!day) throw new Error("A valid YYYY-MM-DD snapshotDate is required.");

  const byProduct = new Map();
  for (const card of trackedCards) {
    if (card.productId == null) continue;
    const pid = String(card.productId);
    if (!byProduct.has(pid)) byProduct.set(pid, []);
    byProduct.get(pid).push(card);
  }

  const out = [];
  for (const row of (Array.isArray(rawRows) ? rawRows : [])) {
    const pid = String(row.productId ?? row.product_id ?? "");
    const targets = byProduct.get(pid);
    if (!targets || !targets.length) continue;
    const sub = String(row.subTypeName ?? row.sub_type_name ?? "").trim();
    const mkt = numericPrice(row.marketPrice ?? row.market_price);
    const low = numericPrice(row.lowPrice ?? row.low_price);
    if (mkt === null) continue;
    for (const card of targets) {
      if (card.subTypeName && sub && card.subTypeName.toLowerCase() !== sub.toLowerCase()) continue;
      out.push({
        cardKey: card.cardKey,
        snapshotDate: day,
        productId: Number(pid),
        subTypeName: sub || card.subTypeName || null,
        marketPrice: mkt,
        lowPrice: low,
        source: "tcgcsv_archive",
      });
    }
  }
  return out;
}

/**
 * Reads an already-downloaded local archive day file (JSON or CSV) from disk.
 * Never downloads anything from the internet.
 */
function readLocalArchiveDay({
  archiveDir = path.join(DEFAULT_MEMORY_DIR, "tcgcsv-archives"),
  date,
  trackedCards = [],
} = {}) {
  const day = validDate(date);
  if (!day) return { ok: false, missing: true, error: "Invalid YYYY-MM-DD date." };
  const jsonFile = path.join(archiveDir, `prices-${day}.json`);
  const csvFile = path.join(archiveDir, `prices-${day}.csv`);
  const raw7z = path.join(archiveDir, `prices-${day}.ppmd.7z`);

  if (fs.existsSync(jsonFile)) {
    const parsed = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.results) ? parsed.results : [];
    return { ok: true, missing: false, date: day, records: parseArchiveDayRows(rows, { snapshotDate: day, trackedCards }) };
  }
  if (fs.existsSync(csvFile)) {
    const lines = fs.readFileSync(csvFile, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return { ok: true, missing: false, date: day, records: [] };
    const headers = lines[0].split(",").map((h) => h.trim());
    const rows = lines.slice(1).map((line) => {
      const cols = line.split(",");
      return Object.fromEntries(headers.map((h, i) => [h, (cols[i] || "").trim()]));
    });
    return { ok: true, missing: false, date: day, records: parseArchiveDayRows(rows, { snapshotDate: day, trackedCards }) };
  }
  if (fs.existsSync(raw7z)) {
    return {
      ok: false,
      missing: false,
      needsExtract: true,
      date: day,
      message: `Archive ${path.basename(raw7z)} is downloaded; extract prices-${day}.json or prices-${day}.csv inside ${archiveDir} to read it.`,
    };
  }
  return {
    ok: false,
    missing: true,
    date: day,
    message: `No local TCGCSV archive for ${day}. Approve and run the setup command first.`,
    command: buildSetupCommand({ skipPictures: true, tcgcsvDays: [day] }),
  };
}

module.exports = {
  ARCHIVE_DAY_EST_BYTES,
  DEFAULT_JUMP_THRESHOLD_PCT,
  dateMinus,
  dateDiffDays,
  collectTrackedCards,
  mergeDailyPriceRows,
  analyzeCardPriceHistory,
  planTcgcsvArchiveDays,
  parseArchiveDayRows,
  readLocalArchiveDay,
};
