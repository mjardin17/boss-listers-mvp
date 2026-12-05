// lib/research/sas/input.js
// What did the user give us? Product name, Amazon link, ASIN, or a barcode (UPC / EAN). A photo is handled in photo.js and ends
// up here as one of those. Pure, offline.
const ASIN_RE = /^B[0-9A-Z]{9}$/;          // every normal Amazon item
const ISBN10_RE = /^\d{9}[\dX]$/;          // books use the ISBN-10 as their ASIN

// GTIN check digit (UPC-A 12, EAN-13 13, EAN-8 8, GTIN-14 14): digits weighted 3,1,3,1 from the right of the body.
function gtinValid(digits) {
  const d = String(digits || "");
  if (!/^\d+$/.test(d) || ![8, 12, 13, 14].includes(d.length)) return false;
  const body = d.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(d[d.length - 1]);
}

function asinFromUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (!/(^|\.)amazon\.com$/.test(host)) return { error: /(^|\.)(amzn\.to|a\.co|amzn\.com)$/.test(host) ? "short" : "domain" };
  const m = u.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|product|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?:[/?]|$)/i);
  const asin = m ? m[1].toUpperCase() : (u.searchParams.get("asin") || "").toUpperCase();
  if (ASIN_RE.test(asin) || ISBN10_RE.test(asin)) return { asin };
  return { error: "noasin" };
}

function parseInput(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!text) return { kind: "empty", ok: false, error: "Type a product name, paste an Amazon link, an ASIN or a barcode, or add a photo." };
  if (/^https?:\/\//i.test(text) || /^(www\.)?amazon\.com\//i.test(text)) {
    const r = asinFromUrl(/^https?:\/\//i.test(text) ? text : "https://" + text);
    if (r && r.asin) return { kind: "asin", ok: true, asin: r.asin, from: "link" };
    if (r && r.error === "short") return { kind: "url", ok: false, error: "That is a short link (amzn.to). Open it, then paste the full amazon.com address or just the ASIN (the 10 characters after /dp/)." };
    if (r && r.error === "domain") return { kind: "url", ok: false, error: "Only amazon.com (US) links are supported right now. Paste the ASIN or a product name instead." };
    return { kind: "url", ok: false, error: "No ASIN found in that link. Open the product page and paste the address with /dp/ in it." };
  }
  const compact = text.replace(/[\s-]/g, "");
  const upper = compact.toUpperCase();
  if (ASIN_RE.test(upper) && /[A-Z]/.test(upper.slice(1))) return { kind: "asin", ok: true, asin: upper, from: "asin" };
  if (/^\d+$/.test(compact) && [8, 12, 13, 14].includes(compact.length)) {
    if (!gtinValid(compact)) return { kind: "upc", ok: false, error: `${compact} does not pass the barcode check digit test. Check the digits (or use the photo option).`, code: compact };
    return { kind: "upc", ok: true, code: compact, from: "barcode" };
  }
  if (ISBN10_RE.test(upper)) return { kind: "asin", ok: true, asin: upper, from: "isbn" };
  return { kind: "keyword", ok: true, keyword: text.replace(/\s+/g, " ").slice(0, 200) };
}

module.exports = { parseInput, gtinValid, ASIN_RE };
