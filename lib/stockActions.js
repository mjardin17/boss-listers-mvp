// lib/stockActions.js
// Changes to one in-house stock item: add, edit name/price/etc., approve, archive, restore, photos.
// Shared by /api/stock (the app, owner session) and /api/empire/item-edit (Shelfline, edit key).
// Nothing here lists, posts or changes any selling site.
const { getStockItem, insertStockItem, updateStockItem } = require("./supabaseInventory");
const { uploadPublicImage } = require("./supabaseStorage");
const { stockStage, missingForApproval, newItemRow, editableFields, canBringBack, photoChanges, isVariationParent } = require("./stockList");
const { isHandGrouped, loadDraft, createDraftsDb } = require("./variationDrafts");
const { findBlockedListing } = require("./listingGuards");

const SKU_RULE = /^[A-Za-z0-9._-]{1,80}$/;
const PHOTO_RULE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

async function savePhoto(sku, dataUrl, index) {
  const m = PHOTO_RULE.exec(String(dataUrl || ""));
  if (!m) return { error: "The photo must be a JPEG, PNG or WebP image" };
  const buffer = Buffer.from(m[2], "base64");
  if (!buffer.length || buffer.length > MAX_PHOTO_BYTES) return { error: "The photo is too large (8 MB at most)" };
  return { url: await uploadPublicImage(buffer, `${sku}-${index}-${Date.now().toString(36)}.${PHOTO_EXT[m[1]]}`, m[1]) };
}

async function act(session, body, deps = {}) {
  const { action, sku } = body;
  const find = deps.getStockItem || getStockItem;
  const update = deps.updateStockItem || updateStockItem;
  const insert = deps.insertStockItem || insertStockItem;
  const load = deps.loadVariationDraft || ((tenant, parentSku) => loadDraft(createDraftsDb(tenant), parentSku));
  if (action === "add") {
    const made = newItemRow(body, { tenantId: session.tenantId });
    if (!made.ok) return { status: 400, error: made.error };
    return { item: await insert(made.row) };
  }
  if (typeof sku !== "string" || !SKU_RULE.test(sku)) return { status: 400, error: "Choose an item" };
  const current = await find(session.tenantId, sku);
  if (!current) return { status: 404, error: "Item not found" };
  const stage = stockStage(current);

  let changes;
  if (action === "update") {
    if ((current.parent_sku || current.listing_config?.variationGroup) && current.ebay_listing_id && (body.fields?.price !== undefined || body.fields?.quantity !== undefined)) return { status: 409, error: "This option is live on eBay. Use the confirmed option edit to change its price or quantity." };
    const edit = editableFields(current, body.fields || {});
    if (!edit.ok) return { status: 400, error: edit.error };
    changes = edit.changes;
  } else if (action === "approve") {
    if (isVariationParent(current)) {
      if (current.ebay_listing_id) return { status: 409, error: "This variation draft is already listed on eBay." };
      if (!isHandGrouped(current)) return { status: 409, error: "Only items Joshua hand-groups can be approved as a variation listing." };
      if (findBlockedListing(current)) return { status: 403, error: "This item can't be listed or posted from Boss Listers." };
      const draft = await load(session.tenantId, sku);
      if (!draft) return { status: 404, error: "Variation draft not found." };
      if ((draft.variations || []).some((v) => findBlockedListing({ title: v.name, sku: v.sku, description: v.description, metadata: v.attributes }))) return { status: 403, error: "This item can't be listed or posted from Boss Listers." };
      if ((draft.variations || []).some((v) => v.ebay_listing_id)) return { status: 409, error: "This variation draft is already listed on eBay." };
      if ((draft.variations || []).filter((v) => v.active !== false && !v.splitToSolo).length < 2) return { status: 400, error: "A variation group draft needs at least 2 active variations before approval." };
    }
    if (stage !== "needs_review") {
      const missing = missingForApproval(current);
      return { status: 400, error: missing.length ? `Still needs ${missing.join(", ")}` : "Only an item waiting for review can be approved" };
    }
    changes = { approved_at: new Date().toISOString() };
  } else if (action === "unapprove") {
    if (stage !== "ready") return { status: 400, error: "Only a ready item can be sent back for review" };
    changes = { approved_at: null };
  } else if (action === "archive") {
    if (stage === "listed") return { status: 400, error: "This item is live on a selling site. End the listing there first." };
    changes = { status: "ended", approved_at: null };
  } else if (action === "restore") {
    if (!canBringBack(current)) return { status: 400, error: "Only an in-house item that was put away can be brought back" };
    changes = { status: "draft", approved_at: null };
  } else if (action === "photo") {
    if (stage === "listed" || stage === "sold") return { status: 400, error: "The photo of a listed item is managed on its selling site" };
    const count = Array.isArray(current.image_urls) ? current.image_urls.length : current.image_url ? 1 : 0;
    const photo = await savePhoto(sku, body.photo, count + 1);
    if (photo.error) return { status: 400, error: photo.error };
    const next = photoChanges(current, photo.url, { replace: body.replace === true });
    if (!next.ok) return { status: 400, error: next.error };
    changes = { ...next.changes, approved_at: null };
  } else {
    return { status: 400, error: "Unknown action" };
  }

  const saved = await update(session.tenantId, sku, changes, current.updated_at);
  if (!saved) return { status: 409, error: "This item changed while you were editing it. Reload and try again." };
  return { item: saved };
}

module.exports = { act, SKU_RULE };
