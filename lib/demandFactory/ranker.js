"use strict";
// lib/demandFactory/ranker.js
// Turns real signal evidence into ranked product ideas. An idea exists only
// when at least one real source backs it. Confidence: High = 3+ sources agree,
// Medium = 2, Low = 1. Zero sources = dropped, never shown.

const { isBlocked } = require("./niches");

function confidenceFor(sourceCount) {
  if (sourceCount >= 3) return "High";
  if (sourceCount === 2) return "Medium";
  if (sourceCount === 1) return "Low";
  return null;
}

// Map a signal hit to a generic product idea. Returns null when the hit
// cannot become a generic, trademark-free product.
function ideaFromHit(hit, niche) {
  const title = String(hit.title || hit.term || hit.query || "").trim();
  if (!title || isBlocked(title)) return null;
  const generic = title.replace(/\s+/g, " ").slice(0, 80);
  return {
    nicheId: niche ? niche.id : null,
    nicheLabel: niche ? niche.label : "General",
    seedTitle: generic,
    kind: hit.kind,
  };
}

// Build ranked ideas from signal results.
// signals: [{ source, ok, evidence[], sourceUrl, fetchedAt }]
// niches: optional niche list for labelling (defaults to generic).
function rankIdeas(signals, { niches = [] } = {}) {
  const okSignals = (signals || []).filter((s) => s.ok && Array.isArray(s.evidence) && s.evidence.length);
  const byKey = new Map();

  for (const sig of okSignals) {
    for (const hit of sig.evidence) {
      const niche = niches.find((n) => {
        const hay = `${hit.title || ""} ${hit.term || ""}`.toLowerCase();
        return (n.phrases || []).some((p) => hay.includes(p.split(" ")[0]));
      }) || null;
      const idea = ideaFromHit(hit, niche);
      if (!idea) continue;
      const key = idea.seedTitle.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 60);
      if (!key) continue;
      if (!byKey.has(key)) {
        byKey.set(key, {
          id: `idea-${key.replace(/\s+/g, "-").slice(0, 40)}`,
          title: idea.seedTitle,
          nicheId: idea.nicheId,
          nicheLabel: idea.nicheLabel,
          sources: [],
          evidence: [],
          sourceLinks: [],
          prices: [],
        });
      }
      const entry = byKey.get(key);
      if (!entry.sources.includes(sig.source)) entry.sources.push(sig.source);
      entry.evidence.push({ source: sig.source, hit, sourceUrl: sig.sourceUrl, fetchedAt: sig.fetchedAt });
      if (sig.sourceUrl && !entry.sourceLinks.includes(sig.sourceUrl)) entry.sourceLinks.push(sig.sourceUrl);
      const price = hit.price != null ? Number(hit.price) : hit.median != null ? Number(hit.median) : null;
      if (Number.isFinite(price) && price > 0) entry.prices.push(price);
    }
  }

  const ideas = [...byKey.values()].map((e) => {
    const confidence = confidenceFor(e.sources.length);
    const priceEvidence = e.prices.length
      ? { median: e.prices.sort((a, b) => a - b)[Math.floor(e.prices.length / 2)], count: e.prices.length }
      : null;
    const why = `Seen on ${e.sources.join(", ")}${priceEvidence ? ` at around $${priceEvidence.median.toFixed(2)}` : ""}.`;
    return {
      id: e.id,
      title: e.title,
      nicheId: e.nicheId,
      nicheLabel: e.nicheLabel,
      confidence,
      sourceCount: e.sources.length,
      sources: e.sources,
      why,
      evidence: e.evidence,
      sourceLinks: e.sourceLinks,
      priceEvidence,
      status: "waiting_approve",
    };
  }).filter((i) => i.confidence); // nothing without evidence

  const rank = { High: 3, Medium: 2, Low: 1 };
  ideas.sort((a, b) => rank[b.confidence] - rank[a.confidence] || b.sourceCount - a.sourceCount || a.title.localeCompare(b.title));
  ideas.forEach((idea, i) => { idea.position = i + 1; });
  return ideas;
}

// Plain-words summary for one idea (upgrade 1: evidence-backed why line).
function whyLine(idea) {
  if (!idea) return "";
  const parts = idea.evidence.map((e) => {
    const h = e.hit;
    if (h.kind === "bestseller") return `Amazon Best Sellers #${h.rank} (${h.reviews || 0} ratings)`;
    if (h.kind === "trend") return `Google Trends "${h.term}" ${h.traffic || ""}`;
    if (h.kind === "pinterest-trend") return `Pinterest Trends "${h.term}"`;
    if (h.kind === "etsy-listing") return `Etsy listing $${h.price != null ? h.price.toFixed(2) : "?"}`;
    if (h.kind === "reddit-post") return `Reddit r/${h.subreddit} (${h.score || 0} upvotes)`;
    if (h.kind === "own-sale") return `Your own sale $${Number(h.price).toFixed(2)}`;
    if (h.kind === "ebay-active") return `eBay active median $${h.median}`;
    return e.source;
  });
  return `${idea.title} — ${parts.join("; ")}. Confidence: ${idea.confidence} (${idea.sourceCount} source${idea.sourceCount === 1 ? "" : "s"}).`;
}

module.exports = { rankIdeas, confidenceFor, whyLine, ideaFromHit };
