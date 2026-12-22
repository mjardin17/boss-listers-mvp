// Look-alike / brand-implication flags. Counterfeit policy: "dupe" or "inspired-by [Brand]" wording
// that implies a brand connection is not allowed. Sourcing a plain copy of a branded product is risky
// even if the listing drops the brand name.
const { hasPhrase, norm } = require("./match");

const STYLE_RE = /\b([A-Za-z0-9][A-Za-z0-9&'.-]{1,40})[\s-]+(style|inspired|dupe|replica)\b|\b(inspired|dupe|replica)[\s-]+(by|of)?[\s-]*([A-Za-z0-9][A-Za-z0-9&'.-]{1,40})\b/i;
const GENERIC_LEFT = new Set(["this", "that", "new", "old", "our", "your", "the", "a", "an", "its", "free", "best", "same", "similar", "classic", "modern", "unique", "multi", "mini", "pro", "super"]);

function styleWording(text) {
  const t = norm(text);
  if (!t) return null;
  const m = t.match(STYLE_RE);
  if (!m) return null;
  const brand = (m[1] || m[5] || "").replace(/[.'-]+$/g, "");
  if (!brand || GENERIC_LEFT.has(brand.toLowerCase())) return null;
  return { brand, phrase: m[0] };
}

function lookalikeSourcing({ title, brandWords, lane, searchPhrase, draftTitle }) {
  const words = (brandWords || []).filter(Boolean);
  const sourced = lane === "source-cheap" && words.length > 0;
  const style = styleWording([title, searchPhrase, draftTitle].filter(Boolean).join(" | "));
  return { sourced, style, brandWords: words };
}

function usesBrand(text, brandOrWords) {
  const words = Array.isArray(brandOrWords) ? brandOrWords : [brandOrWords];
  const t = norm(text);
  return words.some((w) => w && hasPhrase(t, w));
}

module.exports = { styleWording, lookalikeSourcing, usesBrand, STYLE_RE };
