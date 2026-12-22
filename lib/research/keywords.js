// lib/research/keywords.js
// Turns an Amazon product title into a short, generic search phrase for sourcing, and checks that a sourcing hit is really
// the same kind of product. Plain words only; no AI, no network.
const STOP = new Set(["the", "a", "an", "and", "or", "for", "with", "of", "in", "on", "to", "by", "from", "set", "pack", "pcs", "piece", "pieces", "count", "kids", "teens", "adults", "men", "women", "boys", "girls", "gift", "gifts", "new", "official", "usa", "premium", "upgraded", "pro", "max", "plus", "portable", "durable"]);
// First words that are product words, not a brand (so we keep them when we drop a leading brand).
const GENERIC_FIRST = new Set(["led", "usb", "wireless", "bluetooth", "electric", "digital", "smart", "mini", "magnetic", "silicone", "stainless", "steel", "cordless", "rechargeable", "folding", "adjustable", "waterproof", "heated", "automatic", "dog", "cat", "pet", "baby", "kitchen", "car", "phone", "laptop", "desk", "garden", "camping", "yoga", "fidget", "sensory", "stress", "slime", "squishy", "glow", "string", "fairy", "led", "lights", "light", "water", "bottle", "cup", "bag", "backpack", "hat", "gloves", "socks", "shoes", "tool", "tools", "drill", "knife", "pillow", "blanket", "candle", "mug", "lamp", "fan", "heater", "tape", "cable", "charger", "case", "cover", "holder", "stand", "rack", "organizer", "storage", "drawer", "shelf", "mat", "rug", "toy", "toys", "game", "puzzle", "building", "blocks", "action", "figure", "plush", "doll"]);

const tokens = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
const singular = (w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

// Amazon titles start with the brand. A brand can not be known for sure, so leading capitalised words are dropped only when
// they are not product words and at least 3 words remain. The result is a guess the caller must show as a guess.
function genericQuery(title, { maxWords = 5 } = {}) {
  const first = String(title || "").split(/\s[|–—]\s|\||,|\s-\s|\(/)[0];
  let words = first.replace(/[^A-Za-z0-9&' /+-]+/g, " ").split(/\s+/).filter(Boolean);
  const isBrandish = (w) => /^[A-Z][A-Za-z0-9]*$/.test(w) && !GENERIC_FIRST.has(w.toLowerCase()) && !/^(LED|USB|RGB)$/.test(w);
  const brandWords = [];
  // Drop leading brandish words while at least 3 words remain after them.
  while (brandWords.length < 2 && words.length > 3 && isBrandish(words[0])) { brandWords.push(words.shift()); }
  const kept = words.map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "")).filter((w) => w && !STOP.has(w) && !/^\d+(ft|in|oz|pack|pcs|ct|lb)?$/.test(w));
  return { query: kept.slice(0, maxWords).join(" "), brandWords: brandWords.map((w) => w.toLowerCase()) };
}

// A sourcing hit counts as the same product when it carries at least 75% of the query's words (and at least 2).
function sharesWords(query, candidateTitle, minShare = 0.75) {
  const q = new Set(tokens(query).filter((w) => !STOP.has(w)).map(singular));
  if (q.size < 2) return false;
  const c = new Set(tokens(candidateTitle).map(singular));
  let n = 0;
  for (const w of q) if (c.has(w)) n++;
  return n >= Math.max(2, Math.ceil(q.size * minShare));
}

// Parts and add-ons (a case for the console, a replacement blade) are not the product itself.
const ACCESSORY = /\b(case|cover|skin|protector|protective|sticker|decal|replacement|refill|spare part|holder for|strap|compatible|fits|for (?:the )?[a-z0-9]+ (?:console|game system|phone|iphone|ipad|switch|ps5|xbox))\b/i;
function looksLikeAccessory(hitTitle, amazonTitle) {
  return ACCESSORY.test(hitTitle) && !ACCESSORY.test(amazonTitle);
}

module.exports = { genericQuery, sharesWords, looksLikeAccessory, tokens, STOP };
