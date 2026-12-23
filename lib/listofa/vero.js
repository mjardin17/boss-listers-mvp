// lib/listofa/vero.js
// Listofa's VeRO checker (src/components/VeroCheckerTool.tsx, server.ts /api/gemini/vero-check). VeRO is eBay's program that lets
// brand owners pull listings. Free path: a list of brands and words that are well known to be pulled, the "compatible with" rule
// and safe wording. It is a screen, not legal advice, and a brand NOT on the list is "unknown", never "safe".
// buildVeroPrompt / normalizeVeroAnswer let the existing AI step add a second opinion.

// Brands Listofa's prompt names plus other widely reported enforcers. Words are lowercase.
const HIGH_RISK_BRANDS = [
  "otterbox", "rolex", "disney", "bose", "apple", "tiffany", "beachbody", "velcro", "onesie", "popsockets", "lego", "beats",
  "dr dre", "chanel", "harley davidson", "nike", "adidas", "gucci", "louis vuitton", "prada", "burberry", "cartier", "omega",
  "pokemon", "nintendo", "marvel", "star wars", "hello kitty", "yeti", "stanley", "lululemon", "patagonia", "north face",
  "ray ban", "oakley", "fitbit", "garmin", "gopro", "dyson", "sony", "playstation", "xbox", "nerf", "hasbro", "mattel",
];
// Brand words used as ordinary words: swap for the generic term.
const GENERIC_SWAPS = { velcro: "hook and loop", onesie: "baby bodysuit", kleenex: "facial tissue", "q tip": "cotton swab", "band aid": "adhesive bandage", jacuzzi: "whirlpool tub", xerox: "photocopy", frisbee: "flying disc", "crock pot": "slow cooker", sharpie: "permanent marker", tupperware: "food storage container" };
const COMPAT = /\b(compatible with|fits|for use with|replacement for|works with|case for|cover for)\b/i;
const BAD_WORDS = ["replica", "inspired by", "knockoff", "knock off", "dupe", "copy of", "fake", "counterfeit", "authentic copy", "oem style", "bootleg", "unauthorized", "unbranded version of"];
const RISK_ORDER = ["Safe", "Unknown brand", "Moderate Risk", "High VeRO Risk", "Prohibited"];

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const hasWord = (text, w) => new RegExp(`(^| )${w.replace(/ /g, " ")}( |$)`).test(norm(text));

/** The counterfeit / knock-off words in this text, e.g. ["replica"]. */
const bannedWords = (text) => BAD_WORDS.filter((w) => hasWord(text, w));

function checkVero({ brandOrTerm = "", title = "" } = {}) {
  const text = `${brandOrTerm} ${title}`;
  const brands = HIGH_RISK_BRANDS.filter((b) => hasWord(text, b));
  const swaps = Object.keys(GENERIC_SWAPS).filter((w) => hasWord(text, w));
  const bad = bannedWords(text);
  const compat = COMPAT.test(title);
  const reasons = [], advice = [], safeAlternatives = [];
  let level = brands.length || swaps.length ? "Moderate Risk" : (norm(brandOrTerm) ? "Unknown brand" : "Safe");
  if (brands.length) {
    reasons.push(`${brands.join(", ")} ${brands.length > 1 ? "are" : "is"} a brand reported to enforce VeRO on eBay.`);
    if (!compat) { level = "High VeRO Risk"; advice.push("Sell only genuine, authentic items from that brand. Use the brand name only to say what the item is, never to describe a different item."); }
    else advice.push("The title uses 'compatible with / fits' wording, which is the accepted way to name a brand for an accessory. Make sure the item itself is unbranded.");
  }
  for (const w of swaps) { reasons.push(`"${w}" is a brand name people use as a generic word.`); safeAlternatives.push(`Use "${GENERIC_SWAPS[w]}" instead of "${w}".`); }
  if (bad.length) { level = "Prohibited"; reasons.push(`Words that signal counterfeit or knock-off goods: ${bad.join(", ")}.`); advice.push("Remove these words. eBay removes listings and can suspend accounts for them."); }
  if (brands.length && !compat && /\b(case|cover|charger|cable|band|strap|holder|stand)\b/i.test(title)) safeAlternatives.push('Write "Fits [brand] [model]" or "Compatible with [brand]" for accessories.');
  if (level === "Unknown brand") advice.push("This brand is not on the built-in list, so it is not confirmed safe. Search it on eBay's VeRO page (ebay.com/help/policies/listing-policies/verified-rights-owner-program) before listing.");
  if (level === "Safe") advice.push("No brand or risky words found in what you gave. Add the brand to check it.");
  return { brandOrTerm: String(brandOrTerm).trim(), riskLevel: level, isEnforcedByEbay: brands.length > 0 ? true : null,
    reason: reasons.join(" ") || "Nothing on the built-in list matched.", prohibitedWords: [...bad, ...(compat ? [] : brands)],
    safeAlternatives, policyAdvice: advice.join(" "), provenance: "built_in_screen_not_legal_advice" };
}

function buildVeroPrompt({ brandOrTerm = "", title = "" } = {}) {
  return `You are an expert eBay VeRO (Verified Rights Owner) Program and intellectual property analyst.
Analyze these keywords for eBay listing safety:
- Brand or Term: "${String(brandOrTerm).slice(0, 120)}"
- Listing Title: "${String(title).slice(0, 200)}"
Evaluate whether this brand actively enforces VeRO on eBay or whether there are trademark pitfalls (a brand name used for a compatible item without "Compatible with", generic trademarked words like Velcro or Onesie, image copyright risk, grey-market warranty limits). If you do not know the brand, say so; never call an unknown brand safe.
Return one strictly valid JSON object: {"brandOrTerm": string, "riskLevel": "Safe" | "Moderate Risk" | "High VeRO Risk" | "Prohibited", "isEnforcedByEbay": boolean, "reason": string, "prohibitedWords": string[], "safeAlternatives": string[], "policyAdvice": string}`;
}

// Merge an AI answer into the built-in screen: the screen's level can only be raised by the AI, never lowered.
function mergeVero(screen, ai) {
  if (!ai || typeof ai !== "object") return screen;
  const level = RISK_ORDER.includes(ai.riskLevel) ? ai.riskLevel : screen.riskLevel;
  const hi = RISK_ORDER.indexOf(level) > RISK_ORDER.indexOf(screen.riskLevel) ? level : screen.riskLevel;
  const arr = (v) => (Array.isArray(v) ? v.map(String).slice(0, 12) : []);
  return { ...screen, riskLevel: hi, reason: [screen.reason, String(ai.reason || "").slice(0, 400)].filter(Boolean).join(" AI: "),
    prohibitedWords: [...new Set([...screen.prohibitedWords, ...arr(ai.prohibitedWords)])], safeAlternatives: [...new Set([...screen.safeAlternatives, ...arr(ai.safeAlternatives)])],
    policyAdvice: [screen.policyAdvice, String(ai.policyAdvice || "").slice(0, 400)].filter(Boolean).join(" "), provenance: "built_in_screen_plus_estimated_inferred_ai" };
}

module.exports = { checkVero, bannedWords, buildVeroPrompt, mergeVero, HIGH_RISK_BRANDS, RISK_ORDER };
