// Live CPSC recall lookup. Public API, no key. A blocked or failed call is reported, never faked.
// Docs: https://www.cpsc.gov/Recalls/CPSC-Recalls-Application-Program-Interface-API-Information
// Endpoint: https://www.saferproducts.gov/RestWebServices/Recall?format=json&ProductName=...
const { norm } = require("./match");

const ENDPOINT = "https://www.saferproducts.gov/RestWebServices/Recall";
const DOCS = "https://www.cpsc.gov/Recalls/CPSC-Recalls-Application-Program-Interface-API-Information";
const TIMEOUT_MS = 15000;
const STOP = new Set(["the", "a", "an", "and", "or", "for", "with", "of", "in", "on", "to", "by", "from", "set", "pack", "pcs", "new", "official", "kids", "kid", "children", "child", "adults", "adult", "teens", "teen", "boys", "girls", "men", "women", "gift", "gifts", "plus", "pro", "size", "oz", "lb", "count", "ct", "pack", "bundle"]);

const tokens = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter((w) => w && w.length > 2 && !STOP.has(w));

const COMPANYISH = new Set(["trading", "store", "official", "group", "hobby", "company", "international", "industries", "products", "product"]);

function queryTerms({ title, brand }) {
  const brandTok = tokens(brand);
  const titleTok = tokens(title);
  const q = [];
  if (brandTok.length) q.push(brandTok.slice(0, 3).join(" "));
  let product = titleTok.filter((w) => !brandTok.includes(w));
  // A leading company name (for example "ABC Trading ...") should not be the only ProductName query.
  if (product.length >= 4 && COMPANYISH.has(product[1])) {
    q.push(product.slice(0, 2).join(" "));
    product = product.slice(2);
  }
  if (product.length) q.push(product.slice(0, 3).join(" "));
  // A second query drops a leading one-word brand so "Taba Squishy Making Kit" also searches "squishy making kit".
  if (product.length >= 3 && product[0].length >= 3) q.push(product.slice(1, 4).join(" "));
  else if (!product.length && titleTok.length) q.push(titleTok.slice(0, 3).join(" "));
  return [...new Set(q.filter((s) => s && s.length >= 3))].slice(0, 3);
}

function scoreRecall(rec, { title, brand }) {
  const hay = [rec.Title, rec.Description, ...(rec.Products || []).map((p) => `${p.Name || ""} ${p.Model || ""} ${p.Description || ""}`), ...(rec.Manufacturers || []).map((m) => m.Name || m.name || "")].join(" ");
  const hayTok = new Set(tokens(hay));
  const titleTok = tokens(title);
  const brandTok = tokens(brand);
  const titleHits = titleTok.filter((w) => hayTok.has(w));
  const brandHit = brandTok.length > 0 && brandTok.every((w) => hayTok.has(w));
  const share = titleTok.length ? titleHits.length / titleTok.length : 0;
  // Strong: brand (or 3+ distinctive title words) plus a specific product overlap. Weak: only a generic category word such as "squishy" or "toy".
  let strength = "none";
  if (brandHit && titleHits.length >= 2) strength = "strong";
  else if (titleHits.length >= 3 && share >= 0.4) strength = "strong";
  else if (titleHits.length >= 2) strength = "possible";
  else if (titleHits.length === 1 && titleHits[0].length >= 6) strength = "possible";
  return { strength, titleHits, brandHit };
}

function summarize(rec, score) {
  const product = rec.Products && rec.Products[0];
  const hazard = rec.Hazards && rec.Hazards[0];
  return {
    recallNumber: rec.RecallNumber || null,
    date: rec.RecallDate ? String(rec.RecallDate).slice(0, 10) : null,
    title: rec.Title || null,
    url: rec.URL || null,
    product: product ? product.Name : null,
    hazard: hazard ? (hazard.Name || hazard.name || null) : null,
    strength: score.strength,
    matchedWords: score.titleHits,
  };
}

async function searchRecalls(term, { fetchImpl = fetch } = {}) {
  const url = `${ENDPOINT}?format=json&ProductName=${encodeURIComponent(term)}`;
  let res;
  try {
    res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    return { ok: false, reason: err && err.name === "TimeoutError" ? "timed out" : (err && err.message) || "request failed", url };
  }
  if (!res.ok) return { ok: false, reason: `HTTP ${res.status}`, url };
  let data;
  try { data = await res.json(); } catch { return { ok: false, reason: "response could not be read", url }; }
  const list = Array.isArray(data) ? data : [];
  return { ok: true, items: list, url };
}

async function checkRecalls({ title, brand, fetchImpl } = {}) {
  const terms = queryTerms({ title, brand });
  if (!terms.length) return { ok: true, skipped: true, matches: [], note: "Not enough of a product name to search recalls." };
  const seen = new Set();
  const matches = [];
  const notes = [];
  let ok = false;
  for (const term of terms) {
    const r = await searchRecalls(term, { fetchImpl });
    if (!r.ok) { notes.push(`CPSC lookup for "${term}" failed: ${r.reason}`); continue; }
    ok = true;
    for (const rec of r.items) {
      const id = rec.RecallNumber || rec.RecallID || rec.URL;
      if (seen.has(id)) continue;
      seen.add(id);
      const sc = scoreRecall(rec, { title, brand });
      if (sc.strength === "none") continue;
      matches.push(summarize(rec, sc));
    }
  }
  matches.sort((a, b) => (a.strength === b.strength ? 0 : a.strength === "strong" ? -1 : 1));
  if (!ok) return { ok: false, matches: [], reason: notes.join("; ") || "CPSC recall API did not answer", docs: DOCS };
  return { ok: true, matches, terms, docs: DOCS, endpoint: ENDPOINT };
}

module.exports = { checkRecalls, searchRecalls, scoreRecall, queryTerms, tokens, ENDPOINT, DOCS };
