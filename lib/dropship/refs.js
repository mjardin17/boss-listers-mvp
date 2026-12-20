// lib/dropship/refs.js
// Turns one pasted line into a supplier reference. A bare number is not
// guessed: the line has to be a URL or a prefixed id (ali:123, ebay:123).

const HOSTS = [
  { supplier: "AliExpress", test: (h) => h.endsWith("aliexpress.com") || h.endsWith("aliexpress.us") },
  { supplier: "Amazon", test: (h) => h === "amazon.com" || h.endsWith(".amazon.com") || h === "amzn.to" },
  { supplier: "Walmart", test: (h) => h.endsWith("walmart.com") },
  { supplier: "eBay", test: (h) => h.endsWith("ebay.com") || h.endsWith("ebay.co.uk") },
  { supplier: "TikTok Shop", test: (h) => h.endsWith("tiktok.com") || h === "shop.tiktok.com" },
];

const PREFIX = {
  ali: "AliExpress",
  aliexpress: "AliExpress",
  amazon: "Amazon",
  walmart: "Walmart",
  ebay: "eBay",
  tiktok: "TikTok Shop",
};

function hostOf(url) {
  return url.hostname.replace(/^www\./, "").toLowerCase();
}

function idFromPath(supplier, url) {
  const path = url.pathname;
  if (supplier === "AliExpress") {
    const m = path.match(/\/item\/(\d+)/) || path.match(/\/(\d{6,})\.html/);
    return m ? m[1] : null;
  }
  if (supplier === "Amazon") {
    const m = path.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/i);
    return m ? m[1].toUpperCase() : null;
  }
  if (supplier === "Walmart") {
    const m = path.match(/\/ip\/(?:[^/]+\/)?(\d{5,})/);
    return m ? m[1] : null;
  }
  if (supplier === "eBay") {
    const m = path.match(/\/itm\/(?:[^/]+\/)?(\d{6,})/);
    return m ? m[1] : null;
  }
  if (supplier === "TikTok Shop") {
    const q = url.searchParams.get("product_id") || url.searchParams.get("id");
    if (q && /^\d{6,}$/.test(q)) return q;
    const m = path.match(/\/product\/(\d{6,})/) || path.match(/\/(\d{10,})/);
    return m ? m[1] : null;
  }
  return null;
}

function parseSupplierRef(raw) {
  const text = String(raw || "").trim();
  if (!text) return { ok: false, error: "Empty line" };
  const prefixed = text.match(/^([a-z][a-z_-]*):\s*([A-Za-z0-9]+)\s*$/i);
  if (prefixed) {
    const supplier = PREFIX[prefixed[1].toLowerCase().replace(/_/g, "")];
    if (!supplier) return { ok: false, error: `Unknown supplier prefix "${prefixed[1]}"` };
    return { ok: true, supplier, id: prefixed[2], url: null, input: text };
  }
  if (/^\d+$/.test(text) || /^[A-Z0-9]{10}$/.test(text)) {
    return { ok: false, error: "Add the supplier in front of a bare id (ali:123, amazon:B0XXXXXXXX, walmart:123, ebay:123, tiktok:123)" };
  }
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, error: "That line is not a product URL or a prefixed id" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, error: "Only http(s) product URLs are accepted" };
  const host = hostOf(url);
  const match = HOSTS.find((row) => row.test(host));
  if (!match) return { ok: false, error: `${host} is not an AliExpress, Amazon, Walmart, eBay, or TikTok Shop link` };
  const httpsUrl = url.protocol === "http:" ? `https://${url.host}${url.pathname}${url.search}` : url.toString();
  return { ok: true, supplier: match.supplier, id: idFromPath(match.supplier, new URL(httpsUrl)), url: httpsUrl, input: text };
}

function parseSupplierLines(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.map(parseSupplierRef);
}

module.exports = { parseSupplierRef, parseSupplierLines };
