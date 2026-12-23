// lib/whereToPost/warmup.js
// Join-first flow. Joshua has not joined any community yet (2026-12-22), so
// the recommender's first screen for a new user is "start here: join these
// 3", not a list of post targets. A new account has to build trust before
// promoting: each destination gets a warm-up checklist. He joins himself and
// taps "I joined" — nothing here joins or posts automatically.

const { classifyDestination, TARGET_LABEL } = require("./rules");

/** Platforms that are communities you must join (vs. your own accounts). */
const COMMUNITY_PLATFORMS = new Set(["facebook", "reddit", "discord", "tiktok_community", "other"]);

/** Does this destination require a membership before it is a post target? */
function needsMembership(dest) {
  if (!dest) return false;
  if (dest.needsJoin === false) return false;
  return COMMUNITY_PLATFORMS.has(String(dest.platform || "").toLowerCase());
}

/** The warm-up checklist shown for one destination before promoting there. */
function warmupSteps(dest, { now = new Date() } = {}) {
  const url = dest?.url || "";
  const steps = [
    { id: "read_rules", text: `Read the group rules (open the group, find the rules/sidebar). Recorded rule: ${classifyDestination(dest).sentence}`, done: false },
    { id: "comment_days", text: "Comment helpfully for a few days — answer questions, no links, no selling.", done: false, days: 3 },
    { id: "collection_photo", text: "Post a non-promotional collection photo first (your own photo, no price, no link).", done: false },
    { id: "sale_thread", text: "Only then use the For Sale thread / sale day, following the recorded rule exactly.", done: false },
  ];
  if (url) steps[0].openUrl = url;
  steps[1].earliestAt = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString();
  return steps;
}

/**
 * The JOIN FIRST list for one product type: destinations worth joining
 * (not joined yet, rules not "no"), ranked — verified seed first, then
 * finder candidates. Top 3 per the spec ("join these 3 per product type").
 */
function joinFirstPlan({ productType, destinations = [], finderCandidates = [], limit = 3 } = {}) {
  const matches = (d) => {
    const types = Array.isArray(d.product_types) ? d.product_types : [];
    return types.length === 0 || types.includes(productType);
  };
  const worthJoining = (d) => {
    if (d.joined) return false;
    if (!needsMembership(d)) return false; // own accounts are not join targets
    const cls = classifyDestination(d);
    return cls.postTarget !== "no"; // no point joining a group that forbids selling
  };

  const fromRegistry = destinations
    .filter((d) => matches(d) && worthJoining(d))
    .map((d) => ({
      id: d.id,
      platform: d.platform,
      name: d.name,
      url: d.url,
      why: d.audience_note || "Fits this product type.",
      rules: classifyDestination(d).sentence,
      label: TARGET_LABEL[classifyDestination(d).postTarget],
      source: d.source || "registry",
      warmup: warmupSteps(d),
      fromFinder: false,
    }));

  const fromFinder = (finderCandidates || [])
    .filter((c) => !c.joined && c.postTarget !== "no")
    .map((c) => ({
      id: c.id || c.url,
      platform: c.platform,
      name: c.name,
      url: c.url,
      why: c.why || "",
      rules: c.rulesSentence || "Check the group rules first.",
      label: c.label || "check the group rules first",
      source: c.source || "finder",
      warmup: warmupSteps({ url: c.url, rules_note: c.rulesSentence }),
      fromFinder: true,
    }));

  const seen = new Set();
  const merged = [];
  for (const row of [...fromRegistry, ...fromFinder]) {
    const key = String(row.url || row.name).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(row);
    if (merged.length >= limit) break;
  }
  return merged;
}

/**
 * Is this a "start here" (join-first) user? True when Joshua has joined no
 * community destination yet for any product type — the correction says he
 * has joined nothing, so a fresh registry must open on the join screen.
 */
function isJoinFirstUser(destinations = []) {
  const communities = destinations.filter(needsMembership);
  if (communities.length === 0) return true;
  return !communities.some((d) => d.joined === true);
}

module.exports = {
  COMMUNITY_PLATFORMS,
  needsMembership,
  warmupSteps,
  joinFirstPlan,
  isJoinFirstUser,
};
