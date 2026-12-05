// Phrase matching for the sellability checker. Hyphens and spaces are treated as the same.
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function phraseRe(phrase) {
  const inner = escapeRe(String(phrase).trim()).replace(/\\[ -]/g, "[\\s-]+");
  return new RegExp(`(^|[^A-Za-z0-9])${inner}([^A-Za-z0-9]|$)`, "i");
}
function hasPhrase(text, phrase) {
  if (!text || !phrase) return false;
  return phraseRe(phrase).test(String(text));
}
function hasAny(text, phrases) {
  return (phrases || []).filter((p) => hasPhrase(text, p));
}
function hasAll(text, phrases) {
  return (phrases || []).every((p) => hasPhrase(text, p));
}
function norm(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}
module.exports = { escapeRe, phraseRe, hasPhrase, hasAny, hasAll, norm };
