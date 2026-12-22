// POST /api/card-vault/[id]/list-this
// The Card Vault had no way to list a card — this is it. Makes sure ONE inventory product
// exists for this vault card (created here on first use, linked both ways via
// card_vault.product_sku), copies the private vault photos into the PUBLIC product-photos
// bucket (eBay pulls images by URL from its own servers and can never see a signed,
// expiring link), and returns the prefill the listing page opens with.
//
// Nothing is posted anywhere: this only prepares real data for /channels/create-listing,
// where the seller checks everything and presses OK.
const { requireSession } = require("../../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../../lib/rateLimit");
const { createVault, getCard, updateCard, downloadVaultObject } = require("../../../../lib/cardVault");
const { uploadPublicImage } = require("../../../../lib/supabaseStorage");
const { upsertTenantProduct } = require("../../../../lib/supabaseInventory");

function slug(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "card-vault", { max: 15 })) return;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ ok: false, error: "Supabase not configured" });
  }

  let vault;
  try {
    vault = createVault({ userId: session.userId, accessToken: session.accessToken });
  } catch (error) {
    return res.status(503).json({ ok: false, error: "Customer Card Vault is not configured on this server." });
  }

  try {
    const cardId = String(req.query.id || "");
    const card = await getCard(vault, cardId);
    if (!card) return res.status(404).json({ ok: false, error: "No such vault card" });

    const fields = card.fields || {};
    const title =
      [fields.year, fields.set, fields.player, fields.cardNumber ? `#${fields.cardNumber}` : null]
        .filter(Boolean)
        .join(" · ") || "Trading card";

    // One product row per vault card — reused on every later visit.
    let sku = card.productSku;
    if (!sku) {
      sku = `VAULT-${String(card.id).replace(/^card-/, "").slice(0, 12).toUpperCase()}`;
    }

    const existingRes = await fetch(
      `${process.env.SUPABASE_URL}/rest/v1/products?sku=${encodeURIComponent(sku)}&tenant_id=eq.${encodeURIComponent(session.tenantId)}&select=*&limit=1`,
      {
        headers: {
          apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
          "Content-Type": "application/json",
        },
      }
    );
    const existing = existingRes.ok ? (await existingRes.json())[0] : null;
    if (!existingRes.ok) {
      return res.status(502).json({ ok: false, error: "Inventory lookup failed" });
    }

    // Photos: reuse what the product already has; otherwise copy the private vault
    // photos into the public bucket once (an idempotent, per-card cost).
    let imageUrls = Array.isArray(existing && existing.image_urls) ? existing.image_urls.filter(Boolean) : [];
    let imageUrl = (existing && existing.image_url) || null;
    if (!imageUrls.length) {
      const paths = [card.frontImage, card.backImage].filter(Boolean);
      const copied = [];
      const typeByExt = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
      for (const path of paths) {
        const buffer = await downloadVaultObject(vault, path);
        const extension = ( /\.([a-z0-9]+)$/i.exec(path)?.[1] || "jpg" ).toLowerCase();
        const publicUrl = await uploadPublicImage(buffer, `${sku}-${copied.length}.${extension}`, typeByExt[extension] || "image/jpeg");
        copied.push(publicUrl);
      }
      imageUrls = copied;
      imageUrl = copied[0] || null;
    } else if (!imageUrl) {
      imageUrl = imageUrls[0];
    }

    const cardDetails = {
      set: fields.set || null,
      card_number: fields.cardNumber || null,
      grade: fields.grade || null,
      grading_company: fields.gradingCompany || null,
      variant: fields.parallel || fields.variant || null,
    };

    const row = {
      sku,
      title,
      description: [fields.conditionNotes, fields.autograph ? "Autograph" : null, fields.memorabilia ? "Memorabilia" : null]
        .filter(Boolean)
        .join("\n") || null,
      price: Number(card.price) || 0, // 0 = no price yet; the seller types one before OK
      quantity: Math.max(1, Number(card.onHand) || 1),
      condition: fields.grade
        ? `${fields.gradingCompany || ""} ${fields.grade}`.trim()
        : fields.graded === false
          ? "Ungraded"
          : null,
      status: "active",
      category: "Trading Cards",
      card_details: Object.values(cardDetails).some((v) => v != null && v !== "") ? cardDetails : null,
      image_url: imageUrl,
      image_urls: imageUrls.length ? imageUrls : null,
    };

    if (!existing) await upsertTenantProduct(session.tenantId, row);
    else {
      // Keep live stock/price intact — only fill what the product is missing.
      const fill = {};
      if (!existing.image_url && row.image_url) fill.image_url = row.image_url;
      if ((!existing.image_urls || !existing.image_urls.length) && row.image_urls) fill.image_urls = row.image_urls;
      if (!existing.card_details && row.card_details) fill.card_details = row.card_details;
      if (!existing.condition && row.condition) fill.condition = row.condition;
      if (Object.keys(fill).length) await upsertTenantProduct(session.tenantId, { sku, ...fill });
    }

    if (card.productSku !== sku) {
      await updateCard(vault, card.id, { productSku: sku });
    }

    return res.status(200).json({
      ok: true,
      product_sku: sku,
      prefill: {
        sku,
        title: existing ? existing.title : row.title,
        description: (existing && existing.description) || row.description || "",
        price: existing && Number(existing.price) > 0 ? Number(existing.price) : Number(card.price) || null,
        quantity: (existing && Number(existing.quantity)) || row.quantity,
        condition: (existing && existing.condition) || row.condition || "",
        category: (existing && existing.category) || "Trading Cards",
        image_urls: imageUrls,
        set: fields.set || null,
        number: fields.cardNumber || null,
      },
    });
  } catch (err) {
    console.error("[card-vault/list-this]", err.message);
    return res.status(err.statusCode || 500).json({ ok: false, error: err.message || "Could not prepare this card for listing" });
  }
}
