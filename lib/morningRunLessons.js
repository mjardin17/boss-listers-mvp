"use strict";

const MAX_LESSON_AGE_DAYS = 30;
const KNOWN_SOURCES = [
  { id: "ebay", label: "eBay", aliases: ["ebay", "ebay sold comps"] },
  { id: "amazon", label: "Amazon", aliases: ["amazon"] },
  { id: "walmart", label: "Walmart", aliases: ["walmart"] },
  { id: "aliexpress", label: "AliExpress", aliases: ["aliexpress", "ali express"] },
  { id: "searxng", label: "SearXNG", aliases: ["searxng", "searx"] },
  { id: "firecrawl", label: "Firecrawl", aliases: ["firecrawl"] },
];

const words = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");

function stepIsNamed(text, stepId) {
  const normalized = words(text);
  const step = words(stepId);
  return normalized.includes(`morning run ${step}`) || normalized.includes(`morningrun ${step}`) || normalized.includes(`morning run step ${step}`);
}

function recentLessonsForStep(stepId, lessons = [], now = Date.now(), maxAgeDays = MAX_LESSON_AGE_DAYS) {
  const nowTime = now instanceof Date ? now.getTime() : Number(now);
  const maxAgeMs = Math.max(1, Number(maxAgeDays) || MAX_LESSON_AGE_DAYS) * 86400000;
  return (Array.isArray(lessons) ? lessons : []).filter((lesson) => {
    const at = Date.parse(lesson?.at || "");
    return Boolean(lesson?.text) && Number.isFinite(at) && at <= nowTime && nowTime - at <= maxAgeMs && stepIsNamed(lesson.text, stepId);
  });
}

function nextSource(text, afterIndex) {
  const tail = String(text || "").slice(afterIndex).toLowerCase();
  const matches = [];
  for (const source of KNOWN_SOURCES) for (const alias of source.aliases) {
    const index = tail.indexOf(alias.toLowerCase());
    if (index >= 0) matches.push({ source, index });
  }
  return matches.sort((a, b) => a.index - b.index)[0]?.source || null;
}

/**
 * Only explicit step-scoped fixes are executable. For sourcing_finder, a
 * saved "skip/avoid source X" lesson suppresses that connector, while a
 * "use/try/fall back to X" lesson ranks the named fallback first.
 */
function applyMorningRunLessons(stepId, lessons = [], now = Date.now()) {
  const relevant = recentLessonsForStep(stepId, lessons, now);
  const actions = [];
  if (stepId !== "sourcing_finder") return { relevant, actions, skipSources: [], preferredSources: [] };

  const skipPattern = /\b(?:skip|avoid|don[’']t use|do not use|should not use|should avoid|stop using|never use)\s+(?:(?:the|this)\s+)?(?:source\s+)?/ig;
  const preferPattern = /\b(?:try|switch to|fall back to|use fallback(?: source)?)\s*[:=-]?\s*/ig;
  for (const lesson of relevant) {
    const text = String(lesson.text);
    for (const match of text.matchAll(skipPattern)) {
      const source = nextSource(text, match.index + match[0].length);
      if (source) actions.push({ type: "skip_source", source: source.label });
    }
    for (const match of text.matchAll(preferPattern)) {
      const source = nextSource(text, match.index + match[0].length);
      if (source) actions.push({ type: "prefer_source", source: source.label });
    }
  }
  const unique = [...new Map(actions.map((action) => [`${action.type}:${action.source.toLowerCase()}`, action])).values()];
  return {
    relevant,
    actions: unique,
    skipSources: unique.filter((action) => action.type === "skip_source").map((action) => action.source),
    preferredSources: unique.filter((action) => action.type === "prefer_source").map((action) => action.source),
  };
}

module.exports = { MAX_LESSON_AGE_DAYS, recentLessonsForStep, applyMorningRunLessons };
