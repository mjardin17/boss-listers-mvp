// lib/intake/pipeline.ts
// The bosses an item walks through, one stage per call so a page or a timer
// can keep it moving: Identify (looks at the photos) -> Listing (writes it)
// -> Price (real listed prices only) -> Draft (saved, not live) -> Review.
// Nothing here posts anywhere. Josh approves in the Lounge first.

import { extractJson, generateText, type AiProviderId, type AiRequest, type AiResult, type ProviderOptions } from "../assistant/providerRouter";
import { lessonsForPrompt, type Lesson } from "../buddy/lessons";
import { cleanItemCount, cleanPieces, groupPriceFromPieces, groupPriceFromUnit, overlayEdits, piecesAreRepeats, suggestListingShape, type SeenPiece } from "./batchPlan";
import { getItem, listItems, updateItem, withLog, type IntakeItem, type IntakeStage } from "./store";

export type GradeLadderInput = { fields: Record<string, unknown> | null; identityStatus: string | null };

export type IntakeDeps = {
  /** Fetches a photo and returns it ready for a vision model. */
  fetchPhoto: (url: string) => Promise<{ mediaType: string; base64: string }>;
  /** Real asking prices for a title, or null when no data exists. */
  priceLookup: (title: string) => Promise<{ median: number; low: number; high: number; count: number } | null>;
  /** Saves an inactive draft product and returns its sku. */
  saveDraft: (tenantId: string, item: IntakeItem) => Promise<string>;
  /** Evidence-scored card identification. Optional; the photo prompt is the fallback. */
  identifyCard?: (images: { mediaType: string; base64: string }[]) => Promise<{ status?: string; confidenceScore?: number; fields?: Record<string, unknown>; error?: string; itemCount?: number; samePicture?: boolean }>;
  /** PSA 10 / 9 / 8 / raw quotes. Must not invent a number. */
  gradeLadder?: (input: GradeLadderInput) => Promise<Record<string, unknown> | null>;
  ai?: (request: AiRequest, options?: ProviderOptions) => Promise<AiResult>;
  lessons?: Lesson[];
  /** Free models only unless Josh turned paid buddies on in Buddy Lounge. */
  allowPaid?: boolean;
};

const MIN_CONFIDENCE = 0.55;
const MAX_PHOTOS_SEEN = 8;
const PAID_HELD: AiProviderId[] = ["openai", "anthropic"];
const NEXT: Record<IntakeStage, IntakeStage> = { identify: "listing", listing: "price", price: "draft", draft: "review", review: "review" };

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

const COUNT_FIELDS = `"itemCount":1,"samePicture":false,"pieces":[{"name":"one distinct item","count":1}]`;
const COUNT_RULE = `itemCount is how many separate physical items are in these photos (use 1 when it is one item). samePicture is true only when itemCount is more than 1 and those items appear together in the same photo. pieces lists each distinct item you can actually see. count is how many copies of THAT item. Use count greater than 1 only when they are the same item repeated. Different items must have different names. Do not invent a name you cannot see.`;

function contentsFromRead(title: string, itemCount: number, samePicture: boolean, rawPieces: unknown): { contents: SeenPiece[] | null; repeated: boolean; quantity: number; unidentified: number } {
  const named = cleanPieces(rawPieces);
  if (named.length > 1 || piecesAreRepeats(named)) {
    const quantity = named.reduce((sum, piece) => sum + piece.count, 0);
    return { contents: named, repeated: piecesAreRepeats(named), quantity, unidentified: 0 };
  }
  if (samePicture && itemCount > 1) {
    return { contents: [{ name: title, count: itemCount }], repeated: true, quantity: itemCount, unidentified: 0 };
  }
  if (named.length === 1) return { contents: named, repeated: false, quantity: named[0].count, unidentified: 0 };
  return { contents: null, repeated: false, quantity: 1, unidentified: 0 };
}

function shapeFor(tenantId: string, item: IntakeItem, quantity: number, samePicture: boolean) {
  if (item.listingShapeChosen && item.listingShape) {
    return { listingShape: item.listingShape, listingShapeReason: item.listingShapeReason, quantity: item.edits?.quantity || quantity, samePicture };
  }
  const batchGroups = item.batchId ? listItems(tenantId).filter((row) => row.batchId === item.batchId).length : 1;
  const suggestion = suggestListingShape({ quantityInPhotos: quantity, samePicture, batchGroups });
  return { listingShape: suggestion.shape, listingShapeReason: suggestion.reason, quantity, samePicture };
}

function fromCardResult(item: IntakeItem, result: { status?: string; confidenceScore?: number; fields?: Record<string, unknown>; error?: string; itemCount?: number; samePicture?: boolean }) {
  const fields = result.fields || {};
  const name = text(fields.player, 120);
  const number = text(fields.cardNumber, 20);
  if (!name && !number) throw new Error(result.error || "The buddy could not read the card.");
  const title = text([fields.year, fields.set, name, number ? `#${number}` : "", fields.rarity, fields.holo === true ? "Holo" : fields.reverseHolo === true ? "Reverse holo" : ""].filter(Boolean).join(" "), 120);
  const confidence = Math.min(Math.max((Number(result.confidenceScore) || 0) / 100, 0), 1);
  const condition = text(fields.conditionNotes, 40) || (fields.graded ? text(`${fields.gradingCompany || ""} ${fields.grade || ""}`, 40) : "used");
  const card = {
    name: name || null,
    set: text(fields.set, 80) || null,
    cardNumber: number || null,
    rarity: text(fields.rarity, 40) || null,
    holo: fields.holo === true ? true : fields.holo === false ? false : null,
    reverseHolo: fields.reverseHolo === true ? true : fields.reverseHolo === false ? false : null,
    condition: condition || null,
  };
  return {
    draft: overlayEdits({
      ...item.draft,
      title: title || name || `Card #${number}`,
      brand: text(fields.manufacturer, 60) || "Pokemon",
      category: "Pokemon cards",
      condition,
      flaws: fields.conditionNotes ? [text(fields.conditionNotes, 80)] : [],
      confidence,
    }, item.edits),
    card,
    cardFields: fields,
    cardStatus: result.status || "needs_review",
    ...(() => {
      const count = cleanItemCount(result.itemCount);
      const together = result.samePicture === true && count > 1;
      if (!together) return { quantity: item.edits?.quantity || 1, samePicture: false, contents: null, repeated: false, unidentified: 0 };
      // One identified card plus other cards in the same photo. Do not price the others as copies of this one.
      return {
        quantity: item.edits?.quantity || count,
        samePicture: true,
        contents: [{ name: title || name || `Card #${number}`, count: 1 }],
        repeated: false,
        unidentified: count - 1,
      };
    })(),
    note: `Card "${title || name}" (${result.status || "unread"}, score ${result.confidenceScore || 0}).${card.rarity ? ` Rarity ${card.rarity}.` : ""}${card.holo === true ? " Holo." : card.holo === false ? " Not holo." : ""}`,
    provider: "card-identification",
  };
}

async function identify(item: IntakeItem, deps: IntakeDeps) {
  const ai = deps.ai || generateText;
  const images = await Promise.all(item.photos.slice(0, MAX_PHOTOS_SEEN).map((u) => deps.fetchPhoto(u)));
  if ((item.mode || "listing") === "pokemon" && deps.identifyCard) {
    const result = await deps.identifyCard(images);
    const missingKey = /not configured|No card AI/i.test(String(result?.error || ""));
    if (result && result.status && result.status !== "unknown") return fromCardResult(item, result);
    if (result?.error && !missingKey) throw new Error(result.error);
  }
  const pokemon = (item.mode || "listing") === "pokemon";
  const result = await ai(
    {
      system: pokemon
        ? "You identify one Pokémon card from its photos. Only report what you can read. Never guess a name, set, number, or rarity. Answer with one JSON object."
        : "You identify physical items for a reseller from photos. Never guess a brand you cannot see. If one photo shows several different items, name each one. Answer with one JSON object.",
      prompt: pokemon
        ? `These ${images.length} photos show Pokémon cards.${lessonsBlock(deps)}
Read only what is printed. Return {"title":"","brand":"Pokemon","category":"Pokemon cards","condition":"what you can see, or used","flaws":[],"confidence":0.0,"notes":"",${COUNT_FIELDS},"card":{"name":null,"set":null,"cardNumber":null,"rarity":null,"holo":null,"condition":null}}. ${COUNT_RULE} holo is true, false, or null. Leave a card field null when you cannot see it.`
        : `These ${images.length} photos are one upload.${lessonsBlock(deps)}\nGo through the photos one at a time, in order, and note any flaw in each before you decide (the back and edges matter as much as the front). Flaws to look for: cracked, bent or torn boxes or windows, dents, scuffs, missing pieces, stains, yellowing. List each one you can actually see in "flaws" (empty list only if you see none). Packaging damage still counts, so a sealed item with a cracked box is not "like new" without saying so.
Return {"title":"","brand":null,"category":"","condition":"new|like-new|used|for-parts","photo_checks":["photo 1: flaws seen or none","photo 2: ..."],"flaws":["each visible flaw, short"],"confidence":0.0,"notes":"what you can and cannot tell",${COUNT_FIELDS}} where confidence is 0 to 1. ${COUNT_RULE}`,
      images, temperature: 0.2, maxTokens: 700,
    },
    { hold: hold(Boolean(deps.allowPaid)) },
  );
  const p: any = extractJson(result.text);
  const title = text(p?.title, 120);
  if (!title) throw new Error(pokemon ? "The buddy could not read the card." : "The buddy could not tell what the item is.");
  const confidence = Math.min(Math.max(Number(p?.confidence) || 0, 0), 1);
  const count = cleanItemCount(p?.itemCount);
  const samePicture = p?.samePicture === true && count > 1;
  const seen = contentsFromRead(title, count, samePicture, p?.pieces);
  const cardRaw = p?.card && typeof p.card === "object" ? p.card : null;
  const card = pokemon && cardRaw ? {
    name: text(cardRaw.name, 80) || null,
    set: text(cardRaw.set, 80) || null,
    cardNumber: text(cardRaw.cardNumber, 20) || null,
    rarity: text(cardRaw.rarity, 40) || null,
    holo: cardRaw.holo === true ? true : cardRaw.holo === false ? false : null,
    reverseHolo: null,
    condition: text(cardRaw.condition, 40) || null,
  } : null;
  const cardFields = card ? {
    player: card.name, set: card.set, cardNumber: card.cardNumber, rarity: card.rarity, holo: card.holo, reverseHolo: null, graded: false,
  } : null;
  // A loose photo read is never treated as a confirmed identity, so it is not priced until Josh says the card is right.
  const cardStatus = card && (card.name || card.cardNumber) ? "needs_review" : pokemon ? "unknown" : null;
  return {
    draft: overlayEdits({ ...item.draft, title, brand: text(p?.brand, 60) || null, category: text(p?.category, 60) || null, condition: text(p?.condition, 40) || null, flaws: list(p?.flaws, 8), confidence }, item.edits),
    card, cardFields, cardStatus,
    quantity: item.edits?.quantity || seen.quantity,
    samePicture: samePicture || seen.quantity > 1,
    contents: seen.contents,
    repeated: seen.repeated,
    unidentified: seen.unidentified,
    note: `Identified "${title}" (${Math.round(confidence * 100)}% sure).${seen.contents && seen.contents.length > 1 ? ` Different items: ${seen.contents.map((piece) => piece.count > 1 ? `${piece.name} × ${piece.count}` : piece.name).join(", ")}.` : samePicture ? ` ${count} copies of the same item.` : ""}${flawsOf(p) ? ` Flaws seen: ${flawsOf(p)}.` : " No flaws seen."} ${text(p?.notes, 120)}`,
    provider: result.provider,
  };
}

async function writeListing(item: IntakeItem, deps: IntakeDeps) {
  if (item.mode === "pokemon" && item.card) {
    const card = item.card;
    const bits = [card.name, card.set, card.cardNumber ? `#${card.cardNumber}` : null, card.rarity, card.holo === true ? "Holo" : card.holo === false ? "Not holo" : null, card.condition].filter(Boolean);
    const description = `${bits.join(". ")}. Read from the photos. Check the name, set, and number before you list it.`;
    return {
      draft: overlayEdits({ ...item.draft, description: description.slice(0, 1500) }, item.edits),
      note: "Wrote the card description from the fields read off the photos.",
      provider: undefined,
    };
  }
  const ai = deps.ai || generateText;
  const result = await ai(
    {
      system: "You write honest resale listings. Use only what is known about the item. Do not invent measurements, flaws or accessories. Answer with one JSON object.",
      prompt: `Item: ${JSON.stringify({ title: item.draft.title, brand: item.draft.brand, category: item.draft.category, condition: item.draft.condition, flaws: item.draft.flaws || [] })}${lessonsBlock(deps)}
Every flaw listed MUST be stated plainly in the description. Buyers must not be surprised.\nReturn {"title":"under 80 characters","description":"short, plain, honest","features":[],"tags":[]}.`,
      temperature: 0.4, maxTokens: 700,
    },
    { hold: hold(Boolean(deps.allowPaid)) },
  );
  const p: any = extractJson(result.text);
  const description = text(p?.description, 1500);
  if (!description) throw new Error("The buddy wrote an empty listing.");
  return {
    draft: overlayEdits({ ...item.draft, title: text(p?.title, 80) || item.draft.title, description, features: list(p?.features), tags: list(p?.tags) }, item.edits),
    note: "Wrote the title and description.",
    provider: result.provider,
  };
}

function mixedContents(item: IntakeItem): boolean {
  return item.repeated !== true && Array.isArray(item.contents) && item.contents.length > 1;
}

async function checkPrice(item: IntakeItem, deps: IntakeDeps) {
  const count = item.quantity || 1;
  if (item.edits && item.edits.price != null) {
    if (mixedContents(item)) {
      return {
        price: { suggested: item.edits.price, basis: "manual" as const, note: "Price you typed for the listing. It was not multiplied by the number of items." },
        groupPrice: item.groupPrice,
        gradeLadder: null,
        note: "Using the price you typed. The group total stays the sum of each item.",
      };
    }
    const groupPrice = groupPriceFromUnit(item.edits.price, count, "the price you typed");
    return {
      price: { suggested: item.edits.price, basis: "manual" as const, note: "Price you typed." },
      groupPrice,
      gradeLadder: null,
      note: "Using the price you typed.",
    };
  }
  if ((item.mode || "listing") === "pokemon") {
    const priced = item.cardStatus === "confirmed" || item.cardStatus === "likely";
    const gradeLadder = priced && deps.gradeLadder
      ? await deps.gradeLadder({ fields: item.cardFields, identityStatus: item.cardStatus })
      : null;
    const note = priced
      ? "Grade prices are listed by source. No single price was chosen."
      : "Card identity is not confirmed, so nothing was priced.";
    const groupPrice = item.unidentified > 0
      ? groupPriceFromPieces(
        (item.contents || []).map((piece) => ({ ...piece, amount: null, note: "No single card price was chosen from the grade list." })),
        { unidentified: item.unidentified },
      )
      : groupPriceFromUnit(null, count);
    return {
      price: { suggested: null, basis: "none" as const, note },
      gradeLadder,
      groupPrice,
      note,
    };
  }
  if (mixedContents(item) || item.unidentified > 0) {
    const pieces = [];
    for (const piece of item.contents || []) {
      let found: { median: number; low: number; high: number; count: number } | null = null;
      try {
        found = await deps.priceLookup(piece.name);
      } catch {
        found = null;
      }
      pieces.push({
        name: piece.name,
        count: piece.count,
        amount: found ? found.median : null,
        note: found
          ? `${found.count} live eBay listings, $${found.low} to $${found.high}, median $${found.median}. Asking prices, not sold prices.`
          : "No real listed prices found. No price was guessed.",
      });
    }
    const groupPrice = groupPriceFromPieces(pieces, { unidentified: item.unidentified });
    return {
      price: { suggested: null, basis: "none" as const, note: "These are different items, so there is no single price. Each one is priced on its own." },
      groupPrice,
      gradeLadder: null,
      note: groupPrice.note,
    };
  }
  const found = await deps.priceLookup(item.draft.title || "");
  if (!found) {
    return {
      price: { suggested: null, basis: "none" as const, note: "No real listed prices found. You set the price." },
      groupPrice: groupPriceFromUnit(null, count),
      gradeLadder: null,
      note: "No real price data, so no price guessed.",
    };
  }
  const one = count > 1 ? ` One item is $${found.median}.` : "";
  return {
    price: { suggested: found.median, basis: "real-data" as const, note: `${found.count} live eBay listings, $${found.low} to $${found.high}, median $${found.median}.${one} Asking prices, not sold prices.` },
    groupPrice: groupPriceFromUnit(found.median, count, `${found.count} live eBay asking prices`),
    gradeLadder: null,
    note: `Median asking price $${found.median} from ${found.count} live listings.${one}`,
  };
}

function nextStage(item: IntakeItem): IntakeStage {
  if ((item.mode || "listing") === "inventory" && item.stage === "identify") return "draft";
  return NEXT[item.stage];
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
      const shaped = shapeFor(tenantId, item, r.quantity ?? item.quantity ?? 1, Boolean(r.samePicture));
      change = {
        draft: r.draft, ...shaped,
        contents: r.contents ?? null,
        repeated: r.repeated === true,
        unidentified: r.unidentified ?? 0,
        ...(r.card !== undefined ? { card: r.card, cardFields: r.cardFields ?? null, cardStatus: r.cardStatus ?? null } : {}),
      };
      note = r.note; provider = r.provider; boss = "Identify boss";
    } else if (item.stage === "listing") {
      const r = await writeListing(item, deps);
      change = { draft: r.draft }; note = r.note; provider = r.provider; boss = "Listing boss";
    } else if (item.stage === "price") {
      const r = await checkPrice(item, deps);
      change = { price: r.price, groupPrice: r.groupPrice ?? null, ...(r.gradeLadder ? { gradeLadder: r.gradeLadder } : {}) };
      note = r.note; boss = "Price boss";
    } else if (item.stage === "draft") {
      const sku = await deps.saveDraft(tenantId, item);
      const filed = item.mode === "inventory" || item.disposition === "inventory";
      change = { sku };
      note = filed ? `Saved to inventory (${sku}). Not listed.` : `Saved as a draft (${sku}). Not live.`;
      boss = "Draft boss";
    }
    const stage = nextStage(item);
    const cardUnconfirmed = item.stage === "identify" && (item.mode === "pokemon" || change.cardStatus) && change.cardStatus && !["confirmed", "likely"].includes(String(change.cardStatus));
    const lowConfidence = item.stage === "identify" && ((change.draft?.confidence ?? 1) < MIN_CONFIDENCE || Boolean(cardUnconfirmed));
    const done = stage === "review";
    const filed = (item.mode === "inventory" || item.disposition === "inventory") && item.stage === "draft";
    const status = lowConfidence ? "needs_ok" : filed ? "approved" : done ? "needs_ok" : "queued";
    const liveNote = done && item.disposition === "live" ? " Going live still needs your OK on the listing page." : "";
    const extra = lowConfidence ? " Not sure enough. Please check it." : filed ? " In inventory, not listed." : done ? ` Ready for your OK.${liveNote}` : "";
    return updateItem(tenantId, id, (cur) => ({ ...change, stage, status, error: null, log: withLog(cur, boss, note + extra, provider) }));
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : "Unknown problem";
    return updateItem(tenantId, id, (cur) => ({ status: "stuck", error: reason.slice(0, 300), log: withLog(cur, `${item.stage} boss`, `Stuck: ${reason}`) }));
  }
}

/** Walks every waiting item of this tenant forward, up to `maxSteps` stages in total. */
export async function runQueue(tenantId: string, ids: string[], deps: IntakeDeps, maxSteps = 6): Promise<IntakeItem[]> {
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
