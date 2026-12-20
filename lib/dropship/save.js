// lib/dropship/save.js
// Saves a dropship draft through the existing stock insert. If the supplier
// columns are not in the database yet, the draft is still saved and the
// supplier facts stay in the description. The sell price is never written.

const { insertStockItem } = require("../supabaseInventory");
const { legacyDraftRow } = require("./draft");

function missingColumn(err) {
  return err && (err.pgCode === "42703" || err.pgCode === "PGRST204");
}

async function saveDropshipDraft(row, insert = insertStockItem) {
  try {
    return { saved: await insert(row), migrationRequired: false };
  } catch (err) {
    if (!missingColumn(err)) throw err;
  }
  const legacy = legacyDraftRow(row);
  try {
    return { saved: await insert(legacy), migrationRequired: true };
  } catch (err) {
    if (!missingColumn(err)) throw err;
    delete legacy.cost;
    delete legacy.image_urls;
    return { saved: await insert(legacy), migrationRequired: true };
  }
}

module.exports = { saveDropshipDraft, missingColumn };
