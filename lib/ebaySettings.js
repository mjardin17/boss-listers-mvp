// lib/ebaySettings.js
// The seller's own eBay choices, saved once: today only which shipping policy drafts use.
// A small JSON file in the git-ignored data folder, one entry per account.
const fs = require("node:fs");
const path = require("node:path");

const filePath = () => process.env.EBAY_SETTINGS_FILE || path.join(process.cwd(), "data", "ebay-settings.json");

// A damaged file throws: quietly falling back to eBay's default would ignore the seller's choice.
function readAll() {
  let text;
  try {
    text = fs.readFileSync(filePath(), "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw new Error("your saved shipping choice could not be opened");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("your saved shipping choice could not be read");
  }
}

/** The saved shipping policy id, or null when none was picked. */
function savedShippingPolicyId(tenantId) {
  return readAll()[tenantId]?.shippingPolicyId || null;
}

function saveShippingPolicyId(tenantId, shippingPolicyId) {
  const all = readAll();
  const file = filePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written beside the file, then swapped in, so a crash can't leave half a file.
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...all, [tenantId]: { ...all[tenantId], shippingPolicyId } }, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

module.exports = { savedShippingPolicyId, saveShippingPolicyId };
