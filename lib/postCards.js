// lib/postCards.js
// Pure logic for the approval card: one item, every selling site, one honest state per site.
//   ready      connected and the item fits: safe to include in "Post to all ready sites"
//   fix        the item itself is missing something this site needs (the card says what)
//   needs_you  the account is not connected or reports an error: only Josh can fix it in that site's own page
//   manual     no direct posting integration: use the copy-and-paste package
// Nothing here calls the network, so it is unit tested without Supabase (scripts/test-post-cards.js).

// id = the platform id MultiPlatformPoster / post-to-platforms understands (null = no direct integration).
// accountNames = marketplace_accounts.marketplace values that mean this site.
const SITES = [
  { id: "ebay", label: "eBay", poster: "ebay", accountNames: ["ebay"], titleMax: 80 },
  { id: "facebook", label: "Facebook Shop", poster: "facebook", accountNames: ["facebook", "facebook_marketplace"], titleMax: 150 },
  { id: "instagram", label: "Instagram", poster: "instagram", accountNames: ["instagram", "instagram_shop"], titleMax: 150, needsPhoto: true },
  { id: "etsy", label: "Etsy", poster: "etsy", accountNames: ["etsy"], titleMax: 140 },
  { id: "bonanza", label: "Bonanza", poster: "bonanza", accountNames: ["bonanza"], titleMax: 80 },
  { id: "tiktok", label: "TikTok Shop", poster: "tiktok", accountNames: ["tiktok", "tiktok-shop", "tiktok_shop"], titleMax: 255, needsPhoto: true },
  { id: "amazon", label: "Amazon", poster: "amazon", accountNames: ["amazon"], titleMax: 200 },
  { id: "woocommerce", label: "WooCommerce", poster: "woocommerce", accountNames: ["woocommerce"], titleMax: 200 },
  { id: "whatnot", label: "Whatnot", poster: null, accountNames: ["whatnot"], titleMax: 150 },
];

const OK_STATUSES = new Set(["connected", "active", "ok"]);

function accountFor(site, accounts) {
  const list = Array.isArray(accounts) ? accounts : [];
  return list.find((a) => site.accountNames.includes(String(a.marketplace || "").toLowerCase())) || null;
}

// Item types Josh sells. A type is spotted from the words in the title and description; each type lists the
// details a buyer needs, and each detail is found by a pattern in the same text. A missing detail blocks posting.
const ITEM_TYPES = [
  {
    id: "jeans",
    label: "Jeans",
    match: /\b(jeans?|denim|true religion)\b/i,
    details: [
      { name: "waist size", test: /\b(waist|w\s?\d{2}|size\s?\d{2}|\d{2}\s?x\s?\d{2}|\b(2[4-9]|3\d|4\d)\b)/i },
      { name: "inseam length", test: /\b(inseam|l\s?\d{2}|\d{2}\s?x\s?\d{2}|length)\b/i },
      { name: "wash or color", test: /\b(wash|dark|light|medium|indigo|black|blue|white|grey|gray|distressed|faded|rinse|color)\b/i },
    ],
  },
  {
    id: "transformers",
    label: "Transformers",
    match: /\b(transformers?|optimus|megatron|bumblebee|autobots?|decepticons?|beast wars|g1|generation (1|one))\b/i,
    details: [
      { name: "character or line", test: /\b(g1|generation|beast wars|masterpiece|energon|armada|cybertron|prime|rescue bots|studio series|legacy|titans? return|robots in disguise|rid|optimus|megatron|bumblebee|starscream|soundwave|grimlock|jazz|ironhide|ratchet|shockwave|prowl)\b/i },
      { name: "complete or missing parts", test: /\b(complete|incomplete|missing|all (parts|accessories|weapons)|weapons?|accessories)\b/i },
      { name: "box or loose", test: /\b(box|boxed|mib|moc|sealed|loose|no box|with box)\b/i },
    ],
  },
];

function itemText(item) {
  return `${(item && item.title) || ""} ${(item && item.description) || ""}`;
}

/** Which known type the item is, or null. */
function detectType(item) {
  return ITEM_TYPES.find((t) => t.match.test(itemText(item))) || null;
}

/** Details this item type needs that the text does not mention yet. */
function missingDetails(item) {
  const type = detectType(item);
  if (!type) return { type: null, missing: [] };
  const text = itemText(item);
  return { type: type.label, missing: type.details.filter((d) => !d.test.test(text)).map((d) => d.name) };
}

/** Problems with the item that block every site. */
function itemProblems(item) {
  const out = [];
  if (!item || !String(item.title || "").trim()) out.push("add a title");
  if (!(Number(item && item.price) > 0)) out.push("set a price above $0");
  const { type, missing } = missingDetails(item);
  if (type && missing.length) out.push(`add ${missing.join(", ")} to the title or description (${type})`);
  return out;
}

/** One site's state for one item. */
function siteState(site, item, accounts) {
  const price = Number(item && item.price);
  if (!String(item && item.title || "").trim()) return { id: site.id, label: site.label, state: "fix", reason: "add a title" };
  if (!(price > 0)) return { id: site.id, label: site.label, state: "fix", reason: "set a price above $0" };
  const { type, missing } = missingDetails(item);
  if (type && missing.length) return { id: site.id, label: site.label, state: "fix", reason: `add ${missing.join(", ")} (${type})` };
  if (site.needsPhoto && !(item && item.image_url)) return { id: site.id, label: site.label, state: "fix", reason: "add a photo" };
  if (String(item.title).trim().length > site.titleMax) {
    return { id: site.id, label: site.label, state: "fix", reason: `title is over ${site.titleMax} characters`, trimTo: site.titleMax };
  }
  if (!site.poster) return { id: site.id, label: site.label, state: "manual", reason: "no direct posting yet, use the copy-and-paste package" };
  const acct = accountFor(site, accounts);
  if (!acct) return { id: site.id, label: site.label, state: "needs_you", reason: "not connected, connect it on the Channels page" };
  if (!OK_STATUSES.has(String(acct.status || "").toLowerCase())) {
    return { id: site.id, label: site.label, state: "needs_you", reason: acct.last_error ? String(acct.last_error).slice(0, 120) : `account status is ${acct.status || "unknown"}` };
  }
  return { id: site.id, label: site.label, state: "ready", reason: "" };
}

/** The whole card: item summary plus every site's state, and the platform ids that "post to all ready" would send. */
function buildCard(item, accounts) {
  const sites = SITES.map((s) => siteState(s, item, accounts));
  const readyPlatforms = sites.filter((s) => s.state === "ready").map((s) => SITES.find((x) => x.id === s.id).poster);
  return {
    sku: item && item.sku,
    title: item && item.title,
    price: Number(item && item.price) || 0,
    problems: itemProblems(item),
    sites,
    readyPlatforms,
    counts: sites.reduce((c, s) => ({ ...c, [s.state]: (c[s.state] || 0) + 1 }), {}),
  };
}

/** Shorten a title to a site's limit at a word boundary (never mid-word). */
function trimTitle(title, max) {
  const t = String(title || "").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return (at > max * 0.6 ? cut.slice(0, at) : cut).trim();
}

module.exports = { SITES, ITEM_TYPES, buildCard, siteState, trimTitle, itemProblems, detectType, missingDetails };
