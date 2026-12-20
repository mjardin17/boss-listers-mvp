// POST /api/uploads/image — { imageBase64, imageMediaType?, imageFilename? }
// Uploads one photo to the PUBLIC product-photos bucket and returns its permanent https
// URL (eBay and every other marketplace pull images by URL from their own servers).
// Used by the variation builder's per-option photo upload. Session required; nothing is
// posted to any marketplace — this only stores the photo.
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { uploadPublicImage } = require("../../../lib/supabaseStorage");

export const config = {
  api: { bodyParser: { sizeLimit: "10mb" } },
};

const ALLOWED = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const MAX_BASE64_CHARS = Math.ceil((8 * 1024 * 1024 * 4) / 3) + 8;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "uploads", { max: 60 })) return;

  const { imageBase64, imageMediaType, imageFilename } = req.body || {};
  if (!imageBase64 || typeof imageBase64 !== "string" || imageBase64.length > MAX_BASE64_CHARS) {
    return res.status(400).json({ ok: false, error: "imageBase64 is required (an image under 8 MB)" });
  }
  const mediaType = String(imageMediaType || "image/jpeg").toLowerCase();
  if (!ALLOWED.has(mediaType)) {
    return res.status(415).json({ ok: false, error: "Photo must be a JPEG, PNG or WebP" });
  }
  const base64 = imageBase64.includes(",") ? imageBase64.split(",")[1] : imageBase64;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return res.status(400).json({ ok: false, error: "imageBase64 is not valid base64" });
  }

  try {
    const buffer = Buffer.from(base64, "base64");
    if (!buffer.length) return res.status(400).json({ ok: false, error: "Photo is empty" });
    const safeName = String(imageFilename || "photo.jpg").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
    const url = await uploadPublicImage(buffer, `${Date.now()}-${safeName}`, mediaType);
    return res.status(200).json({ ok: true, url });
  } catch (err) {
    console.error("[uploads/image]", err.message);
    return res.status(502).json({ ok: false, error: err.message || "Photo upload failed" });
  }
}
