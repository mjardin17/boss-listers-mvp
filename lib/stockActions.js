// lib/stockActions.js
// Changes to one in-house stock item: add, edit name/price/etc., approve, archive, restore, photos.
// Shared by /api/stock (the app, owner session) and /api/empire/item-edit (Shelfline, edit key).
// Nothing here lists, posts or changes any selling site.
const { getStockItem, insertStockItem, updateStockItem } = require("./supabaseInventory");
const { uploadPublicImage } = require("./supabaseStorage");
const { stockStage, missingForApproval, newItemRow, editableFields, canBringBack, photoChanges } = require("./stockList");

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

async function act(session, body) {
  const { action, sku } = body;
  if (action === "add") {
    const made = newItemRow(body, { tenantId: session.tenantId });
    if (!made.ok) return { status: 400, error: made.error };
    return { item: await insertStockItem(made.row) };
  }
  if (typeof sku !== "string" || !SKU_RULE.test(sku)) return { status: 400, error: "Choose an item" };
  const current = await getStockItem(session.tenantId, sku);
  if (!current) return { status: 404, error: "Item not found" };
  const stage = stockStage(current);

  let changes;
  if (action === "update") {
    const edit = editableFields(current, body.fields || {});
    if (!edit.ok) return { status: 400, error: edit.error };
    changes = edit.changes;
  } else if (action === "approve") {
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

  const saved = await updateStockItem(session.tenantId, sku, changes, current.updated_at);
  if (!saved) return { status: 409, error: "This item changed while you were editing it. Reload and try again." };
  return { item: saved };
}

module.exports = { act, SKU_RULE };
