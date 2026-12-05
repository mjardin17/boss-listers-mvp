// lib/research/sas/text.js
// Small HTML helpers for the Amazon page readers. No dependencies, no network.
const ENT = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&#x27;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " ", "&rlm;": "", "&lrm;": "" };

function decode(s) {
  return String(s == null ? "" : s)
    .replace(/&(amp|quot|lt|gt|nbsp|rlm|lrm);|&#39;|&#x27;/g, (m) => ENT[m] !== undefined ? ENT[m] : m)
    .replace(/&#(\d+);/g, (_, n) => { const c = Number(n); return c > 0 && c < 0x10ffff ? String.fromCodePoint(c) : ""; })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => { const c = parseInt(n, 16); return c > 0 && c < 0x10ffff ? String.fromCodePoint(c) : ""; });
}

// Strip tags (and script/style bodies), decode entities, collapse whitespace. The Unicode marks Amazon puts around labels are removed.
function textOf(html) {
  return decode(String(html == null ? "" : html)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/<[^>]*$/, " "))
    .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Inner HTML of the first element whose id is `id` (works for the nested div/span/table/ul blocks Amazon uses).
function sectionById(html, id, maxLen = 60000) {
  const s = String(html || "");
  const re = new RegExp(`<([a-z0-9]+)\\b[^>]*\\bid="${id.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}"[^>]*>`, "i");
  const m = re.exec(s);
  if (!m) return null;
  const tag = m[1].toLowerCase();
  const start = m.index + m[0].length;
  const open = new RegExp(`<${tag}\\b`, "gi");
  const close = new RegExp(`</${tag}>`, "gi");
  let depth = 1, pos = start;
  const end = Math.min(s.length, start + maxLen);
  while (depth > 0 && pos < end) {
    open.lastIndex = pos; close.lastIndex = pos;
    const o = open.exec(s); const c = close.exec(s);
    if (!c) break;
    if (o && o.index < c.index) { depth++; pos = o.index + 1 + tag.length; }
    else { depth--; pos = c.index + tag.length + 3; if (depth === 0) return s.slice(start, c.index); }
  }
  return s.slice(start, Math.min(end, s.length));
}

const num = (v) => { const n = Number(String(v == null ? "" : v).replace(/[$,\s]/g, "")); return Number.isFinite(n) ? n : null; };
const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

module.exports = { decode, textOf, sectionById, num, money };
