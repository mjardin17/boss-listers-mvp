// lib/omniSave.js
// Shared core for POST /api/omni-lister/save and the Buddy confirm-card action
// omni_save_product. Saves one Omni-Lister product to the tenant's Supabase
// products table as an UNPUBLISHED row (upsert on tenant_id+sku). Session
// checks, trial gating and trial recording stay with the callers; the blocked
// item guard is enforced here for every path. Returns the prior row (if any)
// so the previous values are always recoverable when an upsert replaces a row.

const { createClient } = require("@supabase/supabase-js");
const { ensurePublicUrl, ensurePublicBucketExists, uploadPublicImage } = require("./supabaseStorage");
const { assertListable } = require("./listingGuards");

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

function buildDescriptionText(product, body = {}) {
  let descriptionText =
    product.description ||
    (product.materials
      ? `Materials: ${product.materials}. ${product.care_instructions || ""}`
      : product.title);

  if (product.styleframe_video || (Array.isArray(product.keyframes) && product.keyframes.length > 0)) {
    const mediaMeta = {
      styleframe_video: product.styleframe_video || null,
      keyframes: product.keyframes || [],
    };
    descriptionText = `${descriptionText}\n\n<!-- STYLEFRAME_MEDIA: ${JSON.stringify(mediaMeta)} -->`;
  }

  const cardMeta = product.metadata || product.card_metadata || product.cardMetadata || body.metadata;
  if (cardMeta) {
    descriptionText = `${descriptionText}\n\n<!-- CARD_METADATA: ${JSON.stringify(cardMeta)} -->`;
  }
  return descriptionText;
}

/**
 * Saves the product. Returns { ok, status, json, sku, previous }.
 * - 400 when a title is missing; 403 when the item is blocked.
 * - `previous` is the row that was replaced (same tenant+sku), else null.
 */
async function saveOmniListerProduct({ session, product, body = {} }) {
  const targetTenantId = session.tenantId;
  if (!product || !product.title || typeof product.title !== "string" || !product.title.trim()) {
    return {
      ok: false,
      status: 400,
      json: { ok: false, error: "Product data with at least a title is required." },
      sku: null,
      previous: null,
    };
  }
  try {
    assertListable(product);
  } catch (err) {
    return {
      ok: false,
      status: err.statusCode || 403,
      json: { ok: false, error: err.message },
      sku: null,
      previous: null,
    };
  }

  const clean = { ...product, title: product.title.trim().slice(0, 300) };
  const sku =
    typeof clean.sku === "string" && /^[A-Za-z0-9._-]{1,60}$/.test(clean.sku.trim())
      ? clean.sku.trim()
      : `OL-${Date.now().toString(36).toUpperCase()}`;

  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  let previous = null;
  try {
    const { data } = await supabase
      .from("products")
      .select("sku,title,description,price,quantity,image_url,condition,status,published")
      .eq("tenant_id", targetTenantId)
      .eq("sku", sku)
      .maybeSingle();
    previous = data || null;
  } catch {
    previous = null; // still proceed; the save itself is unchanged
  }

  try {
    const descriptionText = buildDescriptionText(clean, body);

    const rawImageUrl =
      clean.image_url ||
      (Array.isArray(clean.keyframes) && (clean.keyframes[0]?.url || clean.keyframes[0]?.dataUrl)) ||
      null;
    const imageData = parseImageDataUrl(rawImageUrl);
    let resolvedImageUrl = rawImageUrl;
    if (imageData) {
      await ensurePublicBucketExists();
      const extension =
        imageData.contentType === "image/png" ? "png" : imageData.contentType === "image/webp" ? "webp" : "jpg";
      resolvedImageUrl = await uploadPublicImage(
        imageData.buffer,
        `omni-cutout-${Date.now()}.${extension}`,
        imageData.contentType
      );
    } else {
      resolvedImageUrl = await ensurePublicUrl(rawImageUrl);
    }

    const inventoryRow = {
      tenant_id: targetTenantId,
      sku,
      title: clean.title,
      description: descriptionText,
      price: typeof clean.price === "number" ? clean.price : parseFloat(clean.price) || 0.0,
      quantity: clean.quantity_available
        ? parseInt(clean.quantity_available, 10)
        : clean.quantity
          ? parseInt(clean.quantity, 10)
          : 1,
      image_url: resolvedImageUrl,
      condition: clean.condition || "new",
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
      console.error("[omniSave] Supabase error:", error);
      return {
        ok: false,
        status: 500,
        json: { ok: false, error: "Failed to save product" },
        sku,
        previous,
      };
    }
    return {
      ok: true,
      status: 200,
      json: {
        ok: true,
        message: previous ? "Product saved to inventory (replaced the existing row with this SKU)" : "Product saved to inventory",
        product: data,
        sku,
        previous,
      },
      sku,
      previous,
    };
  } catch (err) {
    console.error("[omniSave] Error:", err.message);
    return {
      ok: false,
      status: 500,
      json: { ok: false, error: "Failed to save product" },
      sku,
      previous,
    };
  }
}

module.exports = { saveOmniListerProduct, parseImageDataUrl, buildDescriptionText };
