"use strict";

// Sealed product photo reader using the existing free-only vision pipeline (lib/cardBatch/reader.js).
// Specifically handles real-world phone photos of a store web page on a computer screen
// (at an angle, with glare, dust, cut-off page) and deduplicates multiple thumbnails of the
// same product on a page into ONE product instead of five.

const { freeOptions } = require("../cardBatch/reader");

const SEALED_SYSTEM = "You read sealed Pokemon TCG product boxes, blister packs, and phone photos of store web pages showing a sealed Pokemon product. Report ONLY what is clearly readable from the box art, page heading, and printed text. Never guess or fill in from memory. Return strict JSON.";

const SEALED_PROMPT = `Examine this photo of a sealed Pokémon TCG product (it may be a physical box/blister in a store OR a phone photo of a store webpage on a computer screen at an angle with glare, dust, or parts cut off).

IMPORTANT RULES:
- If the photo shows a store webpage with several small thumbnail images of the SAME product (for example, 1 big photo + 4 small gallery thumbnails), they are ALL ONE product — set "duplicateThumbnailsCollapsed": true and return ONE product, not five.
- Read any barcode/UPC digits ONLY if every single digit is clearly readable; otherwise null.
- Read the set name, product type (e.g. "3-Pack Blister", "Booster Bundle", "Booster Box", "Elite Trainer Box", "Sleeved Booster Pack", "Collection Box", "Tin"), pack count if printed on the box/page, and any visible promo card name (e.g. "Chikorita").
- Read any store shelf/page price if visible, as a number or null.

Return strict JSON:
{
  "isPokemonSealed": true|false|null,
  "isPhotoOfScreen": true|false,
  "duplicateThumbnailsCollapsed": true|false,
  "thumbnailCountSeen": number|null,
  "productName": string|null,
  "setName": string|null,
  "productType": string|null,
  "packCount": number|null,
  "promoCards": string[],
  "upc": string|null,
  "visiblePrice": number|null,
  "glareOrCutoffNotes": string|null
}`;

function parseJson(text) {
  const raw = String(text || "").replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The photo reader did not return JSON for the sealed product.");
  return JSON.parse(raw.slice(start, end + 1));
}

function cleanUpc(value) {
  if (!value) return null;
  const digits = String(value).replace(/\D+/g, "");
  return digits.length >= 8 && digits.length <= 14 ? digits : null;
}

function normalizeSealedRead(parsed = {}) {
  const promos = Array.isArray(parsed.promoCards)
    ? [...new Set(parsed.promoCards.map((p) => String(p || "").trim()).filter(Boolean))]
    : [];
  const packCount = Number.isInteger(Number(parsed.packCount)) && Number(parsed.packCount) > 0 && Number(parsed.packCount) <= 216
    ? Number(parsed.packCount)
    : null;
  const visiblePrice = parsed.visiblePrice != null && Number.isFinite(Number(parsed.visiblePrice)) && Number(parsed.visiblePrice) > 0
    ? Math.round(Number(parsed.visiblePrice) * 100) / 100
    : null;

  return {
    isPokemonSealed: typeof parsed.isPokemonSealed === "boolean" ? parsed.isPokemonSealed : null,
    isPhotoOfScreen: Boolean(parsed.isPhotoOfScreen),
    duplicateThumbnailsCollapsed: Boolean(parsed.duplicateThumbnailsCollapsed),
    thumbnailCountSeen: Number.isInteger(Number(parsed.thumbnailCountSeen)) ? Number(parsed.thumbnailCountSeen) : null,
    productName: typeof parsed.productName === "string" && parsed.productName.trim() ? parsed.productName.trim().slice(0, 160) : null,
    setName: typeof parsed.setName === "string" && parsed.setName.trim() ? parsed.setName.trim().slice(0, 120) : null,
    productType: typeof parsed.productType === "string" && parsed.productType.trim() ? parsed.productType.trim().slice(0, 80) : null,
    packCount,
    promoCards: promos,
    upc: cleanUpc(parsed.upc),
    visiblePrice,
    glareOrCutoffNotes: typeof parsed.glareOrCutoffNotes === "string" && parsed.glareOrCutoffNotes.trim() ? parsed.glareOrCutoffNotes.trim().slice(0, 200) : null,
  };
}

/**
 * Reads a sealed product photo (store shelf OR computer screen photo) using ONLY the
 * free vision providers from the existing providerRouter.
 */
async function readSealedProductPhoto({ photo, mediaType = "image/jpeg", generateText }) {
  if (!Buffer.isBuffer(photo) || !photo.length) throw new Error("A photo of the sealed product is required.");
  if (typeof generateText !== "function") throw new Error("Free vision reader is not configured.");
  const options = freeOptions((answer) => parseJson(answer));
  const answer = await generateText({
    system: SEALED_SYSTEM,
    prompt: SEALED_PROMPT,
    temperature: 0,
    maxTokens: 1200,
    images: [{ mediaType, base64: photo.toString("base64") }],
  }, options);

  const parsed = parseJson(answer.text);
  return {
    seen: normalizeSealedRead(parsed),
    reader: answer.model || answer.provider || null,
  };
}

module.exports = {
  readSealedProductPhoto,
  normalizeSealedRead,
  cleanUpc,
};
