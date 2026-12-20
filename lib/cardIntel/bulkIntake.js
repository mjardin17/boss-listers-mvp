"use strict";

// Part B (1b): "DROP IT ALL IN AT ONCE" safe multi-format intake parser.
// Accepts:
// - Photos (JPEG, PNG, WebP) — single, multi-card 9-pocket binder pages, or many at once
// - ZIP archives of photos / card lists (using existing `jszip`)
// - Spreadsheets: CSV, TSV, Excel .xlsx (using existing `jszip` + `fast-xml-parser`)
// - Pasted text lists (Collectr, TCGplayer, or plain lines)
// - PDFs (safe page-count check + embedded JPEG photo extraction + text-list extraction)
//
// Security rules:
// - Strict file size, page count, zip entry count, and uncompressed size limits.
// - Rejects path traversal / unsafe zip paths (`..`, absolute, drive letters, null bytes).
// - NEVER executes formulas from CSV or Excel sheets; strips/neutralizes formula prefixes.
// - Detects duplicate files added twice via SHA-256 hash.

const crypto = require("node:crypto");
const path = require("node:path");
const zlib = require("node:zlib");
const JSZip = require("jszip");
const { XMLParser } = require("fast-xml-parser");
const { normalizeName } = require("../cardValue/match");
const { normalizeCondition } = require("./buyOffer");

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_BYTES = 40 * 1024 * 1024;
const MAX_ZIP_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_ZIP_FILES = 60;
const MAX_PDF_PAGES = 25;
const MAX_LIST_ROWS = 2000;

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const LIST_EXTS = new Set([".csv", ".tsv", ".txt", ".xlsx"]);

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function isSafeArchivePath(entryName) {
  const raw = String(entryName || "");
  if (!raw || raw.includes("\0")) return false;
  if (raw.startsWith("/") || raw.startsWith("\\")) return false;
  if (/^[a-zA-Z]:/.test(raw)) return false;
  const normalized = raw.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  if (!segments.length) return false;
  if (segments.some((seg) => seg === "." || seg === "..")) return false;
  return true;
}

/**
 * Neutralizes spreadsheet formula cells so formulas are never executed on import or re-export.
 */
function sanitizeCellValue(value) {
  if (value === null || value === undefined) return "";
  let s = String(value).replace(/\u0000/g, "").trim();
  // Strip leading spreadsheet formula triggers (`=`, `@`, or leading `=SUM(...)` / `+cmd` / `-cmd`).
  // Keep plain negative numbers only if they are purely numeric (which card names/sets aren't anyway).
  if (/^[=@]/.test(s) || /^[+-](?![0-9]+(?:\.[0-9]+)?$)/.test(s)) {
    s = s.replace(/^[=+@-]+/, "").trim();
  }
  return s.slice(0, 240);
}

/**
 * RFC-4180 CSV / TSV parser supporting quoted fields and embedded commas/newlines.
 */
function parseDelimitedText(text, delimiter = null) {
  const clean = String(text || "").replace(/^\uFEFF/, "");
  if (!clean.trim()) return [];
  const firstLine = clean.split(/\r?\n/, 1)[0] || "";
  const sep = delimiter || (firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",");

  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(sanitizeCellValue(field));
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(sanitizeCellValue(field));
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      field = "";
      if (rows.length > MAX_LIST_ROWS + 1) break;
    } else {
      field += ch;
    }
  }
  row.push(sanitizeCellValue(field));
  if (row.some((c) => c !== "") && rows.length <= MAX_LIST_ROWS + 1) rows.push(row);
  return rows;
}

function colRefToIndex(ref) {
  const letters = String(ref || "").replace(/[^A-Z]/gi, "").toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

/**
 * Safely reads the first worksheet of an .xlsx file using existing `jszip` + `fast-xml-parser`.
 * NEVER evaluates Excel formulas (`<f>` tags are ignored completely; only static cached `<v>` / `<t>` values are read).
 */
async function parseXlsxBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Empty Excel file.");
  if (buffer.length > MAX_FILE_BYTES) throw new Error("Excel file exceeds the 25 MB limit.");
  const zip = await JSZip.loadAsync(buffer);

  // Guard zip-bomb & unsafe paths inside xlsx
  let totalUncompressed = 0;
  for (const [entryName, entry] of Object.entries(zip.files)) {
    const rawName = entry.unsafeOriginalName || entryName;
    if (!isSafeArchivePath(entryName) || !isSafeArchivePath(rawName)) {
      throw new Error("Unsafe path inside Excel archive.");
    }
    if (!entry.dir) {
      const size = entry._data?.uncompressedSize || 0;
      totalUncompressed += size;
      if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error("Excel file expands beyond safe size limits.");
      }
    }
  }

  const xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    parseTagValue: false,
    trimValues: false,
  });

  // 1. Shared strings table (optional)
  const sharedStrings = [];
  const ssFile = zip.file("xl/sharedStrings.xml");
  if (ssFile) {
    const ssXml = await ssFile.async("string");
    const parsed = xmlParser.parse(ssXml);
    const sis = parsed?.sst?.si;
    const list = Array.isArray(sis) ? sis : sis ? [sis] : [];
    for (const si of list) {
      if (typeof si?.t === "string") sharedStrings.push(si.t);
      else if (si?.t && typeof si.t["#text"] === "string") sharedStrings.push(si.t["#text"]);
      else if (Array.isArray(si?.r)) {
        sharedStrings.push(si.r.map((run) => (typeof run?.t === "string" ? run.t : run?.t?.["#text"] || "")).join(""));
      } else {
        sharedStrings.push("");
      }
    }
  }

  // 2. First worksheet
  const sheetName = Object.keys(zip.files)
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort()[0];
  if (!sheetName) throw new Error("No worksheet found in Excel file.");

  const sheetXml = await zip.file(sheetName).async("string");
  const sheet = xmlParser.parse(sheetXml);
  const rawRows = sheet?.worksheet?.sheetData?.row;
  const rowList = Array.isArray(rawRows) ? rawRows : rawRows ? [rawRows] : [];

  const rows = [];
  for (const r of rowList) {
    if (rows.length > MAX_LIST_ROWS + 1) break;
    const cells = Array.isArray(r?.c) ? r.c : r?.c ? [r.c] : [];
    const out = [];
    for (const c of cells) {
      const colIdx = c["@_r"] ? colRefToIndex(c["@_r"]) : out.length;
      const type = c["@_t"] || "";
      // Intentionally ignore `c.f` (formula text) — NEVER run or trust formulas.
      let val = "";
      if (type === "s") {
        const idx = Number(c.v);
        val = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : "";
      } else if (type === "inlineStr") {
        val = typeof c.is?.t === "string" ? c.is.t : (c.is?.t?.["#text"] || "");
      } else if (c.v !== undefined && c.v !== null) {
        val = String(c.v);
      }
      out[colIdx] = sanitizeCellValue(val);
    }
    for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = "";
    if (out.some((v) => v !== "")) rows.push(out);
  }
  return rows;
}

const HEADER_ALIASES = Object.freeze({
  name: ["name", "card name", "product name", "product", "card", "title", "pokemon", "player"],
  set: ["set", "set name", "expansion", "series", "group", "edition set"],
  number: ["number", "card number", "collector number", "card #", "#", "no", "num", "set number"],
  condition: ["condition", "card condition", "cond", "grade condition"],
  quantity: ["quantity", "qty", "count", "copies", "amount", "owned", "add to quantity", "total quantity"],
  version: ["version", "variant", "printing", "finish", "foil", "holofoil", "rarity/variant", "variance"],
  firstEdition: ["first edition", "1st edition", "edition"],
  gradedCompany: ["grading company", "grader", "company", "slab company"],
  grade: ["grade", "slab grade"],
  certNumber: ["cert", "cert number", "certification", "cert #"],
});

/**
 * Detects columns from header names (Collectr, TCGplayer, custom exports).
 * Returns `needsColumnMapping: true` ONLY when name cannot be identified confidently.
 */
function detectListColumns(headers = []) {
  const mapping = {};
  const usedCols = new Set();
  const normHeaders = headers.map((h) => normalizeName(h));

  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const exactIdx = normHeaders.findIndex((h, idx) => !usedCols.has(idx) && aliases.includes(h));
    if (exactIdx >= 0) {
      mapping[field] = exactIdx;
      usedCols.add(exactIdx);
      continue;
    }
    const partialIdx = normHeaders.findIndex((h, idx) => !usedCols.has(idx) && aliases.some((a) => h.includes(a)));
    if (partialIdx >= 0) {
      mapping[field] = partialIdx;
      usedCols.add(partialIdx);
    }
  }

  const unsureHeaders = headers.filter((_, idx) => !usedCols.has(idx));
  const needsColumnMapping = mapping.name === undefined;
  return { mapping, unsureHeaders, needsColumnMapping };
}

/**
 * Converts parsed table rows (header + data rows) into Buy Offer draft card items.
 * Never invents prices or sets condition to Near Mint when blank.
 */
function parseCardListRows(rows = [], { columnMap = null, sourceFile = "pasted_list" } = {}) {
  if (!Array.isArray(rows) || !rows.length) {
    return { items: [], headers: [], mapping: {}, needsColumnMapping: false, skippedRows: 0, warnings: [] };
  }

  // Check if row 0 looks like a header row or plain pasted lines (e.g. "1 Charizard 4/102 Base Set")
  const firstRow = rows[0];
  const auto = detectListColumns(firstRow);
  const effectiveMap = columnMap && typeof columnMap === "object" ? { ...auto.mapping, ...columnMap } : auto.mapping;

  // Handle single-column pasted text like: "2x Charizard 4/102 Base Set LP"
  if (firstRow.length === 1 && effectiveMap.name === undefined) {
    const items = [];
    for (let i = 0; i < Math.min(rows.length, MAX_LIST_ROWS); i++) {
      const line = sanitizeCellValue(rows[i][0]);
      if (!line) continue;
      const qtyMatch = line.match(/^(\d+)\s*x?\s+(.+)$/i);
      const quantity = qtyMatch ? Math.max(1, Math.min(999, Number(qtyMatch[1]))) : 1;
      const rest = qtyMatch ? qtyMatch[2].trim() : line;
      const numMatch = rest.match(/\b(\d{1,4}\/\d{1,4}|[A-Z]{2,5}\d{1,4})\b/i);
      const number = numMatch ? numMatch[1] : null;
      const name = (numMatch ? rest.slice(0, numMatch.index) : rest).trim() || rest;
      const afterNum = numMatch ? rest.slice(numMatch.index + numMatch[0].length).trim() : "";
      items.push({
        id: `list-${crypto.randomUUID()}`,
        sourceType: "list_text",
        sourceFile,
        rowIndex: i + 1,
        name,
        set: afterNum || null,
        number,
        version: null,
        firstEdition: /\b1st\s*ed/i.test(rest),
        condition: "not_checked",
        quantity,
        confirmed: false, // Must be matched/confirmed before counting in offer!
        confirmedInHand: false,
        trustedPriceCents: null,
      });
    }
    return { items, headers: [], mapping: {}, needsColumnMapping: false, skippedRows: 0, warnings: [] };
  }

  if (effectiveMap.name === undefined) {
    return {
      items: [],
      headers: firstRow,
      mapping: effectiveMap,
      needsColumnMapping: true,
      skippedRows: 0,
      warnings: ["Could not tell which column has the card name. Pick the column headings below."],
    };
  }

  const dataRows = rows.slice(1, MAX_LIST_ROWS + 1);
  const warnings = [];
  if (rows.length - 1 > MAX_LIST_ROWS) {
    warnings.push(`List had ${rows.length - 1} rows; only the first ${MAX_LIST_ROWS} rows were read for safety.`);
  }

  const items = [];
  let skippedRows = 0;
  for (let i = 0; i < dataRows.length; i++) {
    const r = dataRows[i];
    const get = (field) => {
      const idx = effectiveMap[field];
      return idx !== undefined && idx !== null && r[idx] !== undefined ? sanitizeCellValue(r[idx]) : "";
    };
    const name = get("name");
    if (!name) {
      skippedRows++;
      continue;
    }
    const set = get("set") || null;
    const number = get("number") || null;
    const rawCond = get("condition");
    const condition = rawCond ? normalizeCondition(rawCond) : "not_checked";
    const rawQty = Number(get("quantity"));
    const quantity = Number.isInteger(rawQty) && rawQty > 0 ? Math.min(9999, rawQty) : 1;
    const version = get("version") || null;
    const firstEdRaw = get("firstEdition");
    const firstEdition = /^(?:1|true|yes|1st|first)/i.test(firstEdRaw) || /\b1st\s*edition\b/i.test(version || "");
    const gradedCompany = get("gradedCompany") || null;
    const grade = get("grade") || null;
    const certNumber = get("certNumber") || null;
    const graded = Boolean(gradedCompany && grade);

    items.push({
      id: `list-${crypto.randomUUID()}`,
      sourceType: "list_file",
      sourceFile,
      rowIndex: i + 2,
      name,
      set,
      number,
      version,
      firstEdition,
      condition: graded ? "near_mint" : condition,
      quantity,
      graded,
      ...(graded ? { slab: { company: gradedCompany, grade, certNumber, certStatus: "read_not_verified" } } : {}),
      // Every imported list row starts unconfirmed until matched to the real catalog (or confirmed by owner).
      confirmed: false,
      confirmedInHand: false,
      trustedPriceCents: null,
    });
  }

  return {
    items,
    headers: firstRow,
    mapping: effectiveMap,
    needsColumnMapping: false,
    skippedRows,
    warnings,
  };
}

/**
 * Safely inspects a PDF buffer without executing scripts or external binaries:
 * - Enforces magic header `%PDF-`, size limit, and MAX_PDF_PAGES limit.
 * - Extracts embedded JPEG images (scanned binder pages / card photos).
 * - Also extracts plain text lines if no images are embedded (exported card list PDFs).
 */
function extractPdfContents(buffer, { fileName = "document.pdf", maxPages = MAX_PDF_PAGES } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) throw new Error("Empty or invalid PDF file.");
  if (buffer.length > MAX_FILE_BYTES) throw new Error(`PDF exceeds the ${Math.round(MAX_FILE_BYTES / (1024 * 1024))} MB limit.`);
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new Error("File is not a valid PDF document.");
  }

  const latin = buffer.toString("latin1");
  // Count individual /Type /Page objects (excluding /Type /Pages)
  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g) || [];
  const pageCount = pageMatches.length || 1;
  if (pageCount > maxPages) {
    throw new Error(`PDF has ${pageCount} pages, which exceeds the ${maxPages}-page limit.`);
  }

  // 1. Extract embedded JPEG images (SOI FF D8 FF ... EOI FF D9 inside PDF streams)
  const photos = [];
  const SOI = Buffer.from([0xff, 0xd8, 0xff]);
  const EOI = Buffer.from([0xff, 0xd9]);
  let offset = 0;
  while (offset < buffer.length && photos.length < maxPages * 2) {
    const start = buffer.indexOf(SOI, offset);
    if (start < 0) break;
    const end = buffer.indexOf(EOI, start + 3);
    if (end < 0) break;
    const slice = buffer.subarray(start, end + 2);
    // Ignore tiny thumbnails (< 2 KB)
    if (slice.length >= 2048 && slice.length <= MAX_FILE_BYTES) {
      photos.push({
        fileName: `${path.basename(fileName, ".pdf")}-img-${photos.length + 1}.jpg`,
        mediaType: "image/jpeg",
        extension: "jpg",
        buffer: Buffer.from(slice),
        hash: sha256Hex(slice),
      });
    }
    offset = end + 2;
  }

  // 2. If no embedded JPEG photos, try extracting simple text streams (for text PDF card lists)
  const textLines = [];
  if (!photos.length) {
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match;
    while ((match = streamRegex.exec(latin)) !== null && textLines.length < MAX_LIST_ROWS) {
      let chunk = match[1];
      // Attempt FlateDecode inflate if compressed
      if (chunk.length > 2 && chunk.charCodeAt(0) === 0x78) {
        try {
          chunk = zlib.inflateSync(Buffer.from(chunk, "latin1")).toString("latin1");
        } catch { /* not zlib */ }
      }
      const tjMatches = chunk.match(/\(([^()\\]{2,200})\)\s*Tj/g) || [];
      for (const m of tjMatches) {
        const inner = m.slice(1, m.lastIndexOf(")")).trim();
        if (inner) textLines.push(sanitizeCellValue(inner));
      }
    }
  }

  return { pageCount, photos, textLines };
}

/**
 * Safely unpacks a ZIP archive of photos or card lists.
 * Enforces compressed size, uncompressed size, entry count, and safe relative paths.
 */
async function unpackZipBuffer(buffer, {
  fileName = "archive.zip",
  maxCompressedBytes = MAX_ZIP_BYTES,
  maxUncompressedBytes = MAX_ZIP_UNCOMPRESSED_BYTES,
  maxFiles = MAX_ZIP_FILES,
} = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Empty ZIP file.");
  if (buffer.length > maxCompressedBytes) {
    throw new Error(`ZIP file "${fileName}" exceeds the ${Math.round(maxCompressedBytes / (1024 * 1024))} MB size limit.`);
  }

  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error(`"${fileName}" is not a valid ZIP archive.`);
  }

  // Check EVERY entry (including directories & JSZip unsafeOriginalName) for path traversal first.
  for (const entry of Object.values(zip.files)) {
    const rawName = entry.unsafeOriginalName || entry.name;
    if (!isSafeArchivePath(entry.name) || !isSafeArchivePath(rawName)) {
      throw new Error(`Unsafe path "${rawName}" rejected in ZIP archive.`);
    }
  }

  const entries = Object.values(zip.files).filter((entry) => !entry.dir && !/^__MACOSX\//i.test(entry.name) && !path.basename(entry.name).startsWith("._"));
  if (entries.length > maxFiles) {
    throw new Error(`ZIP file "${fileName}" contains ${entries.length} files, exceeding the limit of ${maxFiles}.`);
  }

  let totalUncompressed = 0;
  const unpacked = [];
  const rejected = [];

  for (const entry of entries) {
    const rawName = entry.unsafeOriginalName || entry.name;
    if (!isSafeArchivePath(entry.name) || !isSafeArchivePath(rawName)) {
      throw new Error(`Unsafe path "${rawName}" rejected in ZIP archive.`);
    }
    const declaredSize = entry._data?.uncompressedSize || 0;
    if (declaredSize > MAX_FILE_BYTES || totalUncompressed + declaredSize > maxUncompressedBytes) {
      throw new Error(`ZIP file "${fileName}" expands beyond the ${Math.round(maxUncompressedBytes / (1024 * 1024))} MB safe limit.`);
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (!IMAGE_EXTS.has(ext) && !LIST_EXTS.has(ext) && ext !== ".pdf") {
      rejected.push({ fileName: entry.name, reason: `Unsupported file type (${ext || "unknown"}).` });
      continue;
    }
    const bytes = await entry.async("nodebuffer");
    totalUncompressed += bytes.length;
    if (bytes.length > MAX_FILE_BYTES || totalUncompressed > maxUncompressedBytes) {
      throw new Error(`ZIP file "${fileName}" expands beyond the ${Math.round(maxUncompressedBytes / (1024 * 1024))} MB safe limit.`);
    }
    unpacked.push({ fileName: path.basename(entry.name), archivePath: entry.name, buffer: bytes });
  }

  return { unpacked, rejected };
}

function sniffImageMediaType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mediaType: "image/jpeg", extension: "jpg" };
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return { mediaType: "image/png", extension: "png" };
  if (buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    return { mediaType: "image/webp", extension: "webp" };
  }
  return null;
}

/**
 * Main entry point for "DROP IT ALL IN AT ONCE" (Part B 1b).
 * Handles photos, ZIPs, PDFs, CSV/TSV/XLSX files, and pasted text cleanly.
 * One bad file fails alone with an actionable error; duplicate files are flagged via SHA-256.
 */
async function ingestDropBatch({
  files = [], // [{ fileName, buffer, mediaType? }]
  pastedText = "",
  existingHashes = [],
  columnMap = null,
  limits = {},
} = {}) {
  const seenHashes = new Set(Array.isArray(existingHashes) ? existingHashes : []);
  const newHashes = [];
  const photos = [];
  const listItems = [];
  const warnings = [];
  const errors = [];
  const duplicates = [];
  let needsColumnMapping = false;
  let detectedHeaders = [];
  let suggestedMapping = {};

  async function processSingleFile(file) {
    const fileName = String(file?.fileName || "file");
    const buffer = Buffer.isBuffer(file?.buffer) ? file.buffer : Buffer.from(file?.buffer || "");
    const ext = path.extname(fileName).toLowerCase();

    if (!buffer.length) {
      errors.push({ fileName, reason: "File is empty." });
      return;
    }

    const hash = sha256Hex(buffer);
    if (seenHashes.has(hash)) {
      duplicates.push({ fileName, hash, reason: `"${fileName}" was already added — skipped duplicate.` });
      return;
    }

    if (ext === ".zip") {
      try {
        const { unpacked, rejected } = await unpackZipBuffer(buffer, {
          fileName,
          maxCompressedBytes: limits.maxZipBytes ?? MAX_ZIP_BYTES,
          maxUncompressedBytes: limits.maxZipUncompressedBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES,
          maxFiles: limits.maxZipFiles ?? MAX_ZIP_FILES,
        });
        seenHashes.add(hash);
        newHashes.push(hash);
        for (const rej of rejected) errors.push(rej);
        for (const child of unpacked) await processSingleFile(child);
      } catch (err) {
        errors.push({ fileName, reason: err.message });
      }
      return;
    }

    if (buffer.length > (limits.maxFileBytes ?? MAX_FILE_BYTES)) {
      errors.push({ fileName, reason: `"${fileName}" exceeds the 25 MB file size limit.` });
      return;
    }

    if (ext === ".pdf") {
      try {
        const pdf = extractPdfContents(buffer, { fileName, maxPages: limits.maxPdfPages ?? MAX_PDF_PAGES });
        seenHashes.add(hash);
        newHashes.push(hash);
        if (pdf.photos.length > 0) {
          for (const p of pdf.photos) {
            if (!seenHashes.has(p.hash)) {
              seenHashes.add(p.hash);
              newHashes.push(p.hash);
              photos.push(p);
            }
          }
        } else if (pdf.textLines.length > 0) {
          const parsed = parseCardListRows(pdf.textLines.map((l) => [l]), { sourceFile: fileName });
          listItems.push(...parsed.items);
        } else {
          errors.push({ fileName, reason: "No readable card photos or card list text found in this PDF." });
        }
      } catch (err) {
        errors.push({ fileName, reason: err.message });
      }
      return;
    }

    if (ext === ".xlsx") {
      try {
        const rows = await parseXlsxBuffer(buffer);
        seenHashes.add(hash);
        newHashes.push(hash);
        const parsed = parseCardListRows(rows, { columnMap, sourceFile: fileName });
        if (parsed.needsColumnMapping) {
          needsColumnMapping = true;
          detectedHeaders = parsed.headers;
          suggestedMapping = parsed.mapping;
        }
        listItems.push(...parsed.items);
        warnings.push(...parsed.warnings);
      } catch (err) {
        errors.push({ fileName, reason: err.message });
      }
      return;
    }

    if (ext === ".csv" || ext === ".tsv" || ext === ".txt") {
      try {
        const text = buffer.toString("utf8");
        const rows = parseDelimitedText(text, ext === ".tsv" ? "\t" : null);
        seenHashes.add(hash);
        newHashes.push(hash);
        const parsed = parseCardListRows(rows, { columnMap, sourceFile: fileName });
        if (parsed.needsColumnMapping) {
          needsColumnMapping = true;
          detectedHeaders = parsed.headers;
          suggestedMapping = parsed.mapping;
        }
        listItems.push(...parsed.items);
        warnings.push(...parsed.warnings);
      } catch (err) {
        errors.push({ fileName, reason: err.message });
      }
      return;
    }

    if (IMAGE_EXTS.has(ext) || /^image\//i.test(String(file?.mediaType || ""))) {
      const sniffed = sniffImageMediaType(buffer);
      if (!sniffed) {
        errors.push({ fileName, reason: `"${fileName}" is not a valid JPEG, PNG, or WebP photo.` });
        return;
      }
      seenHashes.add(hash);
      newHashes.push(hash);
      photos.push({
        fileName,
        mediaType: sniffed.mediaType,
        extension: sniffed.extension,
        buffer,
        hash,
      });
      return;
    }

    errors.push({ fileName, reason: `Unsupported file type "${ext || "unknown"}". Drop photos, PDF, ZIP, CSV, or Excel (.xlsx).` });
  }

  for (const file of (Array.isArray(files) ? files : [])) {
    await processSingleFile(file);
  }

  if (typeof pastedText === "string" && pastedText.trim()) {
    const pasteHash = sha256Hex(Buffer.from(pastedText.trim(), "utf8"));
    if (seenHashes.has(pasteHash)) {
      duplicates.push({ fileName: "pasted_text", hash: pasteHash, reason: "The same pasted card list was already added — skipped duplicate." });
    } else {
      seenHashes.add(pasteHash);
      newHashes.push(pasteHash);
      const rows = parseDelimitedText(pastedText);
      const parsed = parseCardListRows(rows, { columnMap, sourceFile: "pasted_text" });
      if (parsed.needsColumnMapping) {
        needsColumnMapping = true;
        detectedHeaders = parsed.headers;
        suggestedMapping = parsed.mapping;
      }
      listItems.push(...parsed.items);
      warnings.push(...parsed.warnings);
    }
  }

  return {
    photos,
    listItems,
    warnings,
    errors,
    duplicates,
    newHashes,
    needsColumnMapping,
    detectedHeaders,
    suggestedMapping,
  };
}

module.exports = {
  MAX_FILE_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_UNCOMPRESSED_BYTES,
  MAX_ZIP_FILES,
  MAX_PDF_PAGES,
  MAX_LIST_ROWS,
  sha256Hex,
  isSafeArchivePath,
  sanitizeCellValue,
  parseDelimitedText,
  parseXlsxBuffer,
  detectListColumns,
  parseCardListRows,
  extractPdfContents,
  unpackZipBuffer,
  sniffImageMediaType,
  ingestDropBatch,
};
