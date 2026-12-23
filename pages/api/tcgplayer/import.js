// pages/api/tcgplayer/import.js — "Import TCGplayer export"
//
// POST { csv, fileName } — read the CSV Joshua downloads from the Seller
// Portal (Export From Live / Export Filtered CSV), record it, learn the real
// TCGplayer IDs (SKUs) and quantities from it, and explain any difference from
// BossListers stock in plain words. GET returns the last recording.
//
// This only reads a file Joshua picked and stores his own data locally. It
// never uploads anything, never changes his stock counts on any site, and
// never posts anywhere.

"use strict";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { listStock } = require("../../../lib/supabaseInventory");
const { stockStage } = require("../../../lib/stockList");
const {
  readTcgExport, compareStock, buildImportMessages, makeCacheKey, baseCondition,
} = require("../../../lib/tcgplayer/format");
const { readJson, updateJson } = require("../../../lib/tcgplayer/store");

export const config = { api: { bodyParser: { sizeLimit: "4mb" } }, maxDuration: 30 };

const IMPORTS = "imports.json";
const SKU_CACHE = "sku-cache.json";
const MAX_HISTORY = 10;
const MAX_CACHE_ENTRIES = 2000;

function bad(res, error, status = 400) {
  return res.status(status).json({ ok: false, error });
}

async function stockRows(tenantId) {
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

async function handlePost(req, res, session) {
  const tenantId = session.tenantId || session.userId;
  const csv = req.body && typeof req.body.csv === "string" ? req.body.csv : "";
  if (!csv.trim()) return bad(res, "Choose a CSV file first.");

  const parsed = readTcgExport(csv);
  if (parsed.error) return bad(res, parsed.error);

  const fileName = String((req.body && req.body.fileName) || "tcgplayer-export.csv").slice(0, 120);
  const date = new Date().toISOString();
  const stock = await stockRows(tenantId);
  const comparison = stock.items.length ? compareStock(parsed.rows, stock.items) : null;
  const { messages, clean, differences } = buildImportMessages(comparison, stock.unavailable);

  // Learn the real TCGplayer IDs and quantities so future upload rows carry
  // his SKU and the right Add to Quantity difference.
  const skuUpdate = await updateJson(SKU_CACHE, { entries: {} }, (cache) => {
    const entries = (cache && cache.entries) || {};
    for (const row of parsed.rows) {
      const condition = baseCondition(row.condition);
      if (!row.tcgId || !row.name || !condition) continue;
      entries[makeCacheKey(row.name, row.number, condition)] = {
        sku: row.tcgId,
        totalQuantity: row.totalQuantity,
        price: row.price || null,
        at: date,
      };
    }
    const keys = Object.keys(entries);
    if (keys.length > MAX_CACHE_ENTRIES) {
      keys
        .sort((a, b) => (entries[b].at || "").localeCompare(entries[a].at || ""))
        .slice(MAX_CACHE_ENTRIES)
        .forEach((key) => { delete entries[key]; });
    }
    return { entries };
  });

  const last = {
    date,
    fileName,
    rowCount: parsed.rows.length,
    messages,
    clean,
    differences,
    stockUnavailable: stock.unavailable,
    skuEntries: Object.keys((skuUpdate && skuUpdate.entries) || {}).length,
  };
  await updateJson(IMPORTS, {}, (all) => {
    const forTenant = all[tenantId] && Array.isArray(all[tenantId].history) ? all[tenantId] : { history: [] };
    forTenant.last = last;
    forTenant.history = [{ date, fileName, rowCount: last.rowCount }, ...forTenant.history].slice(0, MAX_HISTORY);
    all[tenantId] = forTenant;
    return all;
  });

  return res.status(200).json({
    ok: true,
    rowCount: last.rowCount,
    fileName,
    date,
    messages,
    clean,
    differences,
    stockUnavailable: stock.unavailable,
    last,
  });
}

export default async function handler(req, res) {
  const session = await requireSession(req, res);
  if (!session) return undefined;

  if (req.method === "GET") {
    if (!enforceTenantRateLimit(session, res, "tcgplayer-import-get", { max: 30 })) return undefined;
    const all = await readJson(IMPORTS, {});
    const last = all && all[session.tenantId || session.userId] && all[session.tenantId || session.userId].last;
    return res.status(200).json({ ok: true, last: last || null });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return bad(res, "Method not allowed", 405);
  }
  if (!enforceTenantRateLimit(session, res, "tcgplayer-import-post", { max: 10 })) return undefined;

  try {
    return await handlePost(req, res, session);
  } catch (error) {
    console.error("[tcgplayer/import]", error.message);
    return bad(res, "That export could not be read right now.", 500);
  }
}
