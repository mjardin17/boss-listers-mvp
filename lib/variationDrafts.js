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
const { MIN_GROUP_ITEMS, MAX_VARIATIONS_PER_LISTING, CHOICE_VALUE_MAX_CHARS } = require("./intake/ebayLimits");

const VARIATION_ATTRIBUTES = ["size", "scent", "color", "style", "brand"];

const cleanText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const brandKey = (value) => cleanText(value).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const KNOWN_BRANDS = ["Bath & Body Works", "Hot Wheels", "Matchbox", "Mattel", "Pokémon", "Pokemon", "LEGO", "Hasbro", "Bandai", "Funko", "Marvel", "Disney", "Star Wars", "Topps", "Panini", "Upper Deck", "Nike", "Adidas", "Levi's", "Sony", "Nintendo", "Apple", "Samsung", "Coca-Cola", "Barbie", "Fisher-Price", "Transformers"];
const GENERIC_TITLE_WORDS = new Set(["the", "a", "an", "new", "used", "vintage", "collectible", "original", "pick", "choose", "variation", "listing", "set", "lot", "bundle", "toy", "card", "cards", "car", "cars", "item", "items", "body", "men", "women", "kids", "size", "style", "color", "scent", "product", "products", "test", "sample", "example", "brass", "lamp", "red", "blue", "black", "white", "green", "yellow"]);

function fieldValue(fields, name) {
  if (!fields || typeof fields !== "object") return "";
  const key = Object.keys(fields).find((k) => brandKey(k) === brandKey(name));
  return key ? cleanText(fields[key]) : "";
}

/** Only an explicit brand or a clear title brand is used; a shared generic word is not a brand. */
function brandFromTitle(title) {
  const value = cleanText(title);
  const key = brandKey(value);
  for (const brand of KNOWN_BRANDS) {
    const candidate = brandKey(brand);
    if (key === candidate || key.startsWith(`${candidate} `) || key.includes(` ${candidate} `) || key.endsWith(` ${candidate}`)) return brand === "Pokemon" ? "Pokémon" : brand;
  }
  return "";
}

function brandOf(item) {
  if (!item || typeof item !== "object") return "";
  const draft = item.draft || {};
  const explicit = cleanText(item.brand) || cleanText(draft.brand);
  if (explicit) return explicit;
  const title = item.title || item.name || item.variation_name || draft.title;
  const titleBrand = brandFromTitle(title);
  if (titleBrand) return titleBrand;
  return fieldValue(item.specifics, "Brand") || fieldValue(draft.specifics, "Brand") || fieldValue(item.attributes, "Brand") || fieldValue(item.variation_attributes, "Brand") || fieldValue(item.card_details, "Brand");
}

/** Shared title prefix for legacy hand-picked drafts that did not store a brand. */
function sharedVariationBrand(items) {
  const titles = items.map((item) => cleanText(item?.title || item?.name || item?.variation_name || item?.draft?.title));
  if (titles.length < 2 || titles.some((title) => !title)) return "";
  const first = titles[0].split(/\s+/);
  const common = [];
  for (let i = 0; i < first.length; i += 1) {
    const word = first[i].toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    if (!word || !titles.every((title) => (title.split(/\s+/)[i] || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") === word)) break;
    common.push(first[i]);
  }
  if (common.length && (GENERIC_TITLE_WORDS.has(brandKey(common[0])) || common.every((word) => GENERIC_TITLE_WORDS.has(brandKey(word))))) return "";
  // A one-word brand is okay only when it is not a generic product word and is followed by different products.
  if (common.length && titles.some((title) => title.split(/\s+/).length > common.length)) return common.join(" ");
  return "";
}

/** The products in a variation listing must share ONE real brand. Never infer from a generic title word. */
function variationBrand(items, parent = {}) {
  const rows = Array.isArray(items) ? items : [];
  const explicit = cleanText(parent.brand) || cleanText(parent.draft?.brand) || fieldValue(parent.specifics, "Brand") || fieldValue(parent.listing_config?.specifics, "Brand");
  const parentTitle = brandFromTitle(parent.title);
  const brands = rows.map((item) => brandOf(item));
  const known = [...new Set(brands.filter(Boolean).map(brandKey))];
  const shared = sharedVariationBrand(rows);
  const brand = explicit || brands.find(Boolean) || parentTitle || shared || "";
  if (explicit && known.some((key) => key !== brandKey(explicit))) return { brand, ok: false, reason: "different" };
  if (known.length > 1) return { brand, ok: false, reason: "different" };
  if (parentTitle && known.length && brandKey(parentTitle) !== known[0]) return { brand, ok: false, reason: "different" };
  if (!brand) return { brand: "", ok: false, reason: "missing" };
  const missing = rows.filter((item, index) => !brands[index]);
  if (missing.length) {
    const knownKey = brandKey(brand);
    for (const item of missing) {
      const title = cleanText(item?.title || item?.name || item?.variation_name || item?.draft?.title);
      // A parent brand can apply to option-only names (e.g. Body Lotion), but never to a known different title brand.
      if (explicit || parentTitle) continue;
      if (!title || !brandKey(title).startsWith(`${knownKey} `)) return { brand, ok: false, reason: "missing" };
    }
  }
  return { brand, ok: true, reason: null };
}

/** Only explicit manual provenance, a legacy pick key, or the legacy manual stock builder qualifies. */
function isHandGrouped(group) {
  if (group?.handGrouped === false || group?.hand_grouped === false || group?.listing_config?.handGrouped === false || group?.listing_config?.hand_grouped === false) return false;
  const key = cleanText(group?.groupKey || group?.group_key || group?.listing_config?.groupKey || group?.listing_config?.group_key);
  if (/^(?:auto|automatic)(?:[:_-]|$)/i.test(key) || /^(?:cards|diecast|comics|hygiene|apparel|figures|group|unknown|other):/i.test(key) || /:part-\d+$/i.test(key)) return false;
  if (group?.handGrouped === true || group?.hand_grouped === true || group?.listing_config?.handGrouped === true || group?.listing_config?.hand_grouped === true) return true;
  if (/^pick:/i.test(key)) return true;
  // The legacy stock builder saved buying options without an automatic group key; intake auto shells have a key.
  return !key && group?.listing_config?.kind === "variation" && Boolean(group.listing_config.buying);
}

function variationOptionProblems(variations) {
  const errors = [];
  const rows = Array.isArray(variations) ? variations : [];
  const active = rows.filter((v) => v && v.active !== false && !v.splitToSolo);
  if (active.length < MIN_GROUP_ITEMS) errors.push({ field: "options", text: `eBay needs at least ${MIN_GROUP_ITEMS} options in one variation listing.` });
  if (active.length > MAX_VARIATIONS_PER_LISTING) errors.push({ field: "options", text: `eBay allows at most ${MAX_VARIATIONS_PER_LISTING} options in one listing. Pick ${MAX_VARIATIONS_PER_LISTING} or fewer by hand.` });
  const names = new Set();
  const skus = new Set();
  rows.forEach((v, index) => {
    if (!v || v.active === false || v.splitToSolo) return;
    const name = cleanText(v.name || v.variation_name);
    const option = name || `Option ${index + 1}`;
    const sku = cleanText(v.sku || v.itemId);
    const add = (field, text) => errors.push({ field, option, text });
    if (!name) add("options", `${option}: add a name the buyer can pick.`);
    else if (name.length > CHOICE_VALUE_MAX_CHARS) add("options", `${option}: the option name is ${name.length} characters. eBay allows ${CHOICE_VALUE_MAX_CHARS}.`);
    else if (names.has(brandKey(name))) add("options", `The option name "${name}" is used twice. Give each different item its own name.`);
    else names.add(brandKey(name));
    if (sku && skus.has(sku)) add("options", `${option}: this item is in the group twice. Keep it only once.`);
    else if (sku) skus.add(sku);
    if (v.price == null || v.price === "" || !Number.isFinite(Number(v.price)) || !(Number(v.price) > 0)) add("price", `${option}: add a price greater than 0.`);
    const quantity = Number(v.quantity);
    if (v.quantity == null || v.quantity === "" || !Number.isInteger(quantity) || quantity < 1) add("quantity", `${option}: enter a whole quantity of at least 1, or switch this option off.`);
    const photos = Array.isArray(v.image_urls) ? v.image_urls : Array.isArray(v.photos) ? v.photos : v.photoUrl ? [v.photoUrl] : [];
    if (!photos.some((u) => /^https:\/\/[^\s]+$/i.test(String(u || "")))) add("photos", `${option}: add at least one photo for this option (an https photo link).`);
  });
  return errors;
}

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
      attributes: cleanAttributes(raw && { ...(raw.attributes || raw), ...(raw.brand ? { brand: raw.brand } : {}) }),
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
  if (active.length > MAX_VARIATIONS_PER_LISTING) errors.push(`eBay allows at most ${MAX_VARIATIONS_PER_LISTING} options in one listing`);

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
    ...(parentIn.brand || raw.brand ? { brand: cleanText(parentIn.brand || raw.brand) } : {}),
    ...(parentIn.handGrouped === true || raw.handGrouped === true || (Array.isArray(raw.sourceSkus) && raw.sourceSkus.length >= 2) ? { handGrouped: true } : parentIn.handGrouped === false || raw.handGrouped === false ? { handGrouped: false } : {}),
    ...(parentIn.groupKey || raw.groupKey ? { groupKey: cleanText(parentIn.groupKey || raw.groupKey) } : {}),
    ...(parentIn.variationAspect || raw.variationAspect ? { variationAspect: cleanText(parentIn.variationAspect || raw.variationAspect) } : {}),
    ...(parentIn.specifics && typeof parentIn.specifics === "object" ? { specifics: parentIn.specifics } : {}),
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
    listing_config: {
      kind: "variation", buying: draft.buying, updated_at: new Date().toISOString(),
      ...(typeof draft.parent.handGrouped === "boolean" ? { handGrouped: draft.parent.handGrouped } : {}),
      ...(draft.parent.groupKey ? { groupKey: draft.parent.groupKey } : {}),
      ...(draft.parent.brand ? { brand: draft.parent.brand } : {}),
      ...(draft.parent.variationAspect ? { variationAspect: draft.parent.variationAspect } : {}),
      ...(draft.parent.specifics ? { specifics: draft.parent.specifics } : {}),
    },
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
  const existingParent = await db.find(draft.parent.sku);
  if (existingParent?.listing_config?.handGrouped === true && draft.parent.handGrouped !== false) draft.parent.handGrouped = true;
  if (existingParent?.listing_config?.handGrouped === false && draft.parent.handGrouped === undefined) draft.parent.handGrouped = false;
  if (!draft.parent.groupKey && (existingParent?.listing_config?.groupKey || existingParent?.groupKey)) draft.parent.groupKey = existingParent.listing_config?.groupKey || existingParent.groupKey;
  if (!draft.parent.brand && existingParent?.listing_config?.brand) draft.parent.brand = existingParent.listing_config.brand;
  if (!draft.parent.variationAspect && existingParent?.listing_config?.variationAspect) draft.parent.variationAspect = existingParent.listing_config.variationAspect;
  if (!draft.parent.specifics && existingParent?.listing_config?.specifics) draft.parent.specifics = existingParent.listing_config.specifics;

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
      ...(parent.tenant_id ? { tenantId: parent.tenant_id } : {}),
      title: parent.title,
      description: parent.description || "",
      condition: parent.condition || "",
      category_id: parent.ebay_category_id || null,
      category: parent.category || null,
      image_urls: Array.isArray(parent.image_urls) ? parent.image_urls : parent.image_url ? [parent.image_url] : [],
      brand: parent.listing_config.brand || parent.brand || null,
      handGrouped: parent.listing_config.handGrouped === false ? false : isHandGrouped(parent) || (parent.listing_config.groupKey || parent.groupKey ? false : null),
      groupKey: parent.listing_config.groupKey || parent.groupKey || null,
      variationAspect: parent.listing_config.variationAspect || null,
      specifics: parent.listing_config.specifics || {},
      approved_at: parent.approved_at || parent.listing_config.approved_at || null,
      ...(parent.listing_config.approved === true ? { approved: true } : {}),
      status: parent.status,
      ebay_listing_id: parent.ebay_listing_id || null,
      ...(parent.listing_config.ebayListing ? { ebayListing: parent.listing_config.ebayListing } : parent.listing_config.published?.listingId ? { ebayListing: { id: parent.listing_config.published.listingId, listedAt: parent.listing_config.published.at || null } } : parent.ebay_listing_id ? { ebayListing: { id: String(parent.ebay_listing_id) } } : {}),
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
      brand: row.brand || row.variation_attributes?.brand || null,
      ebay_listing_id: row.ebay_listing_id || null,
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
      ebay_listing_id: r.ebay_listing_id || null,
      ...(r.listing_config.ebayListing ? { ebayListing: r.listing_config.ebayListing } : r.listing_config.published?.listingId ? { ebayListing: { id: r.listing_config.published.listingId, listedAt: r.listing_config.published.at || null } } : r.ebay_listing_id ? { ebayListing: { id: String(r.ebay_listing_id) } } : {}),
      handGrouped: isHandGrouped(r),
      approved_at: r.approved_at || r.listing_config.approved_at || null,
      ...(r.listing_config.approved === true ? { approved: true } : {}),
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
        `products?tenant_id=eq.${tenant}&status=in.(draft,active,ended)&listing_config=not.is.null` +
          `&select=sku,title,listing_config,status,approved_at,ebay_listing_id,updated_at&order=updated_at.desc&limit=100`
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
  brandOf,
  variationBrand,
  isHandGrouped,
  variationOptionProblems,
  prepareDraft,
  validatePublish,
  saveDraft,
  loadDraft,
  listDrafts,
  deleteDraft,
  defaultBuying,
  createDraftsDb,
};
