// lib/channels/optionGroup.js
// The shared honesty check for posting a group/variation listing to ANY site:
// option rows exist, prices and counts are real, and — the oversell block —
// never list more units of an option than the stock actually on hand
// (item.existing_quantity is the live database count the route looked up).
//
// This is NOT a posting system. Connectors post (EbayConnector.createGroupListing,
// EtsyConnector.createGroupListing, …); this only says whether a payload may go.
const { money } = require("./ebayGroupListing");

/**
 * @param {object} group {mode:"choices"|"lot", items:[{sku,title,price,quantity,image_url,existing_quantity}], lot_price?, parent_sku?}
 * @param {{site?: string, maxOptions?: number, optionNameMax?: number, titleMax?: number}} [opts]
 * @returns {{ok: boolean, errors: string[], items: object[], mode: string}}
 */
function validateOptionGroup(group, opts = {}) {
  const { site = "this site", maxOptions = Infinity, optionNameMax = 64, titleMax = Infinity } = opts;
  const errors = [];
  const g = group || {};
  const mode = g.mode;
  if (mode !== "choices" && mode !== "lot") errors.push('mode must be "choices" or "lot"');

  const title = String(g.title || "").trim();
  if (!title) errors.push("title is required");
  else if (title.length > titleMax) errors.push(`title is ${title.length} chars; ${site} allows ${titleMax}`);

  const raw = Array.isArray(g.items) ? g.items : [];
  if (mode === "choices" && raw.length < 2) errors.push("a group listing needs at least 2 items");
  if (!raw.length) errors.push("a group listing needs at least 1 item");
  if (raw.length > maxOptions) {
    errors.push(`${site} allows at most ${maxOptions} options in one listing; this group has ${raw.length}`);
  }

  const seen = new Set();
  const items = [];
  raw.forEach((it, i) => {
    const where = `option ${i + 1}`;
    const sku = String((it && it.sku) || "").trim();
    if (!sku) {
      errors.push(`${where}: missing SKU`);
      return;
    }
    if (seen.has(sku)) {
      errors.push(`${where}: duplicate SKU ${sku}`);
      return;
    }
    seen.add(sku);

    const name = String((it && it.title) || "").trim();
    if (!name) errors.push(`${where}: needs a name`);
    else if (name.length > optionNameMax) {
      errors.push(`${where}: name is ${name.length} chars; ${site} allows ${optionNameMax}`);
    }

    const quantity = Number(it && it.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      errors.push(`${where} (${sku}): quantity must be a whole number of 1 or more`);
    }

    // The oversell block: the database count is the truth, everywhere.
    const stock = it && it.existing_quantity != null ? Number(it.existing_quantity) : null;
    if (stock != null) {
      if (!Number.isInteger(stock) || stock < 1) {
        errors.push(`${where} (${sku}): out of stock (${it.existing_quantity})`);
      } else if (quantity > stock) {
        errors.push(`${where} (${sku}): only ${stock} in stock, cannot list ${quantity}`);
      }
    }

    let price = null;
    if (mode === "choices") {
      price = money(it && it.price);
      if (price == null || !(Number(price) > 0)) {
        errors.push(`${where} (${sku}): a price greater than 0 is required`);
      }
    }

    items.push({
      ...it,
      sku,
      title: name,
      quantity,
      price: price != null ? Number(price) : it && it.price != null ? Number(it.price) : null,
      image_url: String((it && it.image_url) || "").trim(),
    });
  });

  if (mode === "lot") {
    const lotPrice = money(g.lot_price);
    if (lotPrice == null || !(Number(lotPrice) > 0)) errors.push("a lot needs a lot_price greater than 0");
    if (!items.length) errors.push("a lot needs at least one item");
  }

  return { ok: errors.length === 0, errors, items, mode };
}

/** Every option image that is a real https URL, de-duplicated, at most `max`. */
function groupImages(items, max = 10) {
  const out = [];
  const seen = new Set();
  for (const it of items || []) {
    const url = String(it.image_url || "").trim();
    if (/^https:\/\//.test(url) && !seen.has(url)) {
      seen.add(url);
      out.push(url);
      if (out.length >= max) break;
    }
  }
  return out;
}

module.exports = { validateOptionGroup, groupImages };
