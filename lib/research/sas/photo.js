// lib/research/sas/photo.js
// Photo -> product. Two free-first steps, in this order:
//  1. Read a barcode straight from the photo (ZXing, runs locally, no key, no network). Exact: a UPC / EAN names one product.
//  2. If there is no readable barcode, ask the vision model the app already has (OpenAI or Claude key on the server, else a local
//     Ollama vision model) to name the product from the packaging: brand, product name, a search phrase, and any UPC it can read.
// If neither works the answer says exactly what is missing. No new keys are needed and none are read here.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { gtinValid } = require("./input");

const EXT = { "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" };

async function decodeBarcode(buffer, { sharpImpl, zxingImpl } = {}) {
  const sharp = sharpImpl || require("sharp");
  const zx = zxingImpl || require("@zxing/library");
  const hints = new Map();
  hints.set(zx.DecodeHintType.POSSIBLE_FORMATS, [zx.BarcodeFormat.EAN_13, zx.BarcodeFormat.EAN_8, zx.BarcodeFormat.UPC_A, zx.BarcodeFormat.UPC_E, zx.BarcodeFormat.CODE_128, zx.BarcodeFormat.ITF]);
  hints.set(zx.DecodeHintType.TRY_HARDER, true);
  const reader = new zx.MultiFormatReader();
  reader.setHints(hints);
  let oriented;
  try { oriented = await sharp(buffer, { failOn: "none" }).rotate().toBuffer(); } catch { return { found: false, reason: "not a readable image" }; }
  // Several sizes and the four right angles: a phone photo of a barcode can be small, large or sideways.
  for (const width of [1400, 2200, 900]) {
    for (const angle of [0, 90, 270, 180]) {
      let raw;
      try {
        raw = await sharp(oriented).rotate(angle).resize({ width, height: width, fit: "inside" }).greyscale().normalize().raw().toBuffer({ resolveWithObject: true });
      } catch { continue; }
      const { data, info } = raw;
      const lum = new Uint8ClampedArray(data.buffer, data.byteOffset, info.width * info.height);
      for (const Binarizer of [zx.HybridBinarizer, zx.GlobalHistogramBinarizer]) {
        try {
          const src = new zx.RGBLuminanceSource(lum, info.width, info.height);
          const bitmap = new zx.BinaryBitmap(new Binarizer(src));
          const res = reader.decode(bitmap);
          let text = String(res.getText() || "").replace(/\D/g, "");
          if (text.length === 13 && text.startsWith("0") && gtinValid(text.slice(1))) text = text.slice(1); // EAN-13 with a leading 0 is a UPC-A
          if (gtinValid(text)) return { found: true, code: text, format: String(res.getBarcodeFormat()), tried: `${width}px, ${angle} degrees` };
        } catch { /* not found at this size and angle: try the next */ }
      }
    }
  }
  return { found: false, reason: "no readable barcode in the photo" };
}

async function visionIdentify(buffer, mimeType, { analyze } = {}) {
  const analyzeFn = analyze || require("../../openaiVision").analyzeProductImages;
  const tmp = path.join(os.tmpdir(), `sas-photo-${process.pid}-${Date.now()}${EXT[mimeType] || ".jpg"}`);
  fs.writeFileSync(tmp, buffer);
  try {
    const r = await analyzeFn({ images: [{ fullpath: tmp, mimetype: mimeType || "image/jpeg" }] });
    if (!r) return { ok: false, reason: "No vision model is available on this server (no OpenAI or Anthropic key, and no local Ollama vision model)." };
    const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const name = clean(r.productName || r.itemTitle);
    const brand = clean(r.brand);
    const upcRaw = clean(r.upc).replace(/\D/g, "");
    const query = clean(r.searchQuery) || clean([brand, name].filter(Boolean).join(" "));
    if (!name && !query && !upcRaw) return { ok: false, reason: "The vision model could not tell what the product is from this photo." };
    return { ok: true, productName: name, brand, query: query.slice(0, 150), upc: gtinValid(upcRaw) ? upcRaw : null, confidence: Number(r.confidence) || null, visibleText: clean(r.visibleText).slice(0, 300) };
  } catch (err) {
    return { ok: false, reason: `Vision lookup failed: ${(err && err.message) || "error"}` };
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* temp file already gone */ }
  }
}

// -> { ok, upc?, query?, brand?, productName?, methods[], notes[] }
async function identifyPhoto(buffer, mimeType, deps = {}) {
  if (!buffer || !buffer.length) return { ok: false, error: "No photo received." };
  if (buffer.length > 12 * 1024 * 1024) return { ok: false, error: "That photo is over 12 MB. Use a smaller one." };
  const methods = [], notes = [];
  const out = { ok: false, methods, notes };
  const bc = await (deps.decodeBarcode || decodeBarcode)(buffer, deps);
  if (bc.found) { out.upc = bc.code; methods.push("barcode in photo"); notes.push(`Read barcode ${bc.code} from the photo.`); }
  else notes.push(`Barcode: ${bc.reason}.`);
  const v = await (deps.visionIdentify || visionIdentify)(buffer, mimeType, deps);
  if (v.ok) {
    methods.push("vision model");
    out.query = v.query; out.brand = v.brand; out.productName = v.productName; out.confidence = v.confidence;
    if (!out.upc && v.upc) { out.upc = v.upc; notes.push(`The vision model read barcode ${v.upc}.`); }
    notes.push(`Vision model says: ${[v.brand, v.productName].filter(Boolean).join(" ") || v.query}.`);
  } else notes.push(`Vision: ${v.reason}`);
  out.ok = Boolean(out.upc || out.query);
  if (!out.ok) {
    out.error = "I could not identify the product from this photo. " + notes.join(" ") + " Try a close, sharp photo of the barcode, or type the product name.";
    out.limit = "Photo lookup reads barcodes locally. Naming a product from packaging needs the app's vision model (an OpenAI or Anthropic key on the server, or a local Ollama vision model).";
  }
  return out;
}

module.exports = { identifyPhoto, decodeBarcode, visionIdentify };
