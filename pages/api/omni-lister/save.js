// POST /api/omni-lister/save
// Saves extracted Omni-Lister product directly to Supabase products table

const { createClient } = require("@supabase/supabase-js");
const { ensurePublicUrl, ensurePublicBucketExists, uploadPublicImage } = require("../../../lib/supabaseStorage");
const { requireSession } = require("../../../lib/requireSession");
const { gateTrialAction, recordTrialAction } = require("../../../lib/trial/trialGate");
const { assertListable } = require("../../../lib/listingGuards");

export const config = { api: { bodyParser: { sizeLimit: "20mb" } } };

function parseImageDataUrl(value) {
  if (typeof value !== "string") return null;
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value);
  if (!match) return null;
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > 12 * 1024 * 1024) {
    throw new Error("Processed product photo is too large.");
  }
  return { buffer, contentType: match[1] };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;

  try {
    // Any client-supplied tenantId is deliberately ignored: the tenant always
    // comes from the authenticated session.
    const { product: rawProduct, item } = req.body || {};
    const product = rawProduct || item;

    if (!product || !product.title) {
      return res.status(400).json({
        ok: false,
        error: "Product data with at least a title is required.",
      });
    }

    // Blocked items can't be drafted either, so they can't be pushed out later.
    try {
      assertListable(product);
    } catch (err) {
      return res.status(err.statusCode || 403).json({ ok: false, error: err.message });
    }

    // A saved draft is one free action. Check before the work, record after.
    const gate = await gateTrialAction(session, res, "draft");
    if (!gate) return;

    const targetTenantId = session.tenantId;
    const sku = product.sku || `OL-${Date.now().toString(36).toUpperCase()}`;

    const supabase = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    let descriptionText = product.description || (product.materials ? `Materials: ${product.materials}. ${product.care_instructions || ''}` : product.title);

    // If styleframe video or keyframes exist, append media metadata block
    if (product.styleframe_video || (Array.isArray(product.keyframes) && product.keyframes.length > 0)) {
      const mediaMeta = {
        styleframe_video: product.styleframe_video || null,
        keyframes: product.keyframes || [],
      };
      descriptionText = `${descriptionText}\n\n<!-- STYLEFRAME_MEDIA: ${JSON.stringify(mediaMeta)} -->`;
    }

    // If card metadata exists, append card metadata block
    const cardMeta = product.metadata || product.card_metadata || req.body?.metadata;
    if (cardMeta) {
      descriptionText = `${descriptionText}\n\n<!-- CARD_METADATA: ${JSON.stringify(cardMeta)} -->`;
    }

    const rawImageUrl = product.image_url || (Array.isArray(product.keyframes) && (product.keyframes[0]?.url || product.keyframes[0]?.dataUrl)) || null;
    const imageData = parseImageDataUrl(rawImageUrl);
    let resolvedImageUrl = rawImageUrl;
    if (imageData) {
      await ensurePublicBucketExists();
      const extension = imageData.contentType === "image/png" ? "png" : imageData.contentType === "image/webp" ? "webp" : "jpg";
      resolvedImageUrl = await uploadPublicImage(imageData.buffer, `omni-cutout-${Date.now()}.${extension}`, imageData.contentType);
    } else {
      resolvedImageUrl = await ensurePublicUrl(rawImageUrl);
    }

    const inventoryRow = {
      tenant_id: targetTenantId,
      sku: sku,
      title: product.title,
      description: descriptionText,
      price: typeof product.price === "number" ? product.price : parseFloat(product.price) || 0.0,
      quantity: product.quantity_available ? parseInt(product.quantity_available, 10) : (product.quantity ? parseInt(product.quantity, 10) : 1),
      image_url: resolvedImageUrl,
      condition: product.condition || "new",
      status: "active",
      source: "manual",
      published: false,
    };

    const { data, error } = await supabase
      .from("products")
      .upsert(inventoryRow, { onConflict: "tenant_id,sku" })
      .select()
      .single();

    if (error) {
      console.error("[omni-lister/save] Supabase error:", error);
      return res.status(500).json({ ok: false, error: "Failed to save product" });
    }

    const trial = await recordTrialAction(session, "draft", sku);
    return res.status(200).json({
      ok: true,
      message: "Product saved to inventory",
      product: data,
      trial,
    });
  } catch (err) {
    console.error("[omni-lister/save] Error:", err.message);
    return res.status(500).json({ ok: false, error: "Failed to save product" });
  }
}
