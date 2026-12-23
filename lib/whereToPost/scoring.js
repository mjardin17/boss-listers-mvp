// lib/whereToPost/scoring.js
// Score each finder candidate against the item: relevance, size, activity,
// whether selling is allowed, rule strictness and language/US fit. Every
// number shown is a real number from the source — a missing number is
// "unknown" and earns no points; nothing is ever invented.

const SELLING_POINTS = { yes: 10, thread_only: 6, unknown: 3, no: 0 };

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

function keywordHits(keywords, text) {
  const t = norm(text);
  const hits = [];
  for (const kw of keywords || []) {
    const k = norm(kw);
    if (k && t.includes(k)) hits.push(kw);
  }
  return hits;
}

function sizePoints(subscribers) {
  if (subscribers === null || subscribers === undefined || !Number.isFinite(Number(subscribers))) return null;
  const n = Number(subscribers);
  if (n >= 100000) return 15;
  if (n >= 10000) return 12;
  if (n >= 1000) return 9;
  if (n >= 100) return 5;
  return 2;
}

function activityPoints(postsPerDay) {
  if (postsPerDay === null || postsPerDay === undefined || !Number.isFinite(Number(postsPerDay))) return null;
  const n = Number(postsPerDay);
  if (n >= 10) return 10;
  if (n >= 3) return 7;
  if (n >= 1) return 4;
  return 1; // exists but quiet
}

/**
 * @param {object} c candidate
 * @param {string[]} c.name            candidate name (subreddit/group/channel)
 * @param {string} [c.description]
 * @param {string[]} [c.keywords]      item keywords to match
 * @param {number|null} [c.subscribers] real subscriber/member count or null
 * @param {number|null} [c.postsPerDay] real activity figure or null
 * @param {"yes"|"thread_only"|"no"|"unknown"} [c.selling]
 * @param {string|null} [c.language]   e.g. "en", "en-US"
 * @param {number|null} [c.rulesCount] number of rules if read
 * @returns {{score:number, evidence:Array<{label:string,value:string,points:number}>, unknowns:string[]}}
 */
function scoreCandidate(c = {}) {
  const keywords = Array.isArray(c.keywords) ? c.keywords : [];
  const evidence = [];
  const unknowns = [];
  let score = 0;

  // Relevance (0-60): keywords in the name, then in the description.
  const nameHits = keywordHits(keywords, c.name);
  const namePoints = Math.min(40, nameHits.length * 12);
  score += namePoints;
  evidence.push({
    label: "keyword in name",
    value: nameHits.length ? nameHits.join(", ") : "no item keyword in the name",
    points: namePoints,
  });
  const descHits = keywordHits(keywords, c.description);
  const descPoints = Math.min(20, descHits.length * 6);
  score += descPoints;
  if (descPoints > 0) evidence.push({ label: "keyword in description", value: descHits.join(", "), points: descPoints });

  // Size (0-15): real count or unknown.
  const sp = sizePoints(c.subscribers);
  if (sp === null) {
    unknowns.push("subscribers");
    evidence.push({ label: "size", value: "unknown", points: 0 });
  } else {
    score += sp;
    evidence.push({ label: "size", value: `${Number(c.subscribers).toLocaleString("en-US")} subscribers/members`, points: sp });
  }

  // Activity (0-10): real posts/day or unknown.
  const ap = activityPoints(c.postsPerDay);
  if (ap === null) {
    unknowns.push("activity");
    evidence.push({ label: "activity", value: "unknown", points: 0 });
  } else {
    score += ap;
    evidence.push({ label: "activity", value: `${Number(c.postsPerDay)} posts/day`, points: ap });
  }

  // Selling allowed (0-10) with the rule quote when we have one.
  const selling = SELLING_POINTS[c.selling] !== undefined ? c.selling : "unknown";
  score += SELLING_POINTS[selling];
  evidence.push({
    label: "selling",
    value:
      selling === "unknown"
        ? "unknown — check the group rules first"
        : selling === "thread_only"
          ? "sale thread only"
          : selling === "yes"
            ? `allowed${c.rulesQuote ? ` (${c.rulesQuote})` : ""}`
            : "not allowed",
    points: SELLING_POINTS[selling],
  });

  // Language / US fit (0-5).
  const lang = String(c.language || "").toLowerCase();
  if (!lang) {
    unknowns.push("language");
    evidence.push({ label: "language/US fit", value: "unknown", points: 0 });
  } else if (lang.startsWith("en")) {
    score += 5;
    evidence.push({ label: "language/US fit", value: c.language, points: 5 });
  } else {
    evidence.push({ label: "language/US fit", value: c.language, points: 0 });
  }

  // Rule strictness (0 to -3): many rules = stricter house. Unknown → no change.
  if (Number.isFinite(c.rulesCount)) {
    if (c.rulesCount >= 10) {
      score -= 3;
      evidence.push({ label: "rule strictness", value: `${c.rulesCount} rules — strict`, points: -3 });
    } else {
      evidence.push({ label: "rule strictness", value: `${c.rulesCount} rules`, points: 0 });
    }
  }

  score = Math.max(0, Math.min(100, score));
  return { score, evidence, unknowns };
}

module.exports = { scoreCandidate, sizePoints, activityPoints, keywordHits, SELLING_POINTS };
