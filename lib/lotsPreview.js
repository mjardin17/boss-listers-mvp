// lib/lotsPreview.js
// Lot dry-run preview: turns a private lot draft (lib/lots.js) plus the members' REAL
// inventory rows into the same group object the eBay group-listing path uses, then runs
// THAT path's own dry run (validateGroup + previewGroupPost in lib/channels/ebayGroupListing.js).
// No eBay calls are made, nothing is written, nothing is posted. The result feeds the
// "Facebook-style" preview card in /command and the Buddy lot_preview tool.
//
// Members come from the tenant's real stock rows; the caller passes them in (a Map of
// sku -> row) so this module stays pure and testable.

const groupListing = require("./channels/ebayGroupListing");

const asText = (value, max) => {
  const s = value == null ? "" : String(value).trim();
  return s ? s.slice(0, max) : "";
};

/** Every photo of one member, de-duplicated, http(s) only, in stored order. */
function memberPhotos(row) {
  const urls = [row?.image_url, ...(Array.isArray(row?.image_urls) ? row.image_urls : [])];
  return [...new Set(urls.map((u) => asText(u, 2048)).filter((u) => /^https?:\/\//i.test(u)))];
}

/** A plain draft description built ONLY from the members' real titles. Joshua can edit it. */
function defaultDescription(lot, members) {
  const titles = members.map((m) => asText(m.title, 120)).filter(Boolean);
  return `Lot of ${members.length}: ${titles.join("; ")}. One price for the whole lot.`;
}

/** The members' condition when they all agree; otherwise "" (caller must supply one). */
function unanimousCondition(members) {
  const raw = members.map((m) => asText(m?.condition, 40).toLowerCase()).filter(Boolean);
  if (raw.length !== members.length || !raw.length) return "";
  return raw.every((c) => c === raw[0]) ? raw[0] : "";
}

/**
 * Builds the `group` for validateGroup.
 * @param {{ lot: object, membersBySku: Map<string, any>, description?: string, condition?: string, categoryId?: string }} input
 * @returns {{ ok: boolean, errors: string[], group?: object, members?: Array<object> }}
 */
function buildLotGroup({ lot, membersBySku, description, condition, categoryId }) {
  const errors = [];
  if (!lot) return { ok: false, errors: ["lot not found"] };
  const memberSkus = Array.isArray(lot.memberSkus) ? lot.memberSkus : [];
  const members = [];
  const seen = new Set();
  for (const sku of memberSkus) {
    const row = membersBySku.get(sku);
    if (!row) { errors.push(`${sku} is not in your inventory`); continue; }
    if (seen.has(sku)) continue;
    seen.add(sku);
    members.push({ sku, row, photos: memberPhotos(row) });
  }
  if (members.length < 2) errors.push("a lot needs at least 2 member items in your inventory");

  const descriptionUsed = asText(description, 2000) || defaultDescription(lot, members.map((m) => ({ title: m.row?.title })));
  const conditionUsed = asText(condition, 60) || unanimousCondition(members.map((m) => m.row));
  const group = {
    mode: "lot",
    title: asText(lot.title, 80),
    description: descriptionUsed,
    condition: conditionUsed,
    category_id: asText(categoryId, 20),
    lot_price: lot.price,
    group_photo: asText(lot.groupPhotoUrl, 2048) || undefined,
    items: members.map(({ sku, row, photos }) => ({
      sku,
      title: asText(row?.title, 120),
      quantity: Number(row?.quantity) || 0,
      price: Number(row?.price) || 0, // unused for lots; carried for completeness
      image_url: photos[0] || "",
      image_urls: photos,
      condition: asText(row?.condition, 40) || null,
      existing_quantity: Number(row?.quantity) || 0,
      existing_status: row?.status || null,
      existing_listing_id: row?.ebay_listing_id || null,
    })),
  };
  return { ok: errors.length === 0, errors, group, members, descriptionUsed, conditionUsed, categoryUsed: group.category_id };
}

/**
 * The full dry run: same validator and same preview the live eBay dry-run path uses.
 * Returns the plan (with would_end list and per-member link baselines) but never the
 * raw XML — callers that want the payload call previewGroupPost themselves.
 */
function dryRunLot(input) {
  const built = buildLotGroup(input);
  if (!built.ok) return { ok: false, errors: built.errors, members: built.members || [] };
  const check = groupListing.validateGroup(built.group);
  if (!check.ok) {
    return { ok: false, errors: check.errors, members: built.members, descriptionUsed: built.descriptionUsed, conditionUsed: built.conditionUsed, categoryUsed: built.categoryUsed };
  }
  const preview = groupListing.previewGroupPost(check.normalized, {});
  const plan = preview.plan;
  const memberBriefs = built.members.map(({ sku, row, photos }) => ({
    sku,
    title: asText(row?.title, 120),
    price: Number(row?.price) || null,
    quantity: Number(row?.quantity) || 0,
    photoCount: photos.length,
    image_url: photos[0] || null,
  }));
  return {
    ok: true,
    errors: [],
    // The Facebook-style card reads these; the eBay XML never leaves the server.
    lot: {
      id: input.lot.id,
      title: check.normalized.title,
      price: Number(input.lot.price),
      quantity: plan.lot.quantity,
      item_count: plan.item_count,
    },
    members: memberBriefs,
    photoOrder: plan.lot.photo_order,
    wouldEnd: preview.plan.would_end,
    baselines: preview.plan.baselines,
    readyForLive: preview.ready_for_live,
    missing: preview.missing,
    note: preview.note,
    descriptionUsed: built.descriptionUsed,
    conditionUsed: built.conditionUsed,
    categoryUsed: built.categoryUsed,
  };
}

module.exports = { memberPhotos, defaultDescription, unanimousCondition, buildLotGroup, dryRunLot };
