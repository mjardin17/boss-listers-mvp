"use strict";

// lib/tcgplayer/format.js
// Pure functions for the TCGplayer Seller Portal pricing-import CSV:
// column names, condition mapping, row building, CSV write/parse, and the
// plain-words stock comparison for the read-back import.
// Every column name comes from TCGplayer's official CSV glossary — see
// docs/TCGPLAYER_UPLOAD_FORMAT.md (sources + dates + what is unverified).
// Nothing here touches the network or the disk, and nothing here guesses:
// unmatched rows go to "needs a manual match", unpriced rows stay out of the file.

const { findBlockedListing } = require("../listingGuards");
const { isBase2Charizard } = require("../gradedFinder");
const { DISAGREE_PCT } = require("../priceConsensus");
const { normalizeName, normalizeNumber } = require("../cardValue/match");

// Official glossary order (help.tcgplayer.com article 115002358027).
const UPLOAD_COLUMNS = Object.freeze([
  "TCGplayer ID",
  "Product Line",
  "Set Name",
  "Product Name",
  "Title",
  "Number",
  "Rarity",
  "Condition",
  "TCG Market Price",
  "TCG Direct Low",
  "TCG Low w/ Shipping",
  "TCG Low Price",
  "Total Quantity",
  "Pending Quantity",
  "Photo URL",
  "Add to Quantity",
  "TCG Marketplace Price",
]);
const REFERENCE_COLUMNS = Object.freeze(UPLOAD_COLUMNS.slice(0, 15));
const EDITABLE_COLUMNS = Object.freeze(UPLOAD_COLUMNS.slice(15));

// The five marketplace conditions (official: Card Conditioning Overview —
// "Mint or Gem Mint cards are not sold on TCGplayer").
const CONDITIONS = Object.freeze(["Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"]);
const CONDITION_ALIASES = Object.freeze({
  nm: "Near Mint", nearmint: "Near Mint", "near mint": "Near Mint",
  lp: "Lightly Played", lightlyplayed: "Lightly Played", "lightly played": "Lightly Played",
  mp: "Moderately Played", moderatelyplayed: "Moderately Played", "moderately played": "Moderately Played",
  hp: "Heavily Played", heavilyplayed: "Heavily Played", "heavily played": "Heavily Played",
  dmg: "Damaged", damaged: "Damaged",
});
const GRADE_CONDITION_RE = /^(psa|bgs|sgc|cgc|ace|ags|tag)\s*[- ]?\d/i;

const GRADE_LIST_REASON = "Sent to grade instead — left out of the TCGplayer upload.";
const READY_HINT = "ready";

/**
 * mapCondition(raw) -> { condition } | { error, graded? }
 * Only exact TCGplayer condition names and their standard abbreviations map.
 * Anything else stays blank for Joshua to pick — never guessed.
 */
function mapCondition(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return { error: "Set a condition before this row can go in the file." };
  if (GRADE_CONDITION_RE.test(value) || /\bgraded\b/i.test(value)) {
    return { error: "Graded cards are sold on TCGplayer with photos, not in this pricing file.", graded: true };
  }
  const lower = value.toLowerCase();
  if (CONDITIONS.some((c) => c.toLowerCase() === lower)) {
    return { condition: CONDITIONS.find((c) => c.toLowerCase() === lower) };
  }
  const compact = lower.replace(/[^a-z0-9]/g, "");
  const alias = CONDITION_ALIASES[lower] || CONDITION_ALIASES[compact];
  if (alias) return { condition: alias };
  return { error: `\"${value}\" is not a TCGplayer condition — pick one of: ${CONDITIONS.join(", ")}.` };
}

/** Cache key shared with the read-back import store (name + number + condition). */
function makeCacheKey(name, number, condition) {
  return `${normalizeName(name)}|${normalizeNumber(number)}|${String(condition || "").toLowerCase()}`;
}

/**
 * baseCondition(raw) — map an export's condition label onto the five TCGplayer
 * conditions, tolerating the foil spelling ("Near Mint Foil" → "Near Mint")
 * because the CSV keeps condition and printing in separate axes. Returns null
 * when the label cannot be read — never guessed.
 */
function baseCondition(raw) {
  const first = mapCondition(raw);
  if (first.condition) return first.condition;
  const stripped = String(raw || "").replace(/\s*[-(]?\s*(foil|holofoil|non\s*foil|nonfoil)\)?\s*$/i, "");
  if (stripped !== String(raw || "")) {
    const second = mapCondition(stripped);
    if (second.condition) return second.condition;
  }
  return null;
}

/** Identity key for "this same card" across preview runs and the grade list. */
function makeFieldsKey(fields = {}) {
  return `${normalizeName(fields.name || fields.player || "")}|${normalizeNumber(fields.cardNumber || "")}|${normalizeName(fields.set || "")}`;
}

function money(value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return (Math.round(n * 100) / 100).toFixed(2);
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
}

function rowsToCsv(rows) {
  const lines = [UPLOAD_COLUMNS.map(csvEscape).join(",")];
  for (const row of rows) lines.push(UPLOAD_COLUMNS.map((col) => csvEscape(row[col])).join(","));
  return lines.join("\n");
}

/**
 * buildUploadRows({ items, matches, consensusBy, importCache, edits, gradeKeys })
 *
 * items:      [{ key, title, quantity, condition, sku?, fields? }]
 * matches:    { [key]: { status, productId, subTypeName, productName, setName,
 *                        number, rarity, marketPrice, directLow, lowPrice,
 *                        productLine, choices?, reason? } }
 * consensusBy:{ [key]: { value, confidence } | null }   (priceConsensus output)
 * importCache:{ [cacheKey]: { sku, totalQuantity, price } }  (from read-back exports)
 * edits:      { [key]: { price?, quantity?, condition? } }  (Joshua's review edits)
 * gradeKeys:  [keys already sent to the grade list]
 *
 * Returns:
 *   rows            — every reviewable row (ready and not), in input order
 *   needsManualMatch— [{ key, title, reason, choices? }] — never guessed, never in the file
 *   blockedCount    — items stopped by the listing guard (names never shown)
 *   readyCount      — rows that will be in the CSV
 *   gradeSentCount  — rows skipped because they were sent to grade instead
 */
function buildUploadRows({
  items = [],
  matches = {},
  consensusBy = {},
  importCache = {},
  edits = {},
  gradeKeys = [],
} = {}) {
  const gradeSet = new Set(gradeKeys);
  const rows = [];
  const needsManualMatch = [];
  let blockedCount = 0;
  let gradeSentCount = 0;

  for (const item of items) {
    const fields = item.fields || {};
    const guardText = [item.title, fields.name, fields.set ? `${fields.set} ${fields.cardNumber || ""}` : ""]
      .filter(Boolean).join(" ");
    const blocked = findBlockedListing({ title: guardText, name: fields.name }) || isBase2Charizard(fields, fields.cardId);
    if (blocked) { blockedCount += 1; continue; }

    if (gradeSet.has(item.key)) { gradeSentCount += 1; continue; }

    const edit = edits[item.key] || {};

    if (fields.graded === true) {
      needsManualMatch.push({
        key: item.key, title: item.title,
        reason: "Graded cards are sold on TCGplayer with photos, not in this pricing file.",
      });
      continue;
    }

    const match = matches[item.key];
    if (!match || match.status !== "matched") {
      needsManualMatch.push({
        key: item.key,
        title: item.title,
        reason: (match && match.reason) || "No TCGplayer catalog product matches this card's name and number.",
        choices: match && match.choices,
      });
      continue;
    }

    const warnings = [];

    // Condition: Joshua's edit first, else an exact map of his input — else blank + flagged.
    let condition = "";
    if (edit.condition !== undefined && edit.condition !== null && edit.condition !== "") {
      const mapped = mapCondition(edit.condition);
      if (mapped.condition) condition = mapped.condition;
      else warnings.push(mapped.error);
    } else {
      const mapped = mapCondition(item.condition);
      if (mapped.condition) condition = mapped.condition;
      else warnings.push(mapped.error);
    }

    // Quantity: whole number 0+. Delta vs what his TCGplayer export showed.
    let quantity = edit.quantity !== undefined && edit.quantity !== "" && edit.quantity !== null
      ? Number(edit.quantity)
      : Number(item.quantity);
    let quantityOk = Number.isInteger(quantity) && quantity >= 0;
    if (!quantityOk) warnings.push("Quantity must be a whole number of 0 or more.");

    const cacheEntry = condition ? importCache[makeCacheKey(match.productName, match.number, condition)] : null;
    const tcgQty = cacheEntry && Number.isFinite(Number(cacheEntry.totalQuantity)) ? Number(cacheEntry.totalQuantity) : null;
    const delta = quantityOk ? quantity - (tcgQty || 0) : 0;
    if (tcgQty !== null && quantityOk && delta !== quantity) {
      warnings.push(`BossListers has ${quantity} ${quantity === 1 ? "copy" : "copies"}; your TCGplayer export showed ${tcgQty} — Add to Quantity will be ${delta}.`);
    }

    // Price: only a Medium/High consensus is suggested; Low/none stays blank + flagged.
    const consensus = consensusBy[item.key] || null;
    const suggestion = consensus
      && (consensus.confidence === "Medium" || consensus.confidence === "High")
      && Number(consensus.value) > 0
      ? Math.round(Number(consensus.value) * 100) / 100
      : null;
    let price = "";
    if (edit.price !== undefined && edit.price !== null && edit.price !== "") {
      const n = Number(edit.price);
      price = Number.isFinite(n) ? money(n) : "";
      if (!price) warnings.push("That price is not a number.");
    } else if (suggestion != null) {
      price = money(suggestion);
    } else {
      warnings.push("No price yet — our price sources were not confident enough (Low or none). Type a price.");
    }
    if (price !== "" && Number(price) < 0.01) {
      warnings.push("TCGplayer needs a price of at least $0.01.");
    }

    // Upgrade (a): TCGplayer market price vs our consensus, more than 30% apart.
    const market = Number.isFinite(Number(match.marketPrice)) ? Number(match.marketPrice) : null;
    if (market != null && consensus && Number(consensus.value) > 0) {
      const base = Number(consensus.value);
      const off = Math.abs(market - base) / base;
      if (off > DISAGREE_PCT) {
        const pct = Math.round(off * 100);
        warnings.push(`TCGplayer market price ${money(market)} is ${pct}% ${market >= base ? "above" : "below"} our estimate ${money(base)} — more than ${Math.round(DISAGREE_PCT * 100)}% apart. Check before uploading.`);
      }
    }

    // TCGplayer ID: his own export's SKU when known, else the catalog product ID (flagged).
    let tcgId = cacheEntry && cacheEntry.sku ? String(cacheEntry.sku) : "";
    let usedProductId = false;
    if (!tcgId && match.productId != null) {
      tcgId = String(match.productId);
      usedProductId = true;
      warnings.push("TCGplayer ID filled with the catalog product ID — TCGplayer's docs call this column an SKU. Upload 1–2 test rows first.");
    }

    const priceOk = price !== "" && Number(price) >= 0.01;
    const ready = Boolean(condition) && quantityOk && priceOk;

    const cells = {
      "TCGplayer ID": tcgId,
      "Product Line": match.productLine || "",
      "Set Name": match.setName || "",
      "Product Name": match.productName || "",
      "Title": "",
      "Number": match.number || "",
      "Rarity": match.rarity || "",
      "Condition": condition,
      "TCG Market Price": market != null ? money(market) : "",
      "TCG Direct Low": money(match.directLow),
      "TCG Low w/ Shipping": "",
      "TCG Low Price": money(match.lowPrice),
      "Total Quantity": tcgQty !== null ? String(tcgQty) : "0",
      "Pending Quantity": "0",
      "Photo URL": "",
      "Add to Quantity": quantityOk ? String(delta) : "",
      "TCG Marketplace Price": price,
    };

    rows.push({
      key: item.key,
      title: item.title,
      ready,
      usedProductId,
      quantity: quantityOk ? quantity : null,
      tcgQuantity: tcgQty,
      suggestion: suggestion != null ? money(suggestion) : null,
      confidence: consensus ? consensus.confidence : "None",
      cells,
      warnings,
    });
  }

  const readyRows = rows.filter((row) => row.ready);
  return {
    rows,
    needsManualMatch,
    blockedCount,
    gradeSentCount,
    readyCount: readyRows.length,
    skippedCount: rows.length - readyRows.length,
    csv: readyRows.length ? rowsToCsv(readyRows.map((row) => row.cells)) : "",
  };
}

// ---------------------------------------------------------------- parsing --

function parseCsvText(text) {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  if (!source.trim()) throw new Error("That file is empty.");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === "\"") {
        if (source[i + 1] === "\"") { field += "\""; i += 1; } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === "\"") { inQuotes = true; continue; }
    if (ch === ",") { row.push(field); field = ""; continue; }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i += 1;
      row.push(field); field = "";
      if (row.some((cell) => String(cell).trim() !== "")) rows.push(row);
      row = [];
      continue;
    }
    field += ch;
  }
  row.push(field);
  if (row.some((cell) => String(cell).trim() !== "")) rows.push(row);
  if (!rows.length) throw new Error("That file has no rows.");
  return rows;
}

function headerIndex(headers, pattern) {
  return headers.findIndex((h) => pattern.test(String(h).trim()));
}

/**
 * readTcgExport(text) — parse a CSV Joshua downloaded from the Seller Portal
 * (Export From Live / Export Filtered CSV). Returns
 * { rows: [{ tcgId, name, number, setName, condition, totalQuantity, addQuantity, price }] }
 * or { error } in plain words when it does not look like a TCGplayer export.
 */
function readTcgExport(text) {
  let table;
  try { table = parseCsvText(text); } catch (err) { return { error: err.message }; }
  const headers = table[0].map((h) => String(h).trim());
  const iId = headerIndex(headers, /^tcgplayer\s*id$/i);
  const iName = headerIndex(headers, /^product\s*name$/i);
  if (iId < 0) {
    return { error: "This does not look like a TCGplayer export — there is no \"TCGplayer ID\" column. Download it from Seller Portal → Pricing → Export From Live." };
  }
  const iNumber = headerIndex(headers, /^number$/i);
  const iSet = headerIndex(headers, /^set\s*name$/i);
  const iCondition = headerIndex(headers, /^condition$/i);
  const iTotal = headerIndex(headers, /^total\s*quantity$/i);
  const iAdd = headerIndex(headers, /^add\s*to\s*quantity$/i);
  const iPrice = headerIndex(headers, /^tcg\s*marketplace\s*price$/i);
  const rows = [];
  for (const raw of table.slice(1)) {
    const cell = (idx) => (idx >= 0 ? String(raw[idx] ?? "").trim() : "");
    const tcgId = cell(iId);
    if (!tcgId) continue;
    const totalRaw = cell(iTotal);
    const addRaw = cell(iAdd);
    const total = totalRaw !== "" && Number.isFinite(Number(totalRaw)) ? Number(totalRaw)
      : addRaw !== "" && Number.isFinite(Number(addRaw)) ? Number(addRaw) : null;
    rows.push({
      tcgId,
      name: cell(iName),
      number: cell(iNumber),
      setName: cell(iSet),
      condition: cell(iCondition),
      totalQuantity: total,
      price: cell(iPrice),
    });
  }
  if (!rows.length) return { error: "That file has a TCGplayer ID column but no data rows." };
  return { rows };
}

// ------------------------------------------------------- stock comparison --

function contains(haystack, needle) {
  if (!needle) return false;
  return haystack.includes(needle);
}

/**
 * compareStock(tcgRows, stockItems) — plain-words differences between the
 * TCGplayer export Joshua downloaded and BossListers stock.
 * tcgRows: from readTcgExport; stockItems: { sku, title, quantity, condition, price }.
 */
function compareStock(tcgRows = [], stockItems = []) {
  const matched = [];
  const onlyOnTcg = [];
  const onlyInBoss = [];
  const ambiguous = [];
  const usedStock = new Set();

  const stocks = stockItems.map((item) => ({
    item,
    title: normalizeName(item.title),
    number: normalizeName(String(item.title).match(/\b\d{1,3}\s*\/\s*\d{2,4}[a-z]?\b/i)?.[0] || ""),
  }));

  // Both sides are normalized the same way (slashes stripped), so "125/197"
  // from the export lines up with "125 197" inside a stock title.
  function numberForms(value) {
    const form = normalizeName(value);
    return form ? [form, normalizeNumber(value)] : [];
  }
  function setForms(value) {
    const raw = String(value || "");
    return [...new Set([raw, ...raw.split(/\s*(?:—|–|:|\s-\s)\s*/)]
      .map((form) => normalizeName(form))
      .filter((form) => form.length > 2))];
  }

  for (const row of tcgRows) {
    const name = normalizeName(row.name);
    const numbers = numberForms(row.number);
    const sets = setForms(row.setName);
    const candidates = stocks.filter((stock) => {
      if (!name || !contains(stock.title, name)) return false;
      if (numbers.some((form) => contains(stock.title, form) || stock.number === form)) return true;
      if (sets.some((form) => contains(stock.title, form))) return true;
      return false;
    });
    const tcgQty = row.totalQuantity;
    const label = [row.name, row.number].filter(Boolean).join(" ");

    if (candidates.length === 1) {
      const stock = candidates[0];
      usedStock.add(stock.item.sku || stock.item.title);
      const bossQty = Number(stock.item.quantity) || 0;
      let message;
      if (tcgQty === null) {
        message = `${label}: TCGplayer export has this card but no quantity column was readable — BossListers stock says ${bossQty}.`;
      } else if (tcgQty === bossQty) {
        message = `${label}: TCGplayer and BossListers both say ${tcgQty} cop${tcgQty === 1 ? "y" : "ies"}.`;
      } else {
        const ahead = tcgQty > bossQty ? "TCGplayer" : "BossListers stock";
        message = `${label}: TCGplayer shows ${tcgQty}, BossListers stock shows ${bossQty} — ${ahead} is ${Math.abs(tcgQty - bossQty)} ahead.`;
      }
      const bossPrice = Number(stock.item.price) || 0;
      const tcgPrice = Number(row.price) || 0;
      if (bossPrice > 0 && tcgPrice > 0 && Math.abs(bossPrice - tcgPrice) >= 0.01) {
        message += ` Prices differ too: TCGplayer ${money(tcgPrice)}, BossListers ${money(bossPrice)}.`;
      }
      matched.push({ label, tcgQty, bossQty, message });
      continue;
    }
    if (candidates.length > 1) {
      ambiguous.push({
        label,
        message: `${label} (${tcgQty == null ? "?" : tcgQty} on TCGplayer) matches ${candidates.length} BossListers items — check these by hand: ${candidates.map((c) => c.item.title).join(" | ")}.`,
      });
      continue;
    }
    onlyOnTcg.push({
      label,
      message: `${label} is on TCGplayer (${tcgQty == null ? "quantity unknown" : `${tcgQty} cop${tcgQty === 1 ? "y" : "ies"}`}) but not in BossListers stock.`,
    });
  }

  for (const stock of stocks) {
    if (usedStock.has(stock.item.sku || stock.item.title)) continue;
    onlyInBoss.push({
      title: stock.item.title,
      message: `\"${stock.item.title}\" is in BossListers stock (${Number(stock.item.quantity) || 0}) but not in this TCGplayer export.`,
    });
  }

  return {
    matched,
    onlyOnTcg,
    onlyInBoss,
    ambiguous,
    counts: {
      matched: matched.length,
      onlyOnTcg: onlyOnTcg.length,
      onlyInBoss: onlyInBoss.length,
      ambiguous: ambiguous.length,
    },
  };
}

/**
 * buildImportMessages(comparison, stockUnavailable) — turn the stock
 * comparison into the list Joshua reads after importing his TCGplayer export:
 * differences first, exact matches counted, capped in plain words.
 */
function buildImportMessages(comparison, stockUnavailable, cap = 40) {
  if (stockUnavailable) {
    return {
      messages: [`${stockUnavailable} Your export is recorded — compare against stock after the next sync.`],
      clean: 0,
      differences: 0,
    };
  }
  if (!comparison) {
    return { messages: ["No stock list to compare against right now."], clean: 0, differences: 0 };
  }
  const differenceMessages = [];
  for (const entry of [...comparison.ambiguous, ...comparison.onlyOnTcg, ...comparison.onlyInBoss]) {
    differenceMessages.push(entry.message);
  }
  for (const entry of comparison.matched) {
    if (entry.tcgQty !== entry.bossQty || entry.message.includes("Prices differ too")) {
      differenceMessages.push(entry.message);
    }
  }
  const clean = comparison.counts.matched
    - comparison.matched.filter((entry) => entry.tcgQty !== entry.bossQty || entry.message.includes("Prices differ too")).length;
  const differences = differenceMessages.length;
  if (!differences) {
    return {
      messages: [`No differences — all ${clean} card${clean === 1 ? "" : "s"} match your BossListers stock exactly.`],
      clean,
      differences: 0,
    };
  }
  const messages = differenceMessages.slice(0, cap);
  if (differences > cap) messages.push(`…and ${differences - cap} more differences — open the export in a spreadsheet to see them all.`);
  if (clean > 0) messages.push(`${clean} card${clean === 1 ? "" : "s"} match your BossListers stock exactly.`);
  return { messages, clean, differences };
}

module.exports = {
  UPLOAD_COLUMNS,
  REFERENCE_COLUMNS,
  EDITABLE_COLUMNS,
  CONDITIONS,
  GRADE_LIST_REASON,
  READY_HINT,
  DISAGREE_PCT,
  mapCondition,
  baseCondition,
  makeCacheKey,
  makeFieldsKey,
  money,
  csvEscape,
  rowsToCsv,
  buildUploadRows,
  parseCsvText,
  readTcgExport,
  compareStock,
  buildImportMessages,
};
