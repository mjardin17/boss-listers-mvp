"use strict";
// lib/voiceScriptWriter.js
// Step 1 of JOB-VOICE-CAPTIONS: short spoken script writer (15 to 45 seconds)
// for a real item or a roundup (2-6 items).
//
// Rules:
// - Hook line first, real item facts in the middle, plain closing line at the end.
// - Facts come ONLY from the item(s): title, condition, real price / real-source
//   sold comps, set or series, grade, shipping note, and photos.
// - Never invent prices, rarity, condition, grades, or sales numbers.
// - Sold-comps numbers are included ONLY when a real sold source returned them;
//   otherwise no price claim is made (unless the seller supplied a listing price).
// - Uses the existing free model router (lib/assistant/providerRouter.ts) with
//   freeOnly: true, allowPaid: false, and falls back to a plain local template
//   when no model answers or a model answer fails truth/length checks.
// - Base Set 2 Charizard 4/130 is blocked unconditionally via lib/listingGuards.js.

const { assertListable } = require("./listingGuards");
const { complianceCheck } = require("./commercialV7");
const { detectCategory } = require("./stockCommercials");

const MIN_SECONDS = 15;
const MAX_SECONDS = 45;
const DEFAULT_SECONDS = 25;
// Natural clear narration pace (~150 WPM = 2.5 words/sec).
const WORDS_PER_SECOND = 2.5;
const MIN_WORDS = Math.ceil(MIN_SECONDS * WORDS_PER_SECOND); // 38 words -> 15.2s
const MAX_WORDS = Math.floor(MAX_SECONDS * WORDS_PER_SECOND); // 112 words -> 44.8s
const MAX_ROUNDUP_ITEMS = 6;

const NON_REAL_SOLD_SOURCES = new Set([
  "",
  "none",
  "unknown",
  "guess",
  "guessed",
  "estimate",
  "estimated",
  "ai",
  "ai-estimate",
  "model",
  "mock",
  "fake",
  "placeholder",
  "unverified",
]);

// Phrases a model must NOT invent unless the item's own real fields already say them.
const UNSUPPORTED_CLAIM_CHECKS = [
  { label: "ultra rare", pattern: /\bultra\s+rare\b/i },
  { label: "super rare", pattern: /\bsuper\s+rare\b/i },
  { label: "extremely rare", pattern: /\bextremely\s+rare\b/i },
  { label: "very rare", pattern: /\bvery\s+rare\b/i },
  { label: "rare", pattern: /\brare\b/i },
  { label: "holy grail", pattern: /\bholy\s+grail\b/i },
  { label: "grail", pattern: /\bgrail\b/i },
  { label: "one of a kind", pattern: /\bone\s+of\s+a\s+kind\b/i },
  { label: "1 of 1", pattern: /\b1\s*(?:of|\/)\s*1\b/i },
  { label: "sold out", pattern: /\bsold\s+out\b/i },
  { label: "selling fast", pattern: /\bselling\s+fast\b/i },
  { label: "thousands sold", pattern: /\b(?:hundreds|thousands|millions)\s+sold\b/i },
  { label: "record sale", pattern: /\brecord\s+(?:sale|price)\b/i },
  { label: "investment", pattern: /\binvestment\b/i },
  { label: "gem mint", pattern: /\bgem\s+mint\b/i },
  { label: "mint", pattern: /\bmint\b/i },
  { label: "1st edition", pattern: /\b(?:1st|first)\s+edition\b/i },
  { label: "shadowless", pattern: /\bshadowless\b/i },
  { label: "super treasure hunt", pattern: /\bsuper\s+treasure\s+hunt\b/i },
  { label: "treasure hunt", pattern: /\btreasure\s+hunt\b/i },
  { label: "chase", pattern: /\bchase\b/i },
  { label: "psa 10", pattern: /\bpsa\s*10\b/i },
  { label: "bgs 10", pattern: /\bbgs\s*10\b/i },
];

function cleanLine(value, max = 260) {
  const text = String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

function ensureSentence(text) {
  const clean = cleanLine(text, 300);
  if (!clean) return "";
  return /[.!?]$/.test(clean) ? clean : `${clean}.`;
}

function positiveMoney(value) {
  if (value === null || value === undefined || value === "") return null;
  const cleaned = typeof value === "string" ? value.replace(/[$,\s]/g, "") : value;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

function formatMoney(amount) {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`;
}

function hasRealSoldSource(source) {
  const clean = String(source || "").trim().toLowerCase();
  if (!clean) return false;
  if (NON_REAL_SOLD_SOURCES.has(clean)) return false;
  if (/\b(mock|fake|guess|invented|hallucinated)\b/i.test(clean)) return false;
  return true;
}

function countRealPhotos(item) {
  const urls = new Set();
  const add = (val) => {
    const s = String(val || "").trim();
    if (!s) return;
    if (/^(https?:\/\/|data:image\/|\/)/i.test(s) || /\.(jpe?g|png|webp|gif)$/i.test(s)) {
      urls.add(s);
    }
  };
  for (const field of ["imageUrl", "photoUrl", "image_url", "image", "frontImage", "backImage"]) {
    add(item?.[field]);
  }
  for (const listField of ["photos", "images", "imageUrls", "photoUrls"]) {
    const arr = item?.[listField];
    if (Array.isArray(arr)) {
      for (const entry of arr) {
        if (typeof entry === "string") add(entry);
        else if (entry && typeof entry === "object") add(entry.url || entry.src || entry.path);
      }
    }
  }
  return urls.size;
}

function cleanCondition(raw) {
  const text = cleanLine(String(raw || "").replace(/_/g, " "), 60);
  if (!text) return null;
  if (/^(unknown|n\/a|none|unspecified)$/i.test(text)) return null;
  return text;
}

function extractGrade(item) {
  const fields = item?.cardFields && typeof item.cardFields === "object" ? item.cardFields : item || {};
  const rawGrade = fields.grade ?? item?.grade ?? null;
  const rawCompany = cleanLine(fields.gradingCompany || fields.grader || item?.gradingCompany || item?.grader || "", 20);
  const grade = rawGrade === null || rawGrade === undefined ? "" : String(rawGrade).trim();
  if (grade && /^\d{1,2}(\.\d)?$/.test(grade) && (fields.graded === true || item?.graded === true || rawCompany)) {
    const company = rawCompany.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 8);
    return company ? `${company} ${grade}` : `Grade ${grade}`;
  }
  return null;
}

function extractShippingNote(item) {
  const explicit = cleanLine(
    item?.shippingLine || item?.shipping_line || item?.shippingNote || item?.shipping_note,
    80,
  );
  if (explicit) return explicit;
  if (item?.freeShipping === true || item?.free_shipping === true) return "Free shipping included";
  if (item?.fastShipping === true || item?.shipsFast === true || item?.fast_shipping === true) return "Ships fast";
  return null;
}

/**
 * Extracts strictly verified facts from one real item. Nothing is guessed or invented.
 */
function extractItemFacts(item, index = 0) {
  if (!item || typeof item !== "object") {
    throw new Error(`Item ${index + 1} is required to write a spoken script.`);
  }
  assertListable(item);

  const title = cleanLine(item.title || item.name, 110);
  if (!title) {
    throw new Error(`Item ${index + 1} needs a real title before writing a script.`);
  }

  const category = detectCategory(item);
  const condition = cleanCondition(item.condition);
  const setOrSeries = cleanLine(
    item.set || item.setName || item.set_name || item.series || item.seriesName || item.line || "",
    70,
  ) || null;
  const cardNumber = cleanLine(item.cardNumber || item.card_number || item.number || "", 24) || null;
  const variant = cleanLine(item.variant || item.parallel || item.edition || "", 60) || null;
  const brand = cleanLine(item.brand || item.manufacturer || "", 50) || null;
  const year = item.year != null && /^\d{4}$/.test(String(item.year).trim()) ? String(item.year).trim() : null;
  const grade = extractGrade(item);
  const photoCount = countRealPhotos(item);
  const hasFrontAndBack = Boolean(item.frontImage && item.backImage) || photoCount >= 2;
  const shippingNote = extractShippingNote(item);

  // Price rules (Step 1 + Upgrade 3):
  // - Listing price comes only from seller-provided price/listingPrice.
  // - Sold-comps median is used ONLY when a real sold source returned it.
  const listingPrice = positiveMoney(item.price ?? item.listingPrice ?? item.listing_price);
  const rawSoldMedian = positiveMoney(item.priceMedian ?? item.soldMedian ?? item.soldPrice ?? item.soldCompsMedian);
  const rawSoldSource = cleanLine(item.priceSource || item.soldSource || item.soldCompsSource || "", 60);
  const soldSource = rawSoldMedian != null && hasRealSoldSource(rawSoldSource) ? rawSoldSource : null;
  const soldMedian = soldSource ? rawSoldMedian : null;

  const allowedPrices = [];
  if (listingPrice != null) allowedPrices.push(listingPrice);
  if (soldMedian != null && !allowedPrices.some((p) => Math.abs(p - soldMedian) < 0.01)) {
    allowedPrices.push(soldMedian);
  }

  const sourceCorpus = [
    title,
    condition,
    setOrSeries,
    cardNumber,
    variant,
    brand,
    year,
    grade,
    shippingNote,
    cleanLine(item.description || "", 300),
  ]
    .filter(Boolean)
    .join(" ");

  return {
    id: item.id || item.sku || null,
    title,
    category,
    condition,
    setOrSeries,
    cardNumber,
    variant,
    brand,
    year,
    grade,
    photoCount,
    hasFrontAndBack,
    shippingNote,
    listingPrice,
    soldMedian,
    soldSource,
    allowedPrices,
    sourceCorpus,
  };
}

function countWords(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function estimateSpokenSeconds(text) {
  const wordCount = countWords(text);
  const estimatedSeconds = Number((wordCount / WORDS_PER_SECOND).toFixed(1));
  return { wordCount, estimatedSeconds };
}

function extractMentionedDollarAmounts(text) {
  const amounts = [];
  const str = String(text || "");
  for (const m of str.matchAll(/\$\s*(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)/g)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(n)) amounts.push(n);
  }
  for (const m of str.matchAll(/\b(\d{1,6}(?:\.\d{1,2})?)\s+dollars?\b/gi)) {
    const n = Number(m[1]);
    if (Number.isFinite(n)) amounts.push(n);
  }
  return amounts;
}

function extractJsonObject(text) {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("Empty model answer.");
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    if (start === -1) throw new Error("Model answer did not contain JSON.");
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < candidate.length; i += 1) {
      const ch = candidate[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) return JSON.parse(candidate.slice(start, i + 1));
      }
    }
    throw new Error("Model answer contained invalid JSON.");
  }
}

/**
 * Validates that a candidate script (hook, factsLines, closing) obeys every rule:
 * - No blocked items (Base Set 2 Charizard 4/130)
 * - No compliance violations
 * - No invented rarity, sales, or scarcity claims absent from the real items
 * - No invented prices or dollar numbers
 * - Spoken length sits strictly between 15 and 45 seconds
 */
function validateSpokenScript(candidate, factsList, { minSeconds = MIN_SECONDS, maxSeconds = MAX_SECONDS } = {}) {
  if (!candidate || typeof candidate !== "object") {
    throw new Error("Script candidate must be an object.");
  }
  const hook = ensureSentence(candidate.hook);
  const closing = ensureSentence(candidate.closing);
  const rawFacts = Array.isArray(candidate.factsLines)
    ? candidate.factsLines
    : typeof candidate.facts === "string"
      ? [candidate.facts]
      : [];
  const factsLines = rawFacts.map((line) => ensureSentence(line)).filter(Boolean);

  if (!hook) throw new Error("Script is missing a hook line.");
  if (!factsLines.length) throw new Error("Script is missing item fact lines.");
  if (!closing) throw new Error("Script is missing a closing line.");

  const rawVariants = Array.isArray(candidate.hookVariants) ? candidate.hookVariants : [];
  const hookVariants = [];
  for (const v of [hook, ...rawVariants]) {
    const clean = ensureSentence(v);
    if (clean && !hookVariants.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      hookVariants.push(clean);
    }
  }

  const lines = [hook, ...factsLines, closing];
  const spokenText = lines.join(" ");
  const allText = [...hookVariants, ...factsLines, closing].join(" ");

  // Hard block check on the generated wording too.
  assertListable({ title: allText, description: allText });

  const compliance = complianceCheck(allText);
  if (!compliance.ok) {
    throw new Error(`Script failed compliance check: ${compliance.hits.map((h) => h.term).join(", ")}`);
  }

  const combinedSource = factsList.map((f) => f.sourceCorpus).join(" ");
  for (const check of UNSUPPORTED_CLAIM_CHECKS) {
    if (check.pattern.test(allText) && !check.pattern.test(combinedSource)) {
      throw new Error(`Script invented unsupported claim "${check.label}".`);
    }
  }

  // Reject invented sales-count claims like "12 sold" unless present in source.
  if (/\b\d+\s+sold\b/i.test(allText) && !/\b\d+\s+sold\b/i.test(combinedSource)) {
    throw new Error("Script invented a sales count.");
  }

  const allowedPrices = factsList.flatMap((f) => f.allowedPrices);
  const mentionedPrices = extractMentionedDollarAmounts(allText);
  if (allowedPrices.length === 0 && mentionedPrices.length > 0) {
    throw new Error("Script mentioned a price when the item has no verified price.");
  }
  for (const amount of mentionedPrices) {
    const matchesReal = allowedPrices.some((real) => Math.abs(real - amount) < 0.01);
    if (!matchesReal) {
      throw new Error(`Script mentioned an unverified price ($${amount}).`);
    }
  }

  // Reject unverified "worth $" or "valued at $" claims even if a real price exists.
  if (/\b(?:worth|valued\s+at|appraised\s+at|retails?\s+for)\b/i.test(allText)) {
    throw new Error("Script made an appraisal or retail value claim.");
  }

  const { wordCount, estimatedSeconds } = estimateSpokenSeconds(spokenText);
  if (estimatedSeconds < minSeconds || estimatedSeconds > maxSeconds) {
    throw new Error(
      `Script length ${estimatedSeconds}s (${wordCount} words) is outside the ${minSeconds}-${maxSeconds}s range.`,
    );
  }

  return {
    hook,
    hookVariants,
    factsLines,
    closing,
    lines,
    spokenText,
    wordCount,
    estimatedSeconds,
  };
}

function buildHookVariants(factsList, mode, channel) {
  const first = factsList[0];
  const category = first.category;
  const niche = String(channel?.niche || category || "other").toLowerCase();

  if (mode === "roundup") {
    const count = factsList.length;
    if (niche === "cards" || category === "cards") {
      return [
        `Here are ${count} trading cards going out from the desk today.`,
        `Take a quick look at ${count} real cards we just pulled for this roundup.`,
        `Let's run through ${count} cards in this week's lineup, starting with ${first.title}.`,
      ];
    }
    if (niche === "diecast" || category === "diecast") {
      return [
        `Here are ${count} die-cast picks rolling onto the table today.`,
        `Take a quick look at ${count} die-cast cars from this week's lineup.`,
        `Let's walk through ${count} real die-cast finds, starting with ${first.title}.`,
      ];
    }
    return [
      `Here are ${count} real finds from the shop lineup today.`,
      `Take a quick look at ${count} items we pulled together for this roundup.`,
      `Let's walk through ${count} pieces from this drop, starting with ${first.title}.`,
    ];
  }

  // Single item hooks — grounded strictly in real title / category.
  if (niche === "cards" || category === "cards") {
    return [
      `Take a close look at this card: ${first.title}.`,
      `Here is a fresh card on the desk today: ${first.title}.`,
      `Let's check out the real details on ${first.title}.`,
    ];
  }
  if (niche === "diecast" || category === "diecast") {
    return [
      `Check out what just rolled onto the table: ${first.title}.`,
      `Here is a closer look at ${first.title}.`,
      `Let's look over the real details on ${first.title}.`,
    ];
  }
  return [
    `Take a closer look at ${first.title}.`,
    `Here is a real look at ${first.title} from our current stock.`,
    `Let's walk through the details on ${first.title}.`,
  ];
}

function factSentenceForItem(facts, index, isRoundup) {
  const bits = [];
  if (isRoundup) {
    bits.push(`Number ${index + 1} is ${facts.title}`);
  } else {
    const setBits = [];
    if (facts.year) setBits.push(facts.year);
    if (facts.brand && !facts.title.toLowerCase().includes(facts.brand.toLowerCase())) {
      setBits.push(facts.brand);
    }
    if (facts.setOrSeries) {
      setBits.push(facts.cardNumber ? `${facts.setOrSeries}, number ${facts.cardNumber}` : facts.setOrSeries);
    } else if (facts.cardNumber) {
      setBits.push(`card number ${facts.cardNumber}`);
    }
    if (facts.variant && !facts.title.toLowerCase().includes(facts.variant.toLowerCase())) {
      setBits.push(facts.variant);
    }
    if (setBits.length) {
      bits.push(`This piece is from ${setBits.join(", ")}`);
    } else {
      bits.push(`What you see on screen is the actual ${facts.title} in hand`);
    }
  }

  if (facts.grade) {
    bits.push(`graded ${facts.grade}`);
  }
  if (facts.condition) {
    bits.push(`listed in ${facts.condition} condition`);
  }
  if (facts.listingPrice != null) {
    bits.push(`listed at ${formatMoney(facts.listingPrice)}`);
  } else if (facts.soldMedian != null && facts.soldSource) {
    bits.push(`with recent ${facts.soldSource} data around ${formatMoney(facts.soldMedian)}`);
  }
  if (!isRoundup && facts.shippingNote) {
    bits.push(facts.shippingNote.toLowerCase());
  }

  return ensureSentence(bits.join(", "));
}

function photoLineFor(factsList, mode) {
  if (mode === "roundup") {
    const totalPhotos = factsList.reduce((sum, f) => sum + f.photoCount, 0);
    if (totalPhotos >= factsList.length) {
      return "Every photo you see here is of the actual item in stock, with no stock stand-ins or edited shots.";
    }
    return "Every detail shared here comes straight from the real items in stock right now.";
  }
  const f = factsList[0];
  if (f.hasFrontAndBack) {
    return `You can inspect ${f.photoCount} real photos of this exact item, front and back, so you know what arrives.`;
  }
  if (f.photoCount === 1) {
    return "The photo on screen shows the exact item you get, straight from our desk with no edits.";
  }
  return "Every detail shared here comes straight from the real item record in our shop.";
}

function closingLineFor(factsList, mode) {
  const hasSoldComps = factsList.some((f) => f.soldMedian != null && f.soldSource);
  if (mode === "roundup") {
    return hasSoldComps
      ? "Check the links below for each item's full listing and real photos, and remember sold figures are references only."
      : "Check the links below to see each item's full listing, real photos, and current availability.";
  }
  return hasSoldComps
    ? "Check the listing link below for full photos and details, and remember sold figures are references only, not appraisals."
    : "Check the listing link below to inspect the full photos and details, and follow the channel for the next drop.";
}

/**
 * Plain deterministic fallback template — always 15 to 45 seconds, strictly
 * grounded in real item fields, zero invented prices/rarity/sales.
 */
function buildTemplateScript(items, opts = {}) {
  const itemList = normalizeItemsInput(items);
  const factsList = itemList.map((it, i) => extractItemFacts(it, i));
  const mode = resolveMode(factsList, opts.mode);
  const hookVariants = buildHookVariants(factsList, mode, opts.channel);
  const pickedIdx = Number.isInteger(opts.hookVariantIndex) && opts.hookVariantIndex >= 0 && opts.hookVariantIndex < hookVariants.length
    ? opts.hookVariantIndex
    : 0;
  const hook = hookVariants[pickedIdx];

  const factsLines = [];
  if (mode === "roundup") {
    for (let i = 0; i < factsList.length; i += 1) {
      factsLines.push(factSentenceForItem(factsList[i], i, true));
    }
    factsLines.push(photoLineFor(factsList, mode));
  } else {
    const f = factsList[0];
    factsLines.push(factSentenceForItem(f, 0, false));
    if (f.listingPrice != null && f.soldMedian != null && f.soldSource) {
      factsLines.push(
        ensureSentence(`Recent ${f.soldSource} comps are around ${formatMoney(f.soldMedian)}, shared as a reference only`),
      );
    }
    factsLines.push(photoLineFor(factsList, mode));
  }

  const closing = closingLineFor(factsList, mode);

  // Ensure word count sits cleanly inside [MIN_WORDS, MAX_WORDS] (15-45s).
  let lines = [hook, ...factsLines, closing];
  let { wordCount } = estimateSpokenSeconds(lines.join(" "));
  if (wordCount < MIN_WORDS) {
    factsLines.push("Everything shown is checked straight from our inventory before it goes up, so what you see is what ships.");
    lines = [hook, ...factsLines, closing];
    ({ wordCount } = estimateSpokenSeconds(lines.join(" ")));
  }
  // If a 6-item roundup with long titles ever exceeds MAX_WORDS, trim per-item
  // titles compactly while keeping all items and real facts truthful.
  if (wordCount > MAX_WORDS && mode === "roundup") {
    const trimmedFacts = factsList.map((f, i) => {
      const shortTitle = f.title.split(/\s+/).slice(0, 6).join(" ");
      const priceBit = f.listingPrice != null ? ` at ${formatMoney(f.listingPrice)}` : "";
      const condBit = f.condition ? `, ${f.condition}` : "";
      return ensureSentence(`Number ${i + 1}: ${shortTitle}${condBit}${priceBit}`);
    });
    factsLines.splice(0, factsLines.length, ...trimmedFacts);
  }

  const validated = validateSpokenScript({ hook, hookVariants, factsLines, closing }, factsList);
  return {
    mode,
    ...validated,
    generatedBy: "local-template",
    provider: null,
    model: null,
    factsUsed: factsList.map(publicFactsSummary),
    fallbackReason: opts.fallbackReason || null,
  };
}

function publicFactsSummary(f) {
  return {
    id: f.id,
    title: f.title,
    category: f.category,
    condition: f.condition,
    setOrSeries: f.setOrSeries,
    cardNumber: f.cardNumber,
    variant: f.variant,
    grade: f.grade,
    listingPrice: f.listingPrice,
    soldMedian: f.soldMedian,
    soldSource: f.soldSource,
    photoCount: f.photoCount,
    shippingNote: f.shippingNote,
  };
}

function normalizeItemsInput(input) {
  const arr = Array.isArray(input) ? input : input ? [input] : [];
  if (arr.length === 0) {
    throw new Error("At least one real item is required to write a spoken script.");
  }
  if (arr.length > MAX_ROUNDUP_ITEMS) {
    throw new Error(`A roundup script supports at most ${MAX_ROUNDUP_ITEMS} items. You passed ${arr.length}.`);
  }
  return arr;
}

function resolveMode(factsList, requestedMode) {
  if (requestedMode === "single" || requestedMode === "roundup") return requestedMode;
  return factsList.length > 1 ? "roundup" : "single";
}

function buildScriptPrompt(factsList, { mode, channel, targetSeconds = DEFAULT_SECONDS } = {}) {
  const clampedSeconds = Math.max(MIN_SECONDS, Math.min(MAX_SECONDS, Math.round(Number(targetSeconds) || DEFAULT_SECONDS)));
  const targetWords = Math.round(clampedSeconds * WORDS_PER_SECOND);
  const channelLabel = channel?.name ? `${channel.name} (${channel.niche || factsList[0].category})` : factsList[0].category;

  const itemLines = factsList.map((f, i) => {
    const fields = [`title: ${f.title}`];
    if (f.setOrSeries) fields.push(`set/series: ${f.setOrSeries}`);
    if (f.cardNumber) fields.push(`number: ${f.cardNumber}`);
    if (f.variant) fields.push(`variant: ${f.variant}`);
    if (f.year) fields.push(`year: ${f.year}`);
    if (f.brand) fields.push(`brand: ${f.brand}`);
    if (f.grade) fields.push(`grade: ${f.grade}`);
    if (f.condition) fields.push(`condition: ${f.condition}`);
    if (f.listingPrice != null) fields.push(`seller listing price: ${formatMoney(f.listingPrice)}`);
    if (f.soldMedian != null && f.soldSource) {
      fields.push(`recent sold comp (${f.soldSource}, reference only): ${formatMoney(f.soldMedian)}`);
    }
    if (f.listingPrice == null && f.soldMedian == null) {
      fields.push("price: NONE PROVIDED — DO NOT MENTION ANY PRICE OR DOLLAR AMOUNT");
    }
    if (f.shippingNote) fields.push(`shipping: ${f.shippingNote}`);
    fields.push(`real photos supplied: ${f.photoCount}`);
    return `Item ${i + 1}: ${fields.join(" | ")}`;
  });

  const system = [
    "You write short, plainspoken YouTube narration scripts for a real collectibles shop.",
    "STRICT TRUTH RULES:",
    "- Use ONLY the item facts supplied below.",
    "- NEVER invent prices, dollar values, rarity, scarcity, grading, condition, or sales counts.",
    "- Do NOT use words like rare, ultra rare, grail, mint, 1st edition, chase, sold out, investment, or guaranteed unless that exact detail is in the supplied item facts.",
    "- If an item says price: NONE PROVIDED, do NOT mention any price or dollar figure anywhere.",
    "- Keep the closing line plain and honest (point viewers to the listing link/photos).",
    "- Return STRICT JSON only, with no markdown fences or commentary.",
  ].join("\n");

  const prompt = [
    `Write a ${mode === "roundup" ? `${factsList.length}-item roundup` : "single-item"} spoken script for channel: ${channelLabel}.`,
    `Target length: about ${clampedSeconds} seconds (~${targetWords} words). Total spoken words MUST be between ${MIN_WORDS} and ${MAX_WORDS} words (15 to 45 seconds at 2.5 words/second).`,
    "Structure: hook line first, then 2 to 5 concise fact lines, then 1 plain closing line.",
    "Also provide 3 distinct truthful opening lines in hookVariants (with hook matching hookVariants[0]).",
    "",
    "REAL ITEM FACTS:",
    ...itemLines,
    "",
    'Return ONLY JSON in this exact shape: {"hook":"...","hookVariants":["...","...","..."],"factsLines":["...","..."],"closing":"..."}',
  ].join("\n");

  return { system, prompt };
}

function loadProviderRouter() {
  try {
    // Statically resolvable by Next.js/webpack and load-ts.js; gracefully returns
    // null in plain Node scripts that do not register a .ts require hook.
    return require("./assistant/providerRouter");
  } catch {
    return null;
  }
}

/**
 * Swap the active opening line to one of the generated hookVariants (Upgrade 1).
 */
function selectHookVariant(script, index) {
  if (!script || !Array.isArray(script.hookVariants) || script.hookVariants.length === 0) {
    throw new Error("Script has no hook variants to select.");
  }
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= script.hookVariants.length) {
    throw new Error(`Pick a hook variant between 0 and ${script.hookVariants.length - 1}.`);
  }
  const hook = script.hookVariants[idx];
  const lines = [hook, ...(script.factsLines || []), script.closing].filter(Boolean);
  const spokenText = lines.join(" ");
  const { wordCount, estimatedSeconds } = estimateSpokenSeconds(spokenText);
  return {
    ...script,
    hook,
    selectedHookIndex: idx,
    lines,
    spokenText,
    wordCount,
    estimatedSeconds,
  };
}

/**
 * Main Step 1 entry point: writes a 15-45s spoken script from one real item or
 * a roundup using the existing free model router (lib/assistant/providerRouter.ts),
 * falling back cleanly to the plain local template when no model answers.
 */
async function writeSpokenScript({
  items,
  item,
  channel = null,
  mode = null,
  targetSeconds = DEFAULT_SECONDS,
  hookVariantIndex = 0,
  generateText = null,
  providerOptions = {},
  fetchImpl = undefined,
  env = undefined,
} = {}) {
  const itemList = normalizeItemsInput(items || item);
  // Enforce Base Set 2 Charizard 4/130 block and real-item validation up front.
  const factsList = itemList.map((it, i) => extractItemFacts(it, i));
  const resolvedMode = resolveMode(factsList, mode);

  const fallback = buildTemplateScript(itemList, {
    channel,
    mode: resolvedMode,
    hookVariantIndex,
  });

  const router = typeof generateText === "function" ? null : loadProviderRouter();
  const askModel = typeof generateText === "function" ? generateText : router?.generateText;
  if (typeof askModel !== "function") {
    return {
      ...fallback,
      fallbackReason: "Free model router not loaded in this runtime; used plain template.",
    };
  }

  const { system, prompt } = buildScriptPrompt(factsList, {
    mode: resolvedMode,
    channel,
    targetSeconds,
  });

  const parseAndValidate = (rawText) => {
    const parsed = extractJsonObject(rawText);
    const validated = validateSpokenScript(parsed, factsList);
    // Guarantee at least 3 hook variants (fill from truthful template if model gave fewer).
    const variants = [...validated.hookVariants];
    for (const v of fallback.hookVariants) {
      if (variants.length >= 3) break;
      if (!variants.some((x) => x.toLowerCase() === v.toLowerCase())) variants.push(v);
    }
    return { ...validated, hookVariants: variants.slice(0, 3) };
  };

  try {
    const aiResult = await askModel(
      {
        system,
        prompt,
        temperature: 0.4,
        maxTokens: 600,
      },
      {
        ...providerOptions,
        ...(fetchImpl ? { fetchImpl } : {}),
        ...(env ? { env } : {}),
        // Hard rule: never use paid providers.
        freeOnly: true,
        allowPaid: false,
        validateText: (text) => parseAndValidate(text),
      },
    );

    const validated = parseAndValidate(aiResult?.text);
    let result = {
      mode: resolvedMode,
      ...validated,
      generatedBy: aiResult?.provider ? `provider:${aiResult.provider}` : "model",
      provider: aiResult?.provider || null,
      model: aiResult?.model || null,
      factsUsed: factsList.map(publicFactsSummary),
      fallbackReason: null,
    };
    if (Number.isInteger(hookVariantIndex) && hookVariantIndex > 0 && hookVariantIndex < result.hookVariants.length) {
      result = selectHookVariant(result, hookVariantIndex);
    }
    return result;
  } catch (err) {
    return {
      ...fallback,
      fallbackReason: String(err?.message || err || "No free model answered.").slice(0, 220),
    };
  }
}

module.exports = {
  MIN_SECONDS,
  MAX_SECONDS,
  DEFAULT_SECONDS,
  WORDS_PER_SECOND,
  MIN_WORDS,
  MAX_WORDS,
  MAX_ROUNDUP_ITEMS,
  hasRealSoldSource,
  extractItemFacts,
  estimateSpokenSeconds,
  extractMentionedDollarAmounts,
  validateSpokenScript,
  buildTemplateScript,
  buildScriptPrompt,
  selectHookVariant,
  writeSpokenScript,
};
