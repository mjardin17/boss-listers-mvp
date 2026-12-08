// lib/research/sas/api.js
// The request logic of /api/research/sas, kept apart from the Next route so it can be tested without a session.
// handleSas(body, deps) -> { status, json }. Auth is the route's job.
const { lookupProduct, lookupFromPhoto, recomputeAsync } = require("./lookup");

const MAX_IMAGE_BYTES = 9 * 1024 * 1024;
let running = false;

const numOrNull = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function cleanOverrides(o) {
  if (!o || typeof o !== "object") return {};
  const out = {};
  const d = o.dims;
  if (d && [d.lengthIn, d.widthIn, d.heightIn].every((x) => Number(x) > 0 && Number(x) < 200)) out.dims = { lengthIn: Number(d.lengthIn), widthIn: Number(d.widthIn), heightIn: Number(d.heightIn) };
  if (Number(o.weightOz) > 0 && Number(o.weightOz) < 5000) out.weightOz = Number(o.weightOz);
  if (Number(o.price) > 0 && Number(o.price) < 100000) out.price = Number(o.price);
  if (Number(o.rank) >= 1 && Number(o.rank) < 1e8) out.rank = Math.floor(Number(o.rank));
  if (typeof o.category === "string" && o.category.length < 80) out.category = o.category;
  return out;
}

function imageBuffer(image) {
  if (typeof image !== "string" || !image) return null;
  const m = /^data:([\w/+.-]+);base64,([\s\S]*)$/.exec(image);
  const buf = Buffer.from(m ? m[2] : image, "base64");
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
  return { buffer: buf, mimeType: m ? m[1] : "image/jpeg" };
}

async function handleSas(body, deps = {}) {
  const b = body && typeof body === "object" ? body : {};
  const mode = String(b.mode || "lookup");
  const eb = b.ebay && typeof b.ebay === "object" ? b.ebay : {};
  const ebayInput = {
    csv: typeof eb.csv === "string" ? eb.csv.slice(0, 2 * 1024 * 1024) : "",
    days: numOrNull(eb.days), match: typeof eb.match === "string" ? eb.match.slice(0, 120) : "",
    soldPrice: numOrNull(eb.soldPrice), monthlyUnits: numOrNull(eb.monthlyUnits),
  };
  const common = { ebayInput, cost: numOrNull(b.cost), settings: b.settings && typeof b.settings === "object" ? b.settings : {}, ebayMonthlyUnits: numOrNull(b.ebayMonthlyUnits), overrides: cleanOverrides(b.overrides), ...(deps.lookupOpts || {}) };

  if (mode === "recompute") return { status: 200, json: await recomputeAsync(b.snapshot, common) };
  if (running) return { status: 409, json: { ok: false, error: "A lookup is already running. Wait for it to finish (Amazon is read one page at a time)." } };
  running = true;
  try {
    if (mode === "lookup") {
      const query = String(b.query || "").slice(0, 600);
      if (!query.trim()) return { status: 400, json: { ok: false, error: "Type a product, paste an Amazon link, or enter an ASIN or barcode." } };
      const r = await lookupProduct(query, { ...common, pick: typeof b.pick === "string" ? b.pick : undefined });
      return { status: r.ok || r.blocked ? 200 : 422, json: r };
    }
    if (mode === "photo") {
      const img = imageBuffer(b.image);
      if (!img) return { status: 400, json: { ok: false, error: "Send one photo (JPEG or PNG, under 9 MB)." } };
      const r = await lookupFromPhoto(img.buffer, img.mimeType, common);
      return { status: r.ok || r.blocked ? 200 : 422, json: r };
    }
    if (mode === "page") {
      const html = typeof b.html === "string" ? b.html : "";
      if (html.length < 200 || html.length > 8 * 1024 * 1024) return { status: 400, json: { ok: false, error: "Load the saved Amazon page (the HTML file)." } };
      const r = await lookupProduct("saved page", { ...common, pageHtml: html, offersHtml: typeof b.offersHtml === "string" && b.offersHtml.length > 100 ? b.offersHtml : "" });
      return { status: r.ok ? 200 : 422, json: r };
    }
    return { status: 400, json: { ok: false, error: "Unknown mode" } };
  } finally { running = false; }
}

module.exports = { handleSas, cleanOverrides, imageBuffer, MAX_IMAGE_BYTES };
