// lib/intake/pipeline.ts
// The bosses an item walks through, one stage per call so a page or a timer
// can keep it moving: Identify (looks at the photos) -> Listing (writes it)
// -> Price (real listed prices only) -> Draft (saved, not live) -> Review.
// Nothing here posts anywhere. Josh approves in the Lounge first.

import { extractJson, generateText, type AiProviderId, type AiRequest, type AiResult, type ProviderOptions } from "../assistant/providerRouter";
import { lessonsForPrompt, type Lesson } from "../buddy/lessons";
import { getItem, updateItem, withLog, readAll, listItems, type IntakeDraft, type IntakeGrade, type IntakeItem, type IntakeStage } from "./store";
import { addVariation, editVariationPrice, editGroupTitle, type GroupVariation, listGroupDrafts, getGroupDraftByKey, createGroupDraft, removeVariation } from "./groupDrafts";
import { MAX_VARIATIONS_PER_LISTING } from "./ebayLimits";
import { depsForIntake } from "./server";

export type IntakeDeps = {
  /** Fetches a photo and returns it ready for a vision model. */
  fetchPhoto: (url: string) => Promise<{ mediaType: string; base64: string }>;
  /** Real asking prices for a title, or null when no data exists. */
  priceLookup: (title: string) => Promise<{ median: number; low: number; high: number; count: number } | null>;
  /** Saves an inactive draft product and returns its sku. */
  saveDraft: (tenantId: string, item: IntakeItem) => Promise<string>;
  /** Raw / PSA 10 / 9 / 8 asking prices for a trading card, or null. */
  cardGrades?: (card: { name: string; set: string; number: string; year: string }) => Promise<IntakeGrade[] | null>;
  /** The dedicated card reader (more exact on set and number than the general buddy), or null if unsure. */
  readCard?: (image: { mediaType: string; base64: string }) => Promise<{ name: string; set: string; number: string; year: string } | null>;
  ai?: (request: AiRequest, options?: ProviderOptions) => Promise<AiResult>;
  lessons?: Lesson[];
  /** Free models only unless Josh turned paid buddies on in Buddy Lounge. */
  allowPaid?: boolean;
};

const MIN_CONFIDENCE = 0.55;
const MAX_PHOTOS_SEEN = 4;
const PAID_HELD: AiProviderId[] = ["deepseek", "openai", "anthropic"];
const NEXT: Record<IntakeStage, IntakeStage> = { identify: "listing", listing: "price", price: "draft", draft: "review", review: "review" };

// ---------------------------------------------------------------------------
// Variation-system classification (Step 1 of JOB-VARIATION-SYSTEM)
// ---------------------------------------------------------------------------
// After identify, each item gets a lane + group key per Joshua's grouping rules.
// Items sharing a group key collect into one variation listing draft.
// Solo-flagged items (treasure hunts, holos/hits, figures, key comics,
// Base Set 2 Charizard 4/130) are never buried in a pick-yours pile.

const SOLO_CARD_TERMS = ["holo", "holofoil", "reverse holo", "secret rare", "ultra rare", "hit", "rare"];
const TH_TERMS = ["treasure hunt", "super treasure hunt", "sth", "premium", "short print"];
const COMIC_TERMS = ["comic", "comics", "issue", "graphic novel", "back issue"];
const COMIC_KEY_TERMS = ["key", "first appearance", "graded", "cgc", "pgx", "first app", "debut", "1st app"];
const DIECAST_TERMS = ["hot wheels", "matchbox", "diecast", "die-cast", "die cast", "mainline", "jdm", "batmobile", "car culture", "toy car", "pixar cars", "toy vehicle"];
const FIGURE_TERMS = ["transformers", "optimus", "bumblebee", "megavolt", "megacon", "g.i. joe", "action figure", "figure", "marvel legends", "star wars black"];
const HYGIENE_TERMS = ["body wash", "lotion", "toothpaste", "shampoo", "soap", "deodorant", "mouthwash", "cleanser", "moisturizer", "cream"];
const APPAREL_TERMS = ["jeans", "denim", "pants", "waist", "inseam", "shirt", "t-shirt", "jacket", "clothing", "apparel"];

const FORBIDDEN_CARD = { name: "charizard", set: "base set 2", number: "4/130" };

function blobOf(draft: any): string {
  return `${draft.title || ""} ${draft.brand || ""} ${draft.category || ""} ${Array.isArray(draft.flaws) ? draft.flaws.join(" ") : ""}`.toLowerCase();
}

function cardMatch(card: any): boolean {
  if (!card) return false;
  const n = String(card.name || "").toLowerCase();
  const s = String(card.set || "").toLowerCase();
  const num = String(card.number || "").toLowerCase();
  return n.includes(FORBIDDEN_CARD.name) && s.includes(FORBIDDEN_CARD.set) && num.includes(FORBIDDEN_CARD.number);
}

// Mirrors lib/listingGuards.js: Base Set 2 Charizard 4/130 is blocked from
// every listing path, detected from title text even when no card field exists.
function isBlockedCharizard(draft: any): boolean {
  const t = blobOf(draft);
  return /charizard/.test(t) && (/(^|[^0-9])0*4\s*\/\s*130(?![0-9])/.test(t) || /base\s*set\s*(2|two)(?![0-9])/.test(t));
}

function isLikelyTH(draft: any): boolean {
  const t = blobOf(draft);
  return TH_TERMS.some((k) => t.includes(k));
}

function isLikelyHolo(draft: any): boolean {
  const t = blobOf(draft);
  return SOLO_CARD_TERMS.some((k) => t.includes(k));
}

export type Classified = {
  lane: IntakeDraft["lane"];
  groupKey: string | null;
  solo: boolean;
  soloReason: string | null;
}

export function classify(draft: any): Classified {
  const t = blobOf(draft);
  const card = draft.card;

  // --- Comics lane (added goal) ---
  const isComic = COMIC_TERMS.some((k) => t.includes(k));
  if (isComic) {
    const isKey = COMIC_KEY_TERMS.some((k) => t.includes(k));
    if (isKey) {
      return { lane: "comics", groupKey: null, solo: true, soloReason: "Key issue / graded / first appearance — solo listing" };
    }
    const issue = t.match(/(?:issue|#)\s*(\d+)/i);
    const era = t.match(/\b(19[4-9]\d|20[0-2]\d)\b/);
    const titleWord = t.match(/[a-z][a-z\-&' ]{2,}/)?.[0] || "comic";
    return {
      lane: "comics",
      groupKey: `comics:${titleWord.trim()}:${era ? era[0] : "unknown-era"}`,
      solo: false,
      soloReason: null,
    };
  }

  // --- Trading cards (Pokémon, sports, Magic, ...) ---
  // The bare word "card" also appears on toy packaging ("New on Card"), so it only
  // means a trading card when the item is not clearly a die-cast vehicle.
  const looksDiecast = DIECAST_TERMS.some((k) => t.includes(k));
  if (card || (t.includes("card") && !looksDiecast) || t.includes("pokemon") || t.includes("trading card")) {
    // Never put Base Set 2 Charizard 4/130 in any group or draft
    if (cardMatch(card) || isBlockedCharizard(draft)) {
      return { lane: "cards", groupKey: null, solo: true, soloReason: "Base Set 2 Charizard 4/130 — never grouped, never drafted" };
    }
    // Holos and hits = solo
    if (isLikelyHolo(draft)) {
      return { lane: "cards", groupKey: null, solo: true, soloReason: "Holo / hit — solo listing" };
    }
    // Commons/uncommons grouped by set
    const set = card?.set || "unknown-set";
    return { lane: "cards", groupKey: `cards:commons:${set}`, solo: false, soloReason: null };
  }

  // --- Hot Wheels / diecast ---
  const isDiecast = DIECAST_TERMS.some((k) => t.includes(k));
  if (isDiecast) {
    // TH/STH/premium pulled OUT and listed solo
    if (isLikelyTH(draft)) {
      return { lane: "diecast", groupKey: null, solo: true, soloReason: "Treasure hunt / premium — solo listing" };
    }
    // Group by series/theme
    const theme = detectDiecastTheme(t);
    return { lane: "diecast", groupKey: `diecast:${theme}`, solo: false, soloReason: null };
  }

  // --- Transformers / figures: solo always ---
  const isFigure = FIGURE_TERMS.some((k) => t.includes(k));
  if (isFigure) {
    return { lane: "figures", groupKey: null, solo: true, soloReason: "Figure — buyers search by character name, solo listing" };
  }

  // --- Hygiene / beauty / oral ---
  const isHygiene = HYGIENE_TERMS.some((k) => t.includes(k));
  if (isHygiene) {
    const type = detectHygieneType(t);
    return { lane: "hygiene", groupKey: `hygiene:${type}`, solo: false, soloReason: null };
  }

  // --- Jeans / apparel ---
  const isApparel = APPAREL_TERMS.some((k) => t.includes(k));
  if (isApparel) {
    const style = detectApparelStyle(draft);
    return { lane: "apparel", groupKey: `apparel:${style}`, solo: false, soloReason: null };
  }

  return { lane: "other", groupKey: null, solo: true, soloReason: null };
}

function detectDiecastTheme(t: string): string {
  const themes: [string, string][] = [
    ["batmobile", "batmobiles & movie cars"],
    ["jdm", "jdm imports"],
    ["muscle", "mainline muscle cars"],
    ["mainline", "mainline"],
    ["car culture", "car culture"],
    ["import", "imports"],
  ];
  for (const [kw, label] of themes) {
    if (t.includes(kw)) return label;
  }
  return "other diecast";
}

function detectHygieneType(t: string): string {
  const types: [string, string][] = [
    ["toothpaste", "toothpaste"],
    ["body wash", "body wash"],
    ["lotion", "lotion"],
    ["shampoo", "shampoo"],
    ["deodorant", "deodorant"],
    ["soap", "soap"],
    ["mouthwash", "mouthwash"],
  ];
  for (const [kw, label] of types) {
    if (t.includes(kw)) return label;
  }
  return "hygiene";
}

function detectApparelStyle(draft: any): string {
  const b = String(draft.brand || "").trim();
  const t = String(draft.title || "").trim();
  const blob = blobOf(draft);
  if (blob.includes("jean") || blob.includes("denim")) return `jeans${b ? " " + b : ""}`;
  if (blob.includes("shirt") || blob.includes("t-shirt")) return `shirts${b ? " " + b : ""}`;
  return `apparel${b ? " " + b : ""}`;
}

const hold = (allowPaid: boolean): ProviderOptions["hold"] => (p) => (PAID_HELD.includes(p) && !allowPaid ? "paid buddy held" : null);
const text = (v: unknown, max = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const list = (v: unknown, max = 12) => (Array.isArray(v) ? v.map((x) => text(x, 80)).filter(Boolean).slice(0, max) : []);

function lessonsBlock(deps: IntakeDeps): string {
  const block = lessonsForPrompt(deps.lessons || []);
  return block ? `\nLessons Josh already taught you (follow them):\n${block}` : "";
}

function flawsOf(p: any): string {
  return list(p?.flaws, 8).join("; ");
}

function cardOf(c: any): { name: string; set: string; number: string; year: string } | null {
  if (!c || typeof c !== "object") return null;
  const card = { name: text(c.name, 60), set: text(c.set, 60), number: text(c.number, 20), year: text(c.year, 8) };
  return card.name && (card.set || card.number) ? card : null;
}

async function identify(item: IntakeItem, deps: IntakeDeps) {
  const ai = deps.ai || generateText;
  const images = await Promise.all(item.photos.slice(0, MAX_PHOTOS_SEEN).map((u) => deps.fetchPhoto(u)));
  const result = await ai(
    {
      system: "You identify one physical item for a reseller from its photos. Never guess a brand you cannot see. Answer with one JSON object.",
      prompt: `These ${images.length} photos show ONE item.${lessonsBlock(deps)}\nGo through the photos one at a time, in order, and note any flaw in each before you decide (the back and edges matter as much as the front). Flaws to look for: cracked, bent or torn boxes or windows, dents, scuffs, missing pieces, stains, yellowing. List each one you can actually see in "flaws" (empty list only if you see none). Packaging damage still counts, so a sealed item with a cracked box is not "like new" without saying so.
Return {"title":"","brand":null,"category":"","condition":"new|like-new|used|for-parts","photo_checks":["photo 1: flaws seen or none","photo 2: ..."],"flaws":["each visible flaw, short"],"confidence":0.0,"notes":"what you can and cannot tell","card":null} where confidence is 0 to 1. If the item is a trading card (Pokémon, sports, Magic...), set "card" to {"name":"Pokémon or player name","set":"set name","number":"like 036/159","year":"2023"} using only what is printed on it.`,
      images, temperature: 0.2, maxTokens: 500,
    },
    { allowPaid: Boolean(deps.allowPaid), hold: hold(Boolean(deps.allowPaid)), validateText: (answer) => extractJson(answer) },
  );
  const p: any = extractJson(result.text);
  const title = text(p?.title, 120);
  if (!title) throw new Error("The buddy could not tell what the item is.");
  const confidence = Math.min(Math.max(Number(p?.confidence) || 0, 0), 1);
  let card = cardOf(p?.card);
  if (card && deps.readCard) {
    try { card = (await deps.readCard(images[0])) || card; } catch { /* keep the general buddy's read */ }
  }
  const classified = classify({ ...item.draft, card, title, brand: text(p?.brand, 60) || null, category: text(p?.category, 60) || null, condition: text(p?.condition, 20) || null, flaws: list(p?.flaws, 8), confidence });
  return {
    draft: { ...item.draft, card, title, brand: text(p?.brand, 60) || null, category: text(p?.category, 60) || null, condition: text(p?.condition, 20) || null, flaws: list(p?.flaws, 8), confidence, lane: classified.lane, groupKey: classified.groupKey, solo: classified.solo, soloReason: classified.soloReason },
    note: `Identified "${title}" (${Math.round(confidence * 100)}% sure).${flawsOf(p) ? ` Flaws seen: ${flawsOf(p)}.` : " No flaws seen."} ${classified.soloReason ? ` ${classified.soloReason}.` : ""} ${text(p?.notes, 120)}`,
    provider: result.provider,
  };
}

async function writeListing(item: IntakeItem, deps: IntakeDeps) {
  const ai = deps.ai || generateText;
  const result = await ai(
    {
      system: "You write honest resale listings. Use only what is known about the item. Do not invent measurements, flaws or accessories. Answer with one JSON object.",
      prompt: `Item: ${JSON.stringify({ title: item.draft.title, brand: item.draft.brand, category: item.draft.category, condition: item.draft.condition, flaws: item.draft.flaws || [] })}${lessonsBlock(deps)}
Every flaw listed MUST be stated plainly in the description. Buyers must not be surprised.\nReturn {"title":"under 80 characters","description":"short, plain, honest","features":[],"tags":[]}.`,
      temperature: 0.4, maxTokens: 700,
    },
    { allowPaid: Boolean(deps.allowPaid), hold: hold(Boolean(deps.allowPaid)), validateText: (answer) => extractJson(answer) },
  );
  const p: any = extractJson(result.text);
  const description = text(p?.description, 1500);
  if (!description) throw new Error("The buddy wrote an empty listing.");
  return {
    draft: { ...item.draft, title: text(p?.title, 80) || item.draft.title, description, features: list(p?.features), tags: list(p?.tags) },
    note: "Wrote the title and description.",
    provider: result.provider,
  };
}

async function checkPrice(item: IntakeItem, deps: IntakeDeps) {
  let grades: IntakeGrade[] | null = null;
  if (item.draft.card && deps.cardGrades) {
    try { grades = await deps.cardGrades(item.draft.card); } catch { grades = null; }
  }
  const base = await basePrice(item, deps);
  if (!grades) return base;
  const line = grades.map((g) => `${g.label} ${g.median != null ? `$${g.median}` : "none"}`).join(", ");
  return { price: { ...base.price, grades }, note: `${base.note} Graded asking prices: ${line}.` };
}

async function basePrice(item: IntakeItem, deps: IntakeDeps) {
  if (item.manualPrice != null && Number.isFinite(Number(item.manualPrice))) {
    const price = Number(item.manualPrice);
    return { price: { suggested: price, basis: item.price?.basis || "none" as const, note: "Set by Josh in Buddy chat." }, note: `Kept Josh's price of $${price.toFixed(2)}.` };
  }
  const found = await deps.priceLookup(item.draft.title || "");
  if (!found) {
    return { price: { suggested: null, basis: "none" as const, note: "No real listed prices found. You set the price." }, note: "No real price data, so no price guessed." };
  }
  return {
    price: { suggested: found.median, basis: "real-data" as const, note: `${found.count} live eBay listings, $${found.low} to $${found.high}, median $${found.median}.` },
    note: `Median asking price $${found.median} from ${found.count} live listings.`,
  };
}

/** Moves one item forward by exactly one stage. Failures park it as "stuck" with the reason. */
export async function advanceItem(tenantId: string, id: string, deps: IntakeDeps): Promise<IntakeItem | null> {
  const item = getItem(tenantId, id);
  if (!item || !["queued", "working"].includes(item.status)) return item;
  updateItem(tenantId, id, () => ({ status: "working" }));
  try {
    let change: Partial<IntakeItem> = {};
    let boss: string = item.stage;
    let note = "";
    let provider: string | undefined;
    if (item.stage === "identify") {
      const r = await identify(item, deps);
      change = { draft: r.draft }; note = r.note; provider = r.provider; boss = "Identify boss";
      // No automatic grouping: every photo set stays its own draft. Joshua combines drafts himself.
      change = { draft: { ...r.draft, groupKey: null } };
    } else if (item.stage === "listing") {
      const r = await writeListing(item, deps);
      change = { draft: r.draft }; note = r.note; provider = r.provider; boss = "Listing boss";
    } else if (item.stage === "price") {
      const r = await checkPrice(item, deps);
      change = { price: r.price }; note = r.note; boss = "Price boss";
      // Step 2: write the real price suggestion back into the group draft variation.
      if (item.draft.groupKey && !item.draft.solo && r.price?.suggested != null) {
        editVariationPrice(tenantId, item.draft.groupKey, id, r.price.suggested, "suggested");
      }
    } else if (item.stage === "draft") {
      // Saving again would turn a live item's stock row back into an uncounted draft.
      if (item.ebayListing && item.sku) { change = { sku: item.sku }; note = "Already on eBay; its stock item was left alone."; }
      else {
        const sku = await deps.saveDraft(tenantId, { ...item, price: item.price });
        change = { sku }; note = `Saved as a draft (${sku}). Not live.`;
      }
      boss = "Draft boss";
    }
    const stage = NEXT[item.stage];
    const lowConfidence = item.stage === "identify" && (change.draft?.confidence ?? 1) < MIN_CONFIDENCE;
    const done = stage === "review";
    const status = lowConfidence ? "needs_ok" : done ? "needs_ok" : "queued";
    const extra = lowConfidence ? " Not sure enough. Please check the title." : done ? " Ready for your OK." : "";
    const updated = updateItem(tenantId, id, (cur) => ({ ...change, stage, status, error: null, log: withLog(cur, boss, note + extra, provider) }));
    if (status === "needs_ok") {
      const { postLoungeActivity } = require("../buddy/loungeActivity");
      void postLoungeActivity({
        source: "bosslisters-intake",
        kind: "intake_needs_ok",
        title: `Intake needs OK: ${updated?.draft?.title || item.id}`,
        text: `${stage} stage finished (${note.trim()})${extra}`,
        outcome: "unknown",
        link: "/intake",
      });
    }
    return updated;
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : "Unknown problem";
    const updated = updateItem(tenantId, id, (cur) => ({ status: "stuck", error: reason.slice(0, 300), log: withLog(cur, `${item.stage} boss`, `Stuck: ${reason}`) }));
    const { postLoungeActivity } = require("../buddy/loungeActivity");
    void postLoungeActivity({
      source: "bosslisters-intake",
      kind: "intake_stuck",
      title: `Intake stuck at ${item.stage}: ${item.draft?.title || item.id}`,
      text: reason.slice(0, 300),
      outcome: "failed",
      link: "/intake",
    });
    return updated;
  }
}

/** Walks every waiting item of this tenant forward. No per-run cap: the drain
 *  worker keeps going until the queue is empty or a rate limit stops it. */
export async function runQueue(tenantId: string, ids: string[], deps: IntakeDeps, maxSteps = Infinity): Promise<IntakeItem[]> {
  const out: IntakeItem[] = [];
  let steps = 0;
  for (const id of ids) {
    let current = getItem(tenantId, id);
    while (current && current.status === "queued" && steps < maxSteps) {
      current = await advanceItem(tenantId, id, deps);
      steps += 1;
    }
    if (current) out.push(current);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Self-running drain worker (same pattern as lib/cardBrainBatch.js)
// ---------------------------------------------------------------------------

let workerRunning = false;
let workerScheduled = false;
let depsCache: IntakeDeps | null = null;
const WORKER_INTERVAL_MS = 750;

async function getDeps(): Promise<IntakeDeps> {
  if (!depsCache) depsCache = await depsForIntake();
  return depsCache;
}

/** Schedule a background drain. Safe to call from any request handler; only one
 *  timer is ever pending and only one drain runs at a time. */
export function scheduleWorker() {
  if (workerScheduled) return;
  workerScheduled = true;
  setTimeout(() => {
    workerScheduled = false;
    void drainAllQueues();
  }, WORKER_INTERVAL_MS).unref?.();
}

/** Reset any items left in "working" after a crash back to "queued". */
export async function recoverQueue(): Promise<void> {
  const all = readAll();
  let dirty = false;
  for (const item of all) {
    if (item.status === "working") {
      updateItem(item.tenantId, item.id, () => ({ status: "queued", error: null }));
      dirty = true;
    }
  }
  if (dirty) scheduleWorker();
}

/** Drain one tenant's queued items. Returns true if more queued items remain. */
export async function drainQueue(tenantId: string, deps: IntakeDeps): Promise<boolean> {
  const waiting = listItems(tenantId).filter((i) => i.status === "queued").map((i) => i.id);
  if (!waiting.length) return false;
  await runQueue(tenantId, waiting, deps);
  const stillWaiting = listItems(tenantId).filter((i) => i.status === "queued").map((i) => i.id);
  return stillWaiting.length > 0;
}

/** Split any group draft that exceeds eBay's per-listing variation cap into
 *  the fewest coherent listings ("Part 1 of 3", …). Splits along the existing
 *  groupKey (already a natural line: series, set, scent, size). Solo-lane
 *  items are never in group drafts, so they are never packed. */
export async function packGroups(tenantId: string): Promise<void> {
  const drafts = listGroupDrafts(tenantId);
  for (const gd of drafts) {
    if (gd.variations.length <= MAX_VARIATIONS_PER_LISTING) continue;
    if (gd.status !== "draft") continue;
    const numParts = Math.ceil(gd.variations.length / MAX_VARIATIONS_PER_LISTING);

    for (let part = 1; part < numParts; part++) {
      const start = part * MAX_VARIATIONS_PER_LISTING;
      const chunk = gd.variations.slice(start, start + MAX_VARIATIONS_PER_LISTING);
      const partGroupKey = `${gd.groupKey}:part-${part + 1}`;
      const partDraft = createGroupDraft(tenantId, partGroupKey, gd.lane, "");
      if (!partDraft) continue;
      for (const v of chunk) {
        addVariation(tenantId, v.itemId, partGroupKey, gd.lane, {
          name: v.name, photoUrl: v.photoUrl, quantity: v.quantity,
          priceSuggested: v.priceSuggested, priceBasis: v.priceBasis,
          attributes: v.attributes, location: v.location,
        });
        removeVariation(tenantId, gd.groupKey, v.itemId);
      }
      editGroupTitle(tenantId, partDraft.id, `${gd.title} Part ${part + 1} of ${numParts}`);
    }
    editGroupTitle(tenantId, gd.id, `${gd.title} Part 1 of ${numParts}`);
  }
}

/** Drain every tenant's queued items once, then reschedule if more work remains. */
export async function drainAllQueues(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    const deps = await getDeps();
    const all = readAll();
    const tenants = [...new Set(all.map((i) => i.tenantId))];
    let moreWork = false;
    for (const tenantId of tenants) {
      const stillWaiting = await drainQueue(tenantId, deps);
      if (stillWaiting) moreWork = true;
      // Pack oversized groups after each tenant is drained
      await packGroups(tenantId);
    }
    if (moreWork) scheduleWorker();
  } finally {
    workerRunning = false;
  }
}

void recoverQueue();
