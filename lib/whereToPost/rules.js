// lib/whereToPost/rules.js
// Rules-first: classify a destination's selling rules from its pasted rules
// text (or the structured seed fields), then filter so a post type the rules
// forbid is NEVER recommended. When the rules text does not say, the answer
// is "check the group rules first" — never a guess.

const { sellingScope } = require("./seed");

/** One-sentence rule display for a destination. */
function rulesSentence(dest) {
  const note = String(dest?.rules_note || "").trim();
  if (note) return note;
  if (dest?.allows_selling === "unknown") return "Rules unknown — check the group rules first.";
  return "No rules recorded yet — check the group rules first.";
}

/**
 * Classify whether a destination accepts a selling/commercial post.
 * Returns { postTarget: "yes" | "thread_only" | "no" | "unknown", sentence, quote }
 *   yes        — selling allowed as a normal post
 *   thread_only— only inside a sale/trade thread or on a sale day
 *   no         — selling forbidden (never recommended as a post target)
 *   unknown    — label "check the group rules first"
 */
function classifyDestination(dest) {
  const scope = sellingScope(dest);
  const sentence = rulesSentence(dest);
  if (scope === "no") return { postTarget: "no", sentence, quote: sentence };
  if (scope === "thread_only") return { postTarget: "thread_only", sentence, quote: sentence };
  if (scope === "free") return { postTarget: "yes", sentence, quote: sentence };
  return { postTarget: "unknown", sentence, quote: sentence };
}

// --- text classification (used for finder candidates with pasted/ scraped rules text) ---

const PROHIBITED = [
  /sales?\s+(?:posts?\s+)?(?:are\s+)?(?:prohibited|forbidden|not\s+allowed|not\s+permitted|not\s+welcome)/i,
  /(?:buy|sell|trade|selling|commerce|promot\w*|advertis\w*|self-?promot\w*|spam)\s+(?:is|are|will\s+be|has\s+been)?\s*(?:not\s+allowed|not\s+permitted|prohibited|forbidden|banned|disabled)/i,
  /(?:no|not|never)\s+(?:buy|sell|selling|sales|trade|promot\w*|advertis\w*|self-?promot\w*|spam|commerce)/i,
  /buy\/sell\/trade\s+(?:is|are)\s+not/i,
  /(?:do\s+not|don't|please\s+don't|cannot|can't|may\s+not)\s+(?:buy|sell|post\s+(?:for\s+)?sale|sell|promot\w*|advertis\w*)/i,
  /sales?\s+(?:posts?\s+)?(?:is|are)\s+(?:strictly\s+)?(?:prohibited|not\s+allowed)/i,
];

const THREAD_ONLY = [
  /only\s+(?:be\s+)?(?:allowed|permitted|posted|made|done)\s+(?:in|inside|as)\s+(?:the\s+)?[^.]{0,60}(?:thread|megathread|sticky)/i,
  /(?:only|restricted)\s+(?:to|in)\s+(?:the\s+)?[^.]{0,50}(?:thread|megathread|day|days)/i,
  /(?:monthly|weekly|daily|sunday|monday|tuesday|wednesday|thursday|friday|saturday)[^.]{0,40}(?:thread|sale|for\s*sale|swap)/i,
  /(?:sale|trade|buy|sell)[^.\n]{0,40}(?:thread|megathread|day)/i,
  /in\s+the\s+(?:official\s+)?(?:sale|trade|buy|sell)[^.\n]{0,30}(?:thread|day)/i,
  /consolidated\s+(?:main\s+)?comment/i,
];

const ALLOWED = [
  /buy\/sell\/trade/i,
  /selling\s+(?:is\s+)?(?:allowed|permitted|okay|ok)/i,
  /sales?\s+(?:are\s+)?(?:allowed|permitted|welcome|okay|ok)/i,
  /may\s+(?:post|sell)\s+(?:for\s+)?sale/i,
  /flair/i, // sale posts via flair systems (only reached when nothing stricter matched)
];

/** First sentence-ish chunk containing the matched text, for evidence quotes. */
function quoteAround(text, match) {
  const s = String(text || "");
  const idx = s.search(match instanceof RegExp ? match : new RegExp(match, "i"));
  if (idx < 0) return String(s).split(/(?<=[.!?])\s+/)[0] || "";
  const before = s.lastIndexOf(".", idx);
  const after = s.indexOf(".", idx);
  const start = before >= 0 && idx - before < 200 ? before + 1 : 0;
  const end = after >= 0 ? after + 1 : Math.min(s.length, idx + 160);
  return s.slice(start, end).trim().replace(/\s+/g, " ");
}

/**
 * Classify raw rules text (a pasted rules page or a Reddit rules listing).
 * Order matters: prohibition beats thread-only beats allowed.
 * No match at all → unknown ("check the group rules first").
 */
function classifyRulesText(text) {
  const s = String(text || "").trim();
  if (!s) return { postTarget: "unknown", sentence: "No rules text yet — check the group rules first.", quote: "" };

  for (const re of PROHIBITED) {
    if (re.test(s)) {
      const quote = quoteAround(s, re);
      return { postTarget: "no", sentence: `Selling is not allowed here (${quote})`, quote };
    }
  }
  for (const re of THREAD_ONLY) {
    if (re.test(s)) {
      const quote = quoteAround(s, re);
      return { postTarget: "thread_only", sentence: `Selling only in the designated thread/day (${quote})`, quote };
    }
  }
  for (const re of ALLOWED) {
    if (re.test(s)) {
      const quote = quoteAround(s, re);
      return { postTarget: "yes", sentence: `Selling appears allowed (${quote})`, quote };
    }
  }
  return { postTarget: "unknown", sentence: "Rules unclear — check the group rules first.", quote: "" };
}

/** The short label shown in the UI for each classification. */
const TARGET_LABEL = {
  yes: "selling allowed",
  thread_only: "sale thread only",
  no: "selling not allowed",
  unknown: "check the group rules first",
};

/**
 * Filter destinations for a post. Never returns a destination whose rules
 * forbid the post type as a target; forbidden ones come back in `blocked`
 * with the reason so the UI can explain, not silently drop.
 */
function filterForPosting(destinations, { forSale = true } = {}) {
  const targets = [];
  const blocked = [];
  for (const dest of destinations || []) {
    const cls = classifyDestination(dest);
    const entry = { ...dest, classification: cls, label: TARGET_LABEL[cls.postTarget] };
    if (!forSale) {
      // Non-promotional (e.g. collection photo) posts are allowed anywhere he
      // is a member; selling posts still go through the rules filter.
      targets.push(entry);
      continue;
    }
    if (cls.postTarget === "no") blocked.push({ ...entry, blockedReason: "The rules forbid selling posts here." });
    else targets.push(entry);
  }
  return { targets, blocked };
}

module.exports = {
  classifyDestination,
  classifyRulesText,
  filterForPosting,
  rulesSentence,
  TARGET_LABEL,
  PROHIBITED,
  THREAD_ONLY,
  ALLOWED,
};
