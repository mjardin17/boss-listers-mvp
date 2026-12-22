const path = require("path");
const { hasAny, hasAll, norm } = require("./match");

const DATA = path.join(__dirname, "..", "policy-cache", "ebay-policies.json");
let cache;
function loadPolicies() {
  if (!cache) cache = require("../policy-cache/ebay-policies.json");
  return cache;
}

function hitRule(rule, text) {
  const t = norm(text);
  if (!t) return false;
  if (rule.regex) {
    const re = new RegExp(rule.regex, "i");
    if (!re.test(t)) return false;
    if (rule.skipIfLookalikeWordIsGeneric) return true; // lookalike module will refine; policy regex is a first pass
  }
  if (rule.all && !hasAll(t, rule.all)) return false;
  if (rule.any && !hasAny(t, rule.any).length) return false;
  if (rule.allGroups) {
    if (!rule.allGroups.every((group) => hasAny(t, group).length)) return false;
  }
  // A rule with only regex already returned. A rule must have at least one matcher.
  return Boolean(rule.regex || rule.any || rule.all || rule.allGroups);
}

function matchPolicies(text) {
  const data = loadPolicies();
  const hits = [];
  for (const rule of data.rules) {
    if (!hitRule(rule, text)) continue;
    hits.push({
      id: rule.id,
      verdict: rule.verdict,
      title: rule.title,
      reason: rule.reason,
      proofNeeded: rule.proofNeeded || null,
      sourceUrl: rule.sourceUrl,
      sourceId: rule.sourceId,
      fetchedAt: rule.fetchedAt,
    });
  }
  return hits;
}

module.exports = { loadPolicies, matchPolicies, hitRule };
