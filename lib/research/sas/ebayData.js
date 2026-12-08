// lib/research/sas/ebayData.js
// Real eBay numbers for the eBay channel, in place of the "90% of the Amazon price" and "5% of Amazon's units" assumptions.
//   1. A CSV (or a table copied from the page) from eBay Seller Hub > Research > Product research (formerly Terapeak),
//      or from Josh's own Seller Hub Orders report. Sold price and sold units are REAL sold data.
//   2. Typed numbers (average sold price, units sold in a month).
//   3. The eBay Browse API (EBAY_APP_TOKEN in the environment): ASKING prices of active listings, NOT sold prices.
// Every result says which of these it is, so the page can show clearly what is real and what is assumed.
// The token is only ever read from the environment, sent to eBay, and never returned, logged or stored.
const { fetchPage } = require("../http");

const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const toNum = (v) => {
  if (v == null) return null;
  const s = String(v).replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (s === "" || s === "--" || /^n\/?a$/i.test(s)) return null;
  const n = Number(s.replace(/%$/, ""));
  return Number.isFinite(n) ? n : null;
};

// Splits CSV or tab-separated text into rows of cells (quotes, doubled quotes, embedded commas and new lines are handled).
function splitRows(text) {
  const t = String(text || "").replace(/^\uFEFF/, "");
  const firstLine = t.split(/\r?\n/).find((l) => l.trim()) || "";
  const delim = (firstLine.match(/\t/g) || []).length >= Math.max(1, (firstLine.match(/,/g) || []).length) ? "\t" : (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows = []; let row = []; let cell = ""; let q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && t[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some((c) => c.trim() !== "")) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

const norm = (h) => String(h || "").toLowerCase().replace(/[^a-z0-9% ]+/g, " ").replace(/\s+/g, " ").trim();
// Column finders, most specific first. Seller Hub and Terapeak wording has changed over the years, so several names are accepted.
const COLS = {
  title: [/^listing$/, /^item title$/, /^title$/, /^listing title$/, /^item name$/, /title/, /^item$/],
  units: [/^total sold$/, /^sold quantity$/, /^quantity sold$/, /^items sold$/, /^total sold items$/, /^units sold$/, /^quantity$/, /^qty$/],
  price: [/^avg sold price$/, /^average sold price$/, /^avg price$/, /^sold price$/, /^sold for$/, /^sale price$/, /^item price$/, /^price$/, /sold.*price/, /price/],
  shipping: [/^avg shipping$/, /^average shipping$/, /^shipping and handling$/, /^shipping$/, /shipping/],
  date: [/^date last sold$/, /^sale date$/, /^sold date$/, /^date sold$/, /^order date$/, /^transaction date$/, /date/],
  sales: [/^item sales$/, /^total sales$/, /^revenue$/],
};
function findCol(headers, key) {
  for (const re of COLS[key]) { const i = headers.findIndex((h) => re.test(h)); if (i >= 0) return i; }
  return -1;
}
function toDate(v) {
  const s = String(v || "").trim(); if (!s) return null;
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d : null;
}

// text -> { ok, avgSoldPrice, avgShipping, monthlyUnits, ... } or { ok:false, error }
function parseSoldTable(text, { days = null, match = "" } = {}) {
  const rows = splitRows(text);
  if (rows.length < 2) return { ok: false, error: "That does not look like a table. Use the CSV from Seller Hub (Research > Product research), or copy the sold results table from the page including its heading row." };
  // The heading row is the first row that names a price column and a sold/title column (exports can have a few lines of preamble).
  let hi = rows.findIndex((r) => { const h = r.map(norm); return findCol(h, "price") >= 0 && (findCol(h, "units") >= 0 || findCol(h, "title") >= 0); });
  if (hi < 0) return { ok: false, error: "No price column found. The table needs a heading like \"Avg sold price\" (Product research) or \"Sold for\" / \"Item price\" (Orders report)." };
  const headers = rows[hi].map(norm);
  const c = Object.fromEntries(Object.keys(COLS).map((k) => [k, findCol(headers, k)]));
  let body = rows.slice(hi + 1).filter((r) => r.some((x) => x.trim() !== ""));
  // Drop summary / total rows.
  body = body.filter((r) => !/^(total|totals|grand total|summary|average)\b/i.test(String(r[c.title >= 0 ? c.title : 0] || "").trim()));
  const notes = [];
  const words = norm(match).split(" ").filter((w) => w.length > 2);
  if (words.length && c.title >= 0) {
    const before = body.length;
    body = body.filter((r) => { const t = norm(r[c.title]); return words.every((w) => t.includes(w)); });
    notes.push(`Kept ${body.length} of ${before} rows whose title has: ${words.join(", ")}.`);
  }
  if (!body.length) return { ok: false, error: words.length ? `No rows match "${match}". Clear the match box to use every row.` : "The table has a heading but no rows." };

  let units = 0, revenue = 0, shipUnits = 0, shipSum = 0, priced = 0, free = 0, shipRows = 0;
  const dates = [];
  const aggregated = c.units >= 0; // "Total sold" per row (Product research) vs one row per sale (Orders report)
  for (const r of body) {
    const price = toNum(r[c.price]);
    if (price == null || price <= 0) continue;
    const u = aggregated ? toNum(r[c.units]) : 1;
    if (u == null || u <= 0) continue;
    units += u; revenue += price * u; priced++;
    if (c.shipping >= 0) { const s = toNum(r[c.shipping]); if (s != null) { shipRows++; shipUnits += u; shipSum += s * u; if (s === 0) free += u; } }
    if (c.date >= 0) { const d = toDate(r[c.date]); if (d) dates.push(d); }
  }
  if (!priced) return { ok: false, error: "No usable price numbers in the table." };
  let period = days != null && Number(days) > 0 ? Number(days) : null;
  let periodBasis = period ? "the days you entered" : null;
  if (!period && dates.length >= 2 && !/last sold/.test(rows[hi][c.date] ? norm(rows[hi][c.date]) : "")) {
    const span = Math.ceil((Math.max(...dates) - Math.min(...dates)) / 86400000) + 1;
    if (span >= 7) { period = span; periodBasis = "the first to last sale date in the file"; }
  }
  if (!period) { period = 30; periodBasis = "30 days (assumed: enter the days your search covered)"; notes.push("The period was not given, so 30 days is assumed. Enter the days the search covered for a correct monthly figure."); }
  const out = {
    ok: true, rows: body.length, rowsPriced: priced, units: Math.round(units),
    avgSoldPrice: money(revenue / units),
    avgShipping: shipUnits ? money(shipSum / shipUnits) : null,
    freeShippingShare: shipUnits ? Math.round((free / shipUnits) * 100) : null,
    days: period, periodBasis,
    monthlyUnits: Math.round((units / period) * 30 * 10) / 10,
    unitsKind: aggregated ? "total-sold column" : "one row per sale",
    columns: Object.fromEntries(Object.entries(c).filter(([, v]) => v >= 0).map(([k, v]) => [k, rows[hi][v]])),
    notes,
  };
  if (units < 5) out.notes.push(`Only ${Math.round(units)} sale(s) in the data: the average price and the monthly figure are thin.`);
  return out;
}

// Browse API (asking prices of ACTIVE listings). token comes from the caller (the environment); it is never returned.
async function searchBrowse({ query, gtin, token, fetchImpl, base = "https://api.ebay.com", limit = 50 } = {}) {
  if (!token) return { ok: false, skipped: true, reason: "no EBAY_APP_TOKEN set" };
  const q = String(query || "").trim();
  if (!gtin && !q) return { ok: false, reason: "nothing to search for" };
  const params = new URLSearchParams();
  if (gtin) params.set("gtin", String(gtin)); else params.set("q", q.slice(0, 100));
  params.set("limit", String(Math.max(5, Math.min(100, limit))));
  params.set("filter", "buyingOptions:{FIXED_PRICE},priceCurrency:USD,conditions:{NEW}");
  const url = `${base}/buy/browse/v1/item_summary/search?${params.toString()}`;
  const r = await fetchPage(url, { fetchImpl, headers: { Authorization: `Bearer ${token}`, "X-EBAY-C-MARKETPLACE-ID": "EBAY_US", Accept: "application/json" } });
  if (!r.ok) {
    const why = r.status === 401 ? "eBay refused the token (application tokens last about 2 hours: make a new one)" : r.status === 403 ? "eBay says this token is not allowed to use the Browse API" : r.status === 429 ? "eBay rate limit reached: try again later" : r.reason;
    return { ok: false, reason: why, status: r.status };
  }
  let j; try { j = JSON.parse(r.text); } catch { return { ok: false, reason: "eBay answered with something that is not JSON" }; }
  const items = Array.isArray(j.itemSummaries) ? j.itemSummaries : [];
  const prices = items.map((i) => toNum(i && i.price && i.price.value)).filter((x) => x != null && x > 0);
  if (!prices.length) return { ok: true, count: Number(j.total) || 0, sampleSize: 0, reason: "eBay returned no priced active listings for this search", askMedian: null };
  const sorted = [...prices].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const ships = items.map((i) => i && i.shippingOptions && i.shippingOptions[0] && i.shippingOptions[0].shippingCost ? toNum(i.shippingOptions[0].shippingCost.value) : null).filter((x) => x != null);
  return {
    ok: true, count: Number(j.total) || items.length, sampleSize: prices.length,
    askMedian: money(median), askLow: money(sorted[0]), askHigh: money(sorted[sorted.length - 1]),
    avgShipping: ships.length ? money(ships.reduce((a, b) => a + b, 0) / ships.length) : null,
    searchedBy: gtin ? `barcode ${gtin}` : `"${q.slice(0, 100)}"`, fetchedAt: new Date().toISOString(),
  };
}

// Puts the sources together into one object the profit maths reads, and says what is real.
//   manual: { soldPrice, monthlyUnits }   csv: parseSoldTable() result   browse: searchBrowse() result
function resolveEbay({ manual = {}, csv = null, browse = null } = {}) {
  const n = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));
  const out = { price: null, priceKind: "assumed", priceBasis: null, shippingCharged: null, monthlyUnits: null, unitsKind: "assumed", unitsBasis: null, activeListings: null, askMedian: null, sources: [], notes: [] };
  if (csv && !csv.ok) { out.csvError = csv.error; out.notes.push(`Your eBay data was not used: ${csv.error}`); }
  const typedPrice = n(manual.soldPrice) > 0 ? n(manual.soldPrice) : null;
  const typedUnits = n(manual.monthlyUnits);
  if (csv && csv.ok) {
    out.sources.push("csv");
    out.price = csv.avgSoldPrice; out.priceKind = "sold"; out.priceBasis = `REAL: average sold price ${csv.avgSoldPrice.toFixed(2)} dollars over ${csv.units} sold item(s) in your eBay data`;
    out.shippingCharged = csv.avgShipping;
    out.monthlyUnits = csv.monthlyUnits; out.unitsKind = "sold"; out.unitsBasis = `REAL: ${csv.units} sold in ${csv.days} days (${csv.periodBasis}), scaled to 30 days`;
    out.notes.push(...(csv.notes || []));
  }
  if (typedPrice != null) { out.price = typedPrice; out.priceKind = "typed"; out.priceBasis = "typed by you (your own sold price)"; out.sources.push("typed price"); }
  if (typedUnits != null) { out.monthlyUnits = typedUnits; out.unitsKind = "typed"; out.unitsBasis = "typed by you (your own eBay sales a month)"; out.sources.push("typed units"); }
  if (browse && browse.ok) {
    out.sources.push("eBay Browse API");
    out.activeListings = browse.count; out.askMedian = browse.askMedian || null;
    if (out.price == null && browse.askMedian) {
      out.price = browse.askMedian; out.priceKind = "asking"; out.priceBasis = `eBay ASKING prices (median of ${browse.sampleSize} active new listings, ${browse.count} active in all): what sellers want, NOT what buyers paid`;
      if (browse.avgShipping != null) out.shippingCharged = browse.avgShipping;
    }
  } else if (browse && !browse.ok && !browse.skipped) out.notes.push(`eBay Browse API not used: ${browse.reason}.`);
  out.real = { price: out.priceKind, units: out.unitsKind };
  out.allReal = (out.priceKind === "sold" || out.priceKind === "typed") && (out.unitsKind === "sold" || out.unitsKind === "typed");
  out.anyReal = out.priceKind !== "assumed" || out.unitsKind !== "assumed";
  out.summary = out.allReal ? "eBay numbers are REAL (sold prices and sold units you supplied)."
    : out.anyReal ? `eBay numbers are PART REAL: price is ${out.priceKind === "assumed" ? "assumed" : out.priceKind}, monthly sales are ${out.unitsKind === "assumed" ? "assumed" : out.unitsKind}.`
    : "eBay numbers are ASSUMED (90% of the Amazon price, 5% of Amazon's units). Load your Seller Hub / Terapeak data to make them real.";
  return out;
}

// Gathers everything eBay-related for one lookup. input: { csv (text), days, match, soldPrice, monthlyUnits }.
// Returns the raw pieces (kept in the snapshot) so numbers can be re-resolved later without asking eBay again.
async function gatherEbay(input = {}, listing = {}, { token, fetchImpl, base, useBrowse = true } = {}) {
  const inp = input && typeof input === "object" ? input : {};
  const manual = { soldPrice: inp.soldPrice, monthlyUnits: inp.monthlyUnits };
  const csv = inp.csv && String(inp.csv).trim() ? parseSoldTable(String(inp.csv).slice(0, 2 * 1024 * 1024), { days: inp.days, match: inp.match }) : null;
  let browse = null;
  const tok = token === undefined ? process.env.EBAY_APP_TOKEN : token;
  if (useBrowse && tok && listing && listing.title) {
    const d = (listing.details && (listing.details["upc"] || listing.details["global trade identification number"])) || "";
    const gtin = (/\b(\d{12,14})\b/.exec(String(d)) || [])[1];
    const words = String(listing.title).replace(/[^A-Za-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).slice(0, 8).join(" ");
    browse = await searchBrowse({ query: words, gtin, token: tok, fetchImpl, base });
    if (!browse.ok && gtin && !browse.status) browse = await searchBrowse({ query: words, token: tok, fetchImpl, base });
  }
  return { manual, csv, browse };
}

module.exports = { parseSoldTable, searchBrowse, resolveEbay, gatherEbay, splitRows, toNum };
