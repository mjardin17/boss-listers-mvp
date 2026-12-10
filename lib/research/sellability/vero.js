// Official eBay VeRO participant profile matches, plus Listofa's existing VeRO screen.
const path = require("path");
const { hasPhrase, norm } = require("./match");
const { checkVero } = require("../../listofa/vero");

const DATA = path.join(__dirname, "..", "policy-cache", "vero-profiles.json");

let cache;
function loadProfiles() {
  if (!cache) cache = require("../policy-cache/vero-profiles.json");
  return cache;
}

function findOfficialProfiles(text) {
  const t = norm(text);
  if (!t) return [];
  const hits = [];
  for (const p of loadProfiles().profiles) {
    const forms = p.match || [p.name];
    // Longest form first so "Horizon Hobby" wins over a short form if one existed.
    const matched = forms.filter((f) => hasPhrase(t, f));
    if (matched.length) hits.push({ name: p.name, profileUrl: p.profileUrl, matched: matched[0] });
  }
  return hits;
}

function officialDisclaimer() {
  const d = loadProfiles();
  return { sourceUrl: d.sourceUrl, sourceTitle: d.sourceTitle, fetchedAt: d.fetchedAt, disclaimer: d.disclaimer };
}

function listofaScreen({ title, brand }) {
  return checkVero({ title, brandOrTerm: brand || "" });
}

module.exports = { loadProfiles, findOfficialProfiles, officialDisclaimer, listofaScreen };
