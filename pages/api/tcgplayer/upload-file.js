// pages/api/tcgplayer/upload-file.js — build the TCGplayer Seller Portal upload CSV.
//
// GET  → candidates (Card Brain batches + stock), column list, grade list, last import
// POST { action: "preview", selected, game, edits }
//      → review rows + warnings + a CSV of the ready rows (download uses this)
// POST { action: "grade", selected }
//      → "send these to grade instead": runs the graded finder; cards whose graded
//        value beats raw join the grade list and drop out of the upload
// POST { action: "ungrade", entryKey }
//      → take a card back off the grade list
//
// Nothing here posts, lists or uploads anything to TCGplayer. The CSV only downloads;
// Joshua uploads it in the Seller Portal himself. Every fact in a row comes from the
// TCGCSV catalog mirror or from his own read-back export — unmatched cards go to
// "needs a manual match" and are never guessed. See docs/TCGPLAYER_UPLOAD_FORMAT.md.

"use strict";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { listStock } = require("../../../lib/supabaseInventory");
const { getBatch, listBatches } = require("../../../lib/cardBrainBatch");
const { stockStage } = require("../../../lib/stockList");
const { categoryForCard } = require("../../../lib/cardValue/source");
const { deriveFieldsFromTitle, matchCard, getGroups, GAMES } = require("../../../lib/tcgplayer/catalog");
const { rawConsensus } = require("../../../lib/tcgplayer/consensus");
const {
  buildUploadRows, UPLOAD_COLUMNS, CONDITIONS, makeFieldsKey,
} = require("../../../lib/tcgplayer/format");
const { readJson, updateJson } = require("../../../lib/tcgplayer/store");
const { readSettings, runBatch } = require("../../../lib/gradedFinder");
const { usageStatus, creditStatus } = require("../../../lib/intake/soldComps");

export const config = { maxDuration: 60 };

const MAX_SELECTION = 40;
const GRADE_LIST = "grade-shortlist.json";
const SKU_CACHE = "sku-cache.json";
const IMPORTS = "imports.json";

// One serial queue with a small gap so a preview never hammers TCGCSV
// (per-client throttles do not cover the several clients one run creates).
let fetchQueue = Promise.resolve();
function throttledFetch(url, options) {
  const run = fetchQueue.then(() => fetch(url, options));
  const pause = () => new Promise((resolve) => { setTimeout(resolve, 100); });
  fetchQueue = run.then(pause, pause);
  return run;
}

async function loadCreditBudget() {
  try {
    const usage = await usageStatus();
    if (usage.ok) return { remaining: usage.remaining, used: usage.used };
  } catch { /* fall back to local below */ }
  const local = creditStatus();
  return { remaining: local.remaining, used: local.used };
}

function bad(res, error, status = 400) {
  return res.status(status).json({ ok: false, error });
}

async function stockCandidates(tenantId) {
  try {
    const products = await listStock(tenantId);
    return {
      items: products.map((p) => ({
        sku: p.sku,
        title: p.title,
        quantity: Number(p.quantity) || 0,
        condition: p.condition || null,
        price: Number(p.price) || 0,
        stage: stockStage(p),
      })),
      unavailable: null,
    };
  } catch {
    return { items: [], unavailable: "Your stock list could not be loaded right now — the database is not reachable from this environment." };
  }
}

/**
 * Turn the page's pick list into ready items: real fields for Card Brain cards,
 * fields derived from the literal title for stock cards (number/set/name only
 * when they are actually in the title and in TCGplayer's group list).
 */
async function prepareItems(selected, tenantId, game) {
  const picks = Array.isArray(selected) ? selected : [];
  if (!picks.length) throw Object.assign(new Error("Pick at least one card first."), { status: 400 });
  if (picks.length > MAX_SELECTION) {
    throw Object.assign(new Error(`Pick ${MAX_SELECTION} cards or fewer at a time — the review screen is meant to be read row by row.`), { status: 400 });
  }

  const wantsStock = picks.some((p) => p && p.source === "stock");
  const categoryId = game !== undefined && game !== null && game !== "" ? Number(game) : null;
  if (wantsStock && (!categoryId || !GAMES.some((g) => g.id === categoryId))) {
    throw Object.assign(new Error("Pick which game these cards are from (Pokemon, Magic, …) before matching them."), { status: 400 });
  }

  const items = [];
  const batchCache = new Map();
  let stockRows = null;

  for (const pick of picks) {
    if (!pick || typeof pick !== "object") continue;
    if (pick.source === "stock") {
      if (!stockRows) stockRows = await stockCandidates(tenantId);
      const found = stockRows.items.find((row) => row.sku === String(pick.sku || ""));
      if (!found) continue;
      items.push({
        key: `stock:${found.sku}`,
        title: found.title,
        quantity: found.quantity,
        condition: found.condition,
        fields: null,
        categoryId,
      });
      continue;
    }
    if (pick.source === "batch") {
      const batchId = String(pick.batchId || "");
      if (!batchId) continue;
      if (!batchCache.has(batchId)) batchCache.set(batchId, await getBatch(tenantId, batchId));
      const batch = batchCache.get(batchId);
      if (!batch) continue;
      const confirmed = (batch.items || []).filter(
        (entry) => entry.identification && entry.identification.status === "confirmed",
      );
      const chosen = pick.all ? confirmed : confirmed.filter((entry) => entry.id === String(pick.itemId || ""));
      for (const entry of chosen) {
        const fields = { ...(entry.identification.fields || {}) };
        items.push({
          key: `batch:${batchId}:${entry.id}`,
          title: fields.name
            ? [fields.name, fields.set, fields.cardNumber].filter(Boolean).join(" ")
            : String(entry.filename || entry.id),
          quantity: 1,
          condition: null,
          fields,
          categoryId: categoryForCard({ fields }) || categoryId,
        });
      }
    }
  }

  if (!items.length) throw Object.assign(new Error("None of those picks are available right now."), { status: 400 });

  // Derive stock fields once per game group, using only the fetched group list.
  // A catalog that cannot be reached degrades to empty groups + a flagged
  // reason — the preview never dies because the network hiccuped.
  const groupsByCat = new Map();
  const failedCats = new Set();
  const needCats = [...new Set(items.filter((i) => !i.fields && i.categoryId).map((i) => i.categoryId))];
  for (const cat of needCats) {
    try {
      groupsByCat.set(cat, await getGroups(cat, throttledFetch));
    } catch {
      failedCats.add(cat);
      groupsByCat.set(cat, []);
    }
  }
  for (const item of items) {
    if (!item.fields) {
      const groups = item.categoryId ? groupsByCat.get(item.categoryId) || [] : [];
      item.fields = deriveFieldsFromTitle(item.title, groups);
    }
    if (item.categoryId && failedCats.has(item.categoryId)) item.catalogUnreachable = true;
  }
  return { items, groupsByCat };
}

const CATALOG_DOWN = "TCGplayer's catalog could not be reached right now — try Review again in a moment.";

async function gradeListFor(tenantId) {
  const all = await readJson(GRADE_LIST, {});
  return Array.isArray(all[tenantId]) ? all[tenantId] : [];
}

async function setGradeList(tenantId, entries) {
  const all = await readJson(GRADE_LIST, {});
  all[tenantId] = entries;
  await updateJson(GRADE_LIST, {}, () => all);
  return entries;
}

async function handlePreview(req, res, session) {
  const body = req.body || {};
  const tenantId = session.tenantId || session.userId;
  const { items, groupsByCat } = await prepareItems(body.selected, tenantId, body.game);

  const skuCache = await readJson(SKU_CACHE, { entries: {} });
  const importCache = (skuCache && skuCache.entries) || {};
  const shortlist = await gradeListFor(tenantId);
  const shortlistKeys = new Set(shortlist.map((entry) => entry.fieldsKey));

  const matches = {};
  const consensusBy = {};
  const kept = [];
  let blockedCount = 0;

  for (const item of items) {
    const fields = item.fields || {};
    const hasFacts = Boolean(fields.name && fields.set && fields.cardNumber);
    if (hasFacts) {
      try {
        const consensus = await rawConsensus(fields, { fetchImpl: throttledFetch });
        if (consensus.excluded) { blockedCount += 1; continue; } // guard hit — name never shown
        consensusBy[item.key] = { value: consensus.value, confidence: consensus.confidence };
      } catch {
        consensusBy[item.key] = null;
      }
    } else {
      consensusBy[item.key] = null;
    }
    if (item.catalogUnreachable) {
      matches[item.key] = { status: "no_match", reason: CATALOG_DOWN };
    } else if (item.categoryId && hasFacts) {
      try {
        matches[item.key] = await matchCard({
          fields: item.fields,
          categoryId: item.categoryId,
          fetchImpl: throttledFetch,
          groups: groupsByCat.get(item.categoryId) || null,
        });
      } catch {
        matches[item.key] = { status: "no_match", reason: CATALOG_DOWN };
      }
    } else {
      matches[item.key] = {
        status: "no_match",
        reason: hasFacts
          ? "Pick which game this card is from before it can be matched."
          : "This card is missing a name, set, or card number (like 125/197) — match it by hand.",
      };
    }
    kept.push(item);
  }

  const gradeKeys = kept
    .filter((item) => item.fields && shortlistKeys.has(makeFieldsKey(item.fields)))
    .map((item) => item.key);

  const built = buildUploadRows({
    items: kept,
    matches,
    consensusBy,
    importCache,
    edits: body.edits && typeof body.edits === "object" ? body.edits : {},
    gradeKeys,
  });

  return res.status(200).json({
    ok: true,
    rows: built.rows,
    needsManualMatch: built.needsManualMatch,
    blockedCount: blockedCount + built.blockedCount,
    gradeSentCount: built.gradeSentCount,
    readyCount: built.readyCount,
    skippedCount: built.skippedCount,
    csv: built.csv,
    gradeList: shortlist,
  });
}

async function handleGrade(req, res, session) {
  const body = req.body || {};
  const tenantId = session.tenantId || session.userId;
  const { items } = await prepareItems(body.selected, tenantId, body.game);
  const cards = items
    .filter((item) => item.fields && item.fields.name && item.fields.cardNumber && item.fields.graded !== true)
    .map((item) => ({ id: item.key, fields: item.fields }));
  if (!cards.length) {
    return bad(res, "None of these have a card name and number, so there is nothing to check for grading.");
  }

  const budget = await loadCreditBudget();
  const run = await runBatch({
    cards,
    settings: readSettings(),
    fetchImpl: throttledFetch,
    creditBudget: budget,
  });

  const profitable = (run.candidates || []).filter((c) => c.profit != null && c.profit > 0);
  const shortlist = await gradeListFor(tenantId);
  const byKey = new Map(shortlist.map((entry) => [entry.fieldsKey, entry]));
  for (const card of profitable) {
    const fieldsKey = makeFieldsKey(card.fields || {});
    const previous = byKey.get(fieldsKey);
    byKey.set(fieldsKey, {
      fieldsKey,
      title: [card.name, card.set, card.cardNumber].filter(Boolean).join(" "),
      profit: card.profit,
      expectedValue: card.expectedValue,
      raw: card.raw ? card.raw.value : null,
      addedAt: (previous && previous.addedAt) || new Date().toISOString(),
    });
  }
  const next = [...byKey.values()];
  await setGradeList(tenantId, next);

  let message;
  if (profitable.length) {
    message = `${profitable.length} card${profitable.length === 1 ? "" : "s"} would be worth more graded than raw — added to the grade list and left out of the TCGplayer upload.`;
  } else if ((run.candidates || []).length) {
    message = "Graded prices came back, but none beat the raw price — everything stays in the upload.";
  } else if (budget.remaining != null && budget.remaining < 42) {
    message = "No SoldComps credit left this month, so no graded prices were checked — nothing changed.";
  } else {
    message = "No graded sales evidence came back for these cards — nothing changed.";
  }
  return res.status(200).json({ ok: true, message, gradeList: next, graded: profitable.length });
}

async function handleUngrade(req, res, session) {
  const tenantId = session.tenantId || session.userId;
  const entryKey = String((req.body && req.body.entryKey) || "");
  if (!entryKey) return bad(res, "Missing entry.");
  const shortlist = await gradeListFor(tenantId);
  const next = shortlist.filter((entry) => entry.fieldsKey !== entryKey);
  await setGradeList(tenantId, next);
  return res.status(200).json({ ok: true, gradeList: next });
}

async function handleGet(req, res, session) {
  const tenantId = session.tenantId || session.userId;
  const batchId = typeof req.query.batchId === "string" ? req.query.batchId : null;

  if (batchId) {
    const batch = await getBatch(tenantId, batchId);
    if (!batch) return bad(res, "That batch was not found.", 404);
    const cards = (batch.items || [])
      .filter((entry) => entry.identification && entry.identification.status === "confirmed")
      .map((entry) => ({
        id: entry.id,
        ordinal: entry.ordinal,
        filename: entry.filename,
        graded: Boolean(entry.identification.fields && entry.identification.fields.graded),
        name: (entry.identification.fields && entry.identification.fields.name) || null,
        set: (entry.identification.fields && entry.identification.fields.set) || null,
        number: (entry.identification.fields && entry.identification.fields.cardNumber) || null,
      }));
    return res.status(200).json({ ok: true, batch: { id: batch.id, purpose: batch.purpose, total: batch.total, createdAt: batch.createdAt }, cards });
  }

  const [stock, batches, gradeList, imports] = await Promise.all([
    stockCandidates(tenantId),
    listBatches(tenantId, 10).catch(() => []),
    gradeListFor(tenantId),
    readJson(IMPORTS, {}),
  ]);
  const last = imports && imports[tenantId] && imports[tenantId].last ? imports[tenantId].last : null;
  return res.status(200).json({
    ok: true,
    columns: UPLOAD_COLUMNS,
    conditions: CONDITIONS,
    games: GAMES,
    maxSelection: MAX_SELECTION,
    stock: stock.items,
    stockUnavailable: stock.unavailable,
    batches: batches.map((batch) => ({
      id: batch.id,
      purpose: batch.purpose,
      status: batch.status,
      total: batch.total,
      completed: batch.completed,
      createdAt: batch.createdAt,
      confirmed: (batch.items || []).filter((entry) => entry.identification && entry.identification.status === "confirmed").length,
    })),
    gradeList,
    lastImport: last,
  });
}

export default async function handler(req, res) {
  const session = await requireSession(req, res);
  if (!session) return undefined;

  if (req.method === "GET") {
    if (!enforceTenantRateLimit(session, res, "tcgplayer-upload-get", { max: 60 })) return undefined;
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    try {
      return await handleGet(req, res, session);
    } catch (error) {
      console.error("[tcgplayer/upload-file GET]", error.message);
      return bad(res, "The TCGplayer upload screen could not load right now.", 500);
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return bad(res, "Method not allowed", 405);
  }
  if (!enforceTenantRateLimit(session, res, "tcgplayer-upload-post", { max: 20 })) return undefined;
  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  const action = String((req.body && req.body.action) || "preview");
  try {
    if (action === "grade") return await handleGrade(req, res, session);
    if (action === "ungrade") return await handleUngrade(req, res, session);
    return await handlePreview(req, res, session);
  } catch (error) {
    if (error && error.status) return bad(res, error.message, error.status);
    console.error("[tcgplayer/upload-file POST]", error.message);
    return bad(res, "That could not be prepared right now.", 500);
  }
}
