// /api/card-vault
// All card rows and private media are scoped to the authenticated Supabase user.

const crypto = require("node:crypto");
const sharp = require("sharp");
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { emptyCardFields } = require("../../../lib/cardFields");
const {
  createVault,
  addCard,
  listCards,
  uploadVaultObject,
  createVaultSignedReadUrl,
  deleteVaultObject,
} = require("../../../lib/cardVault");

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "45mb",
    },
  },
};

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8;
const MIME_TO_EXTENSION = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function readImage(base64, mediaType, required, label) {
  if (!base64 && !required) return null;
  if (
    typeof base64 !== "string" ||
    !base64.length ||
    base64.length > MAX_BASE64_CHARS ||
    !MIME_TO_EXTENSION[mediaType] ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  ) {
    const error = new Error(`${label} must be a JPEG, PNG, or WebP photo smaller than 10 MB.`);
    error.status = 400;
    throw error;
  }
  const buffer = Buffer.from(base64, "base64");
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    const error = new Error(`${label} is too large.`);
    error.status = 413;
    throw error;
  }
  return { buffer, mediaType, extension: MIME_TO_EXTENSION[mediaType] };
}

async function validateImage(image, label) {
  if (!image) return;
  const metadata = await sharp(image.buffer, { limitInputPixels: 40_000_000 }).metadata();
  const actualType = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" }[metadata.format];
  if (actualType !== image.mediaType || !metadata.width || !metadata.height || metadata.width * metadata.height > 40_000_000) {
    const error = new Error(`${label} is not a valid supported image.`);
    error.status = 415;
    throw error;
  }
}

function normalizeFields(raw, confirmed) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...emptyCardFields(), identificationStatus: "needs_review" };
  const fields = emptyCardFields();
  for (const key of Object.keys(fields)) {
    const value = raw[key];
    if (typeof value === "string" && value.trim()) fields[key] = value.trim().slice(0, 1000);
    else if (typeof value === "boolean") fields[key] = value;
    else if (value === null) fields[key] = null;
  }
  fields.identificationStatus = confirmed ? "confirmed" : "needs_review";
  return fields;
}

async function cardWithSignedUrls(vault, card) {
  const result = { ...card };
  const signedFields = [
    ["frontImage", "frontImageUrl"],
    ["backImage", "backImageUrl"],
    ["frontCutout", "frontCutoutUrl"],
    ["showcaseReelPath", "showcaseReelUrl"],
  ];
  await Promise.all(signedFields.map(async ([pathField, urlField]) => {
    if (result[pathField]) {
      result[urlField] = await createVaultSignedReadUrl(
        vault,
        result[pathField],
        3600,
        urlField === "showcaseReelUrl" ? `${result.id}-showcase.mp4` : false,
      );
    }
  }));
  return result;
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "card-vault", { max: req.method === "POST" ? 15 : 60 })) return;

  let vault;
  try {
    vault = createVault({ userId: session.userId, accessToken: session.accessToken });
  } catch (error) {
    return res.status(503).json({ ok: false, error: "Customer Card Vault is not configured on this server." });
  }

  if (req.method === "GET") {
    try {
      const cards = await listCards(vault);
      const signedCards = await Promise.all(cards.map((card) => cardWithSignedUrls(vault, card)));
      return res.status(200).json({ ok: true, cards: signedCards });
    } catch (error) {
      console.error("[card-vault] list failed", error.status || "internal");
      return res.status(500).json({ ok: false, error: "Could not load the Card Vault." });
    }
  }

  const uploadedPaths = [];
  try {
    const body = req.body || {};
    const front = readImage(body.frontImageBase64, body.frontImageMediaType, true, "Front photo");
    const back = readImage(body.backImageBase64, body.backImageMediaType, false, "Back photo");
    const frontCutout = body.frontCutoutBase64
      ? readImage(body.frontCutoutBase64, body.frontCutoutMediaType || "image/png", false, "Transparent cutout")
      : null;
    await Promise.all([
      validateImage(front, "Front photo"),
      validateImage(back, "Back photo"),
      validateImage(frontCutout, "Transparent cutout"),
    ]);

    const id = `card-${crypto.randomUUID()}`;
    const root = `${session.userId}/cards/${id}`;
    const frontPath = `${root}/front-${crypto.randomUUID()}.${front.extension}`;
    await uploadVaultObject(vault, frontPath, front.buffer, front.mediaType);
    uploadedPaths.push(frontPath);

    let backPath = null;
    if (back) {
      backPath = `${root}/back-${crypto.randomUUID()}.${back.extension}`;
      await uploadVaultObject(vault, backPath, back.buffer, back.mediaType);
      uploadedPaths.push(backPath);
    }

    let cutoutPath = null;
    if (frontCutout) {
      cutoutPath = `${root}/front-cutout-${crypto.randomUUID()}.png`;
      await uploadVaultObject(vault, cutoutPath, frontCutout.buffer, "image/png");
      uploadedPaths.push(cutoutPath);
    }

    const confirmed = body.confirmed === true;
    const fields = normalizeFields(body.fields, confirmed);
    const input = {
      id,
      frontImage: frontPath,
      backImage: backPath,
      frontCutout: cutoutPath,
      fields,
      location: typeof body.location === "string" ? body.location.trim().slice(0, 120) || "Unassigned" : "Unassigned",
      onHand: Number.isInteger(body.onHand) ? body.onHand : 1,
      listed: Number.isInteger(body.listed) ? body.listed : 0,
    };
    // A price is persisted only when the customer explicitly sent one from the
    // optional price input. Scanner/market estimates are never copied here.
    if (Object.prototype.hasOwnProperty.call(body, "price") && body.price !== null && body.price !== "") {
      const price = Number(body.price);
      if (!Number.isFinite(price) || price < 0) {
        const error = new Error("Enter a valid customer-entered price or leave it blank.");
        error.status = 400;
        throw error;
      }
      input.price = price;
    }

    const card = await addCard(vault, input);
    uploadedPaths.length = 0; // the database row now owns these uploaded objects
    let result = card;
    try {
      result = await cardWithSignedUrls(vault, card);
    } catch {
      // The card is saved; signed previews can be refreshed by the next GET.
    }
    return res.status(201).json({ ok: true, card: result });
  } catch (error) {
    await Promise.all(uploadedPaths.map((storagePath) => deleteVaultObject(vault, storagePath).catch(() => {})));
    const status = Number.isInteger(error?.status) ? error.status : 500;
    console.error("[card-vault] create failed", status);
    return res.status(status >= 500 ? 500 : status).json({
      ok: false,
      error: status >= 500 ? "Could not save this card to the private vault." : error.message,
    });
  }
}
