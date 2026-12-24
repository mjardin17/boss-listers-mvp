// lib/variationDrafts.js
// Save / reopen / edit / delete DRAFTS of a variation listing — the parent shell plus its
// option rows — using the ONE products table and the ONE upsert the inventory already
// uses (upsertTenantProduct). No second listing store, no second stock engine:
//   * every option is a products row (parent_sku -> parent) so its quantity is real stock;
//   * the parent is a shell row (quantity 0, no eBay listing id — the sync skips it)
//     holding listing_config {kind:"variation", buying:{…}};
//   * drafts live with status 'draft'; publishing flips them to 'active' (the eBay route
//     does that after the listing is linked).
//
// Everything takes its database access from the caller (`upsert`, `query`, `remove`) so
// tests run against an in-memory fake with no network and no Supabase.

const { money } = require("./channels/ebayGroupListing");
const { findBlockedListing } = require("./listingGuards");

const VARIATION_ATTRIBUTES = ["size", "scent", "color", "style"];

/** Strip everything a row must not carry into the products table. */
function cleanAttributes(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  for (const key of VARIATION_ATTRIBUTES) {
    const value = raw[key];
    if (value != null && String(value).trim() !== "") out[key] = String(value).trim().slice(0, 65);
  }
  return Object.keys(out).length ? out : null;
}

function defaultBuying() {
  return { multiPick: false, bundles: [], lotSwitch: true };
}

/** Normalise + validate one option row for SAVING (lenient: drafts may be incomplete). */
function normalizeVariation(raw, index, parentSku) {
  const errors = [];
  const i = index + 1;
  const name = String(raw && raw.name != null ? raw.name : (raw && raw.variation_name) || "").trim();
  if (!name) errors.push(`option ${i}: needs a name`);

  let sku = String((raw && raw.sku) || "").trim();
  if (!sku) sku = `${parentSku}-V${i}`;

  // A draft may be saved before a price is typed (stored as 0 until then);
  // validatePublish() demands a real price before anything can go live.
  let price = null;
  if (raw && raw.price != null && raw.price !== "") {
    price = money(raw.price);
    if (price == null || !(Number(price) >= 0)) errors.push(`option ${i} (${name || sku}): enter a price of 0 or more`);
  }

  let quantity = 0;
  if (raw && raw.quantity != null && raw.quantity !== "") {
    quantity = Number(raw.quantity);
    if (!Number.isInteger(quantity) || quantity < 0) errors.push(`option ${i} (${name || sku}): quantity must be a whole number of 0 or more`);
  }

  const imageUrls = Array.isArray(raw && (raw.image_urls || raw.images))
    ? [...new Set((raw.image_urls || raw.images).map(String).filter((u) => /^https?:\/\//i.test(u)))]
    : [];
  const singleImage = raw && (raw.image_url || (typeof raw.image === "string" ? raw.image : ""));
  if (!imageUrls.length && singleImage && /^https?:\/\//i.test(singleImage)) imageUrls.push(String(singleImage));

  const active = !(raw && (raw.active === false || raw.variation_active === false));

  return {
    ok: errors.length === 0,
    errors,
    variation: {
      sku,
      name,
      price,
      quantity,
      image_urls: imageUrls,
      condition: raw && raw.condition != null && String(raw.condition).trim() !== "" ? String(raw.condition).trim() : null,
      description: raw && raw.description != null && String(raw.description).trim() !== "" ? String(raw.description).trim() : null,
      attributes: cleanAttributes(raw && (raw.attributes || raw)),
      active,
      position: index,
    },
  };
}

/**
 * Strict validation before PUBLISH: everything must be complete, and no option may claim
 * more units than the tenant actually holds when the row already exists in stock
 * (`stockBySku`) — the oversell block.
 *
 * @param {{parent: object, variations: object[], stockBySku?: Map<string, number>}} draft
 * @returns {{ok: boolean, errors: string[]}}
 */
function validatePublish(draft) {
  const errors = [];
  const parent = (draft && draft.parent) || {};
  const variations = (draft && draft.variations) || [];

  if (!String(parent.title || "").trim()) errors.push("the listing needs a title");
  if (!String(parent.description || "").trim()) errors.push("the listing needs a description");
  if (!String(parent.condition || "").trim()) errors.push("a condition is required");
  if (!String(parent.category_id || parent.category || "").trim()) errors.push("a category is required");

  const active = variations.filter((v) => v && v.active !== false);
  if (variations.length < 2) errors.push("a variation listing needs at least 2 options");
  if (active.length < 2) errors.push("at least 2 options must be switched on");

  const seenSku = new Set();
  const seenName = new Set();
  variations.forEach((v, index) => {
    const where = `option ${index + 1}`;
    if (!v) { errors.push(`${where}: missing`); return; }
    const sku = String(v.sku || "").trim();
    const name = String(v.name || v.variation_name || "").trim();
    if (!name) errors.push(`${where}: needs a name`);
    else if (seenName.has(name)) errors.push(`${where}: the name "${name}" is used twice`);
    else seenName.add(name);
    if (!sku) errors.push(`${where}: needs a SKU`);
    else if (seenSku.has(sku)) errors.push(`${where}: the SKU ${sku} is used twice`);
    else seenSku.add(sku);

    if (!(Number(v.price) > 0)) errors.push(`${where} (${name || sku}): needs a price greater than 0`);
    const quantity = Number(v.quantity);
    if (!Number.isInteger(quantity) || quantity < 0) errors.push(`${where} (${name || sku}): quantity must be a whole number of 0 or more`);

    if (v.active !== false) {
      if (Number.isInteger(quantity) && quantity < 1) {
        errors.push(`${where} (${name || sku}): switch it off or add stock — an option with 0 cannot go live`);
      }
      const images = Array.isArray(v.image_urls) ? v.image_urls.filter((u) => /^https?:\/\//i.test(u)) : [];
      if (!images.length) errors.push(`${where} (${name || sku}): needs at least one photo`);
      // The oversell block: never publish more units than the stock actually on hand.
      const stock = draft.stockBySku && draft.stockBySku.get(sku);
      if (Number.isInteger(stock) && quantity > stock) {
        errors.push(`${where} (${sku}): only ${stock} in stock, cannot list ${quantity}`);
      }
    }
  });

  return { ok: errors.length === 0, errors };
}

/**
 * Validate + normalise a draft for SAVING. Returns the clean rows; throws nothing.
 * @returns {{ok: boolean, errors: string[], parent: object, variations: object[], buying: object}}
 */
function prepareDraft(input) {
  const errors = [];
  const raw = input || {};
  const parentIn = raw.parent || {};
  const title = String(parentIn.title || "").trim();
  if (!title) errors.push("the listing needs a title");

  let parentSku = String(parentIn.sku || parentIn.parent_sku || "").trim();
  if (!parentSku) {
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) || "variation";
    parentSku = `${slug}-${Date.now().toString(36).toUpperCase()}`;
  }

  const rawVariations = Array.isArray(raw.variations) ? raw.variations : [];
  const normalized = rawVariations.map((v, i) => normalizeVariation(v, i, parentSku));
  for (const n of normalized) errors.push(...n.errors);

  const variations = normalized.map((n) => n.variation);
  const skus = variations.map((v) => v.sku);
  if (new Set(skus).size !== skus.length) errors.push("option SKUs must be unique");

  const buyingIn = (raw.buying && typeof raw.buying === "object" ? raw.buying : {});
  const bundles = (Array.isArray(buyingIn.bundles) ? buyingIn.bundles : [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 2 && n <= 10);
  const buying = { multiPick: buyingIn.multiPick === true, bundles: [...new Set(bundles)].sort((a, b) => a - b), lotSwitch: buyingIn.lotSwitch !== false };

  const parent = {
    sku: parentSku,
    title,
    description: String(parentIn.description || "").trim(),
    condition: String(parentIn.condition || "").trim(),
    category_id: parentIn.category_id != null && parentIn.category_id !== "" ? String(parentIn.category_id) : null,
    category: parentIn.category != null && parentIn.category !== "" ? String(parentIn.category) : null,
    image_urls: variations.length ? variations.flatMap((v) => v.image_urls).slice(0, 12) : [],
  };

  return { ok: errors.length === 0, errors, parent, variations, buying };
}

function parentRow(draft) {
  const prices = draft.variations.map((v) => Number(v.price)).filter((n) => Number.isFinite(n) && n > 0);
  return {
    sku: draft.parent.sku,
    title: draft.parent.title,
    description: draft.parent.description || null,
    price: prices.length ? Math.min(...prices) : 0,
    quantity: 0, // shells hold no stock of their own — every unit belongs to an option
    condition: draft.parent.condition || null,
    status: "draft",
    category: draft.parent.category || null,
    ebay_category_id: draft.parent.category_id || null,
    image_url: draft.parent.image_urls[0] || null,
    image_urls: draft.parent.image_urls.length ? draft.parent.image_urls : null,
    listing_config: { kind: "variation", buying: draft.buying, updated_at: new Date().toISOString() },
  };
}

function childRow(draft, variation) {
  return {
    sku: variation.sku,
    parent_sku: draft.parent.sku,
    title: `${draft.parent.title} — ${variation.name}`.slice(0, 200),
    description: variation.description || draft.parent.description || null,
    price: Number(variation.price),
    quantity: Number(variation.quantity),
    condition: variation.condition || draft.parent.condition || null,
    status: "draft",
    category: draft.parent.category || null,
    image_url: variation.image_urls[0] || null,
    image_urls: variation.image_urls.length ? variation.image_urls : null,
    variation_name: variation.name,
    variation_attributes: variation.attributes,
    variation_position: variation.position,
    variation_active: variation.active,
    listing_config: null,
  };
}

/**
 * Save a draft: upsert the parent shell and every option row. Rows that are already
 * PUBLISHED (status !== 'draft') are refused — a live listing is never rewritten by a
 * draft save.
 *
 * @param {{upsert: (row: object) => Promise<any>, find: (sku: string) => Promise<object|null>}} db
 * @param {object} input {parent, variations, buying}
 */
async function saveDraft(db, input) {
  const prepared = prepareDraft(input);
  if (!prepared.ok) {
    const err = new Error(prepared.errors.join("; "));
    err.statusCode = 400;
    err.code = "invalid_draft";
    throw err;
  }
  const draft = prepared;

  // Hard block: never allow a blocked item (e.g. Base Set 2 Charizard 4/130)
  // in a variation draft parent or any option.
  if (
    findBlockedListing({
      title: draft.parent.title,
      sku: draft.parent.sku,
      description: draft.parent.description,
      condition: draft.parent.condition,
      metadata: { category: draft.parent.category },
    }) ||
    draft.variations.some((v) =>
      findBlockedListing({
        title: v.name,
        sku: v.sku,
        description: v.description,
        condition: v.condition,
        metadata: v.attributes,
      }),
    )
  ) {
    const err = new Error("This item can't be listed or posted from Boss Listers.");
    err.statusCode = 403;
    err.code = "blocked_listing";
    throw err;
  }

  // Never clobber a published row with draft state: a live listing (parent shell or any
  // option) must be ended before the draft may touch it again.
  const allRows = [parentRow(draft), ...draft.variations.map((v) => childRow(draft, v))];
  for (const row of allRows) {
    const existing = await db.find(row.sku);
    if (existing && existing.status !== "draft") {
      const err = new Error(`${row.sku} is already published — end its listing before editing it as a draft`);
      err.statusCode = 409;
      err.code = "already_published";
      throw err;
    }
  }

  await db.upsert(parentRow(draft));
  for (const variation of draft.variations) {
    await db.upsert(childRow(draft, variation));
  }
  return { parent_sku: draft.parent.sku, options: draft.variations.length };
}

/** Load one draft: the parent shell + its options in display order. */
async function loadDraft(db, parentSku) {
  const parent = await db.find(parentSku);
  if (!parent || !parent.listing_config || parent.listing_config.kind !== "variation") return null;
  const variations = await db.listChildren(parentSku);
  return {
    parent: {
      sku: parent.sku,
      title: parent.title,
      description: parent.description || "",
      condition: parent.condition || "",
      category_id: parent.ebay_category_id || null,
      category: parent.category || null,
      image_urls: Array.isArray(parent.image_urls) ? parent.image_urls : parent.image_url ? [parent.image_url] : [],
    },
    buying: { ...defaultBuying(), ...(parent.listing_config.buying || {}) },
    status: parent.status,
    variations: variations.map((row) => ({
      sku: row.sku,
      name: row.variation_name || "",
      price: row.price != null ? String(row.price) : "",
      quantity: row.quantity,
      image_urls: Array.isArray(row.image_urls) ? row.image_urls : row.image_url ? [row.image_url] : [],
      condition: row.condition || "",
      description: row.description || "",
      attributes: row.variation_attributes || {},
      active: row.variation_active !== false,
      position: row.variation_position != null ? row.variation_position : 0,
    })),
  };
}

/** Every draft shell (variation and group) newest first — the "reopen" list. */
async function listDrafts(db, tenantId) {
  const rows = await db.listShells(tenantId);
  return rows
    .filter((r) => r.listing_config && (r.listing_config.kind === "variation" || r.listing_config.kind === "group"))
    .map((r) => ({
      parent_sku: r.sku,
      title: r.title,
      kind: r.listing_config.kind,
      status: r.status,
      updated_at: r.listing_config.updated_at || r.updated_at || null,
    }));
}

/** Delete a draft: its options and the shell. Refuses to touch anything published. */
async function deleteDraft(db, parentSku) {
  const parent = await db.find(parentSku);
  if (!parent || !parent.listing_config || !["variation", "group"].includes(parent.listing_config.kind)) {
    const err = new Error("no such draft");
    err.statusCode = 404;
    err.code = "not_found";
    throw err;
  }
  if (parent.status !== "draft") {
    const err = new Error(`${parentSku} is published — end its listing before deleting the draft`);
    err.statusCode = 409;
    err.code = "already_published";
    throw err;
  }
  const children = await db.listChildren(parentSku);
  for (const child of children) {
    if (child.status !== "draft") {
      const err = new Error(`${child.sku} is published — end its listing before deleting the draft`);
      err.statusCode = 409;
      err.code = "already_published";
      throw err;
    }
  }
  for (const child of children) await db.remove(child.sku);
  await db.remove(parentSku);
  return { deleted: 1 + children.length };
}

/** Shared Supabase products-table adapter for variation drafts (used by API route & Buddy). */
function createDraftsDb(tenantId, opts = {}) {
  const supabaseUrl = opts.supabaseUrl || process.env.SUPABASE_URL;
  const serviceRoleKey = opts.serviceRoleKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    const err = new Error("Supabase not configured");
    err.statusCode = 503;
    err.code = "not_configured";
    throw err;
  }
  const fetchImpl = opts.fetchImpl || fetch;
  const upsertFn = opts.upsertTenantProduct || require("./supabaseInventory").upsertTenantProduct;
  const tenant = encodeURIComponent(tenantId);
  const baseHeaders = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
  const rest = async (path, reqOpts = {}) => {
    const res = await fetchImpl(`${supabaseUrl}/rest/v1/${path}`, {
      ...reqOpts,
      headers: { ...baseHeaders, ...(reqOpts.headers || {}) },
    });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(text.slice(0, 300)), { statusCode: res.status >= 500 ? res.status : 400 });
    return text ? JSON.parse(text) : null;
  };
  return {
    async find(sku) {
      const rows = await rest(`products?sku=${encodeURIComponent(sku)}&tenant_id=eq.${tenant}&select=*&limit=1`);
      return rows && rows[0] ? rows[0] : null;
    },
    async upsert(row) {
      return upsertFn(tenantId, row);
    },
    async listChildren(parentSku) {
      return rest(
        `products?parent_sku=${encodeURIComponent(parentSku)}&tenant_id=eq.${tenant}` +
          `&select=*&order=variation_position.asc,created_at.asc&limit=300`
      );
    },
    async listShells() {
      return rest(
        `products?tenant_id=eq.${tenant}&status=eq.draft&listing_config=not.is.null` +
          `&select=sku,title,listing_config,status,updated_at&order=updated_at.desc&limit=100`
      );
    },
    async remove(sku) {
      await rest(`products?sku=${encodeURIComponent(sku)}&tenant_id=eq.${tenant}&status=eq.draft`, {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      });
    },
  };
}

module.exports = {
  VARIATION_ATTRIBUTES,
  prepareDraft,
  validatePublish,
  saveDraft,
  loadDraft,
  listDrafts,
  deleteDraft,
  defaultBuying,
  createDraftsDb,
};
