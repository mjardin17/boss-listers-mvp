"use strict";
// Works out when Josh is asking for work that BossListers cannot do itself and
// another AI should: build something, research, check a site, write a job.
// Predictable wording only, no model. Anything about his stock, sales, prices or
// listings stays with BossListers and is never matched here.
const { POLITE } = require("./navigation");

const GAP = "(?:\\s+(?!(?:that|which|who|for|of|to|from|with|and|but|is|was|sure)\\b)[\\w'-]+){0,3}?";
const LEAD = "(?:please\\s+)?";
const THIS = /^(?:this|that|it|them|this one|that one)$/i;

const TO_LOUNGE = /^(?:send|give|take|pass|hand|put|drop|share|forward)\s+(?:(.+?)\s+)?(?:over\s+)?(?:to|in|into|with)\s+(?:the\s+)?(?:buddy\s+|ai\s+)?lounge\b[\s:,\-–—]*(.*)$/is;
const ASK_LOUNGE = /^(?:ask|tell|have|get|let)\s+(?:the\s+)?(?:buddy\s+)?lounge\s+to\s+(.+)$/is;
const NAMED = /^(?:ask|tell|have|get|let|use)\s+(claude(?:\s+code)?|codex|chat\s?gpt|gemini|cursor|jules|copilot|grok|perplexity|lovable|deepseek|qwen)\s+(?:to\s+|for\s+)?(.+)$/is;
const ANY_AI = /^(?:ask|tell|have|get|let|use|find)\s+(?:me\s+)?(?:a|an|the|another|one\s+of\s+the|my|some|someone)?\s*(?:other\s+|free\s+)?(builder|coder|developer|programmer|researcher|ai\s+builder|ais?|agent|buddies|other\s+buddy)\s+(?:to\s+|for\s+)?(.+)$/is;

// Things BossListers makes itself.
const OURS = /\b(?:listings?|bundles?|lots?|drafts?|variations?|commercials?|videos?|reels?|shorts?|ads?|labels?|offers?|prices?|sale)\b/i;
const THING = "(?:app|site|website|web\\s?page|page|screen|button|feature|tool|script|dashboard|widget|extension|code|bug|form|database|api|program|game|logo)";

const KINDS = [
  { kind: "job", who: "any builder", match: new RegExp(`^${LEAD}(?:write|draft|make|create|file)(?:\\s+(?:me|up))?${GAP}\\s+(?:job|task|ticket|spec|prompt)\\b`, "i") },
  { kind: "check", who: "any AI", match: new RegExp(`^${LEAD}(?:check|look\\s+at|review|test|audit)(?:\\s+out)?(?:\\s+(?:https?://\\S+|(?:www\\.)?[\\w-]+\\.(?:com|net|org|io|app|store|shop|co|dev)\\b\\S*)|${GAP}\\s+(?:site|website|web\\s?page)\\b)`, "i") },
  { kind: "research", who: "any AI", match: new RegExp(`^${LEAD}(?:research\\s+\\S+|do\\s+(?:some\\s+|a\\s+little\\s+)?research\\s+(?:on|about|into)\\b|investigate\\s+\\S+)`, "i") },
  { kind: "build", who: "any builder", match: new RegExp(`^${LEAD}(?:(?:build|code|program|develop|redesign|rebuild|refactor)(?:\\s+me)?\\s+\\S+|(?:make|create|add|fix|change|update|design)(?:\\s+me)?${GAP}\\s+${THING}s?\\b)`, "i") },
];

/**
 * { kind, who, words } when this is a job for the Lounge, otherwise null.
 * `words` are Josh's own. "send this to the Lounge" means his message before.
 */
function loungeRequest(text, { previousText = "" } = {}) {
  const value = String(text || "").trim();
  if (!value) return null;
  const said = value.replace(/\s+/g, " ").replace(POLITE, "").trim();
  const sent = TO_LOUNGE.exec(said);
  if (sent) {
    const before = String(sent[1] || "").trim();
    const after = String(sent[2] || "").replace(/^(?:please|now)\b[\s.!]*/i, "").trim();
    const words = after.replace(/^[.!?]+$/, "") || (THIS.test(before) || !before ? "" : before) || String(previousText || "").trim();
    return { kind: "job", who: "any AI", words, needsText: !words };
  }
  const asked = ASK_LOUNGE.exec(said);
  if (asked) return { kind: "job", who: "any AI", words: value };
  const named = NAMED.exec(said);
  if (named) return { kind: "job", who: named[1].replace(/\b\w/g, (letter) => letter.toUpperCase()), words: value };
  const anyone = ANY_AI.exec(said);
  if (anyone) return { kind: "job", who: /build|cod|develop|program/i.test(anyone[1]) ? "any builder" : "any AI", words: value };
  if (/\?\s*$/.test(value) && !/^(?:can|could|would|will)\s+you\b/i.test(value)) return null;
  for (const { kind, who, match } of KINDS) {
    if (!match.test(said)) continue;
    if (kind === "build" && OURS.test(said) && !new RegExp(`\\b${THING}\\b`, "i").test(said)) return null;
    return { kind, who, words: value };
  }
  return null;
}

const SELLING = /\b(?:sell|sold|sales?|list|listing|post|price|stock|inventory|orders?|ship|label|cross-?post|draft|bundle|relist|offer)\b/i;
/** True for his own shop work. The model may not hand that to the Lounge. */
const isShopWork = (text) => SELLING.test(String(text || ""));

module.exports = { loungeRequest, isShopWork };
