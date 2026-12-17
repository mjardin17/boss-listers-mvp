// The batch card scan, step by step. Every card found is saved to the private vault first, blank and
// marked "needs review", so nothing is lost if a later step fails. The price is only ever what the
// owner typed or tapped. Nothing here can list or post.
const crypto = require("node:crypto");
const { emptyCardFields } = require("../cardFields");
const { assess, versionFlags, onlyFinish, choiceOf, flag } = require("./assess");
const { buildDrafts, refreshDrafts, editDraft, approveDraft } = require("./drafts");

const MAX_IDENTIFY = 12;
const MAX_PICTURE_CHOICES = 8;
const MAX_PICTURE_MEMORY_CHOICES = 10;
// Reasons a card stayed blank that its artwork can help the owner with.
const NUMBER_TROUBLE = ["unreadable", "not_in_catalog", "number_conflict", "number_unconfirmed", "picture_mismatch", "total_missing", "several_matches", "reader_failed"];
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
// The eBay sold-price slot. It stays empty until the owner turns that source on.
const emptySoldComps = () => ({ status: "off", sales: [] });

/** Find the cards in a photo and save each one to the vault. */
async function scanPhoto({ userId, photo, mediaType, extension, single = false, deps }) {
  const batchId = `batch-${crypto.randomUUID()}`;
  const opinion = single ? { count: null, boxes: [] } : await deps.countCards({ photo, mediaType });
  const { cards: crops, overlay } = await deps.detectCards({ photo, extension, single, boxes: opinion.boxes });
  if (!crops.length) throw bad("No card was found. Lay the cards flat on a plain surface with a small gap between them.", 422);

  const root = `${userId}/card-batches/${batchId}`;
  const saved = [];
  const sourcePhoto = await deps.upload(`${root}/photo.${extension}`, photo, mediaType);
  const overlayPath = await deps.upload(`${root}/found.jpg`, overlay, "image/jpeg");
  for (const { bytes, ...crop } of crops) {
    const id = `card-${crypto.randomUUID()}`;
    const frontImage = await deps.upload(`${userId}/cards/${id}/front-${crypto.randomUUID()}.jpg`, bytes, "image/jpeg");
    saved.push(await deps.addCard({
      id, frontImage, onHand: 1, listed: 0, location: "Unassigned",
      fields: {
        ...emptyCardFields(), cardGame: "Pokémon", identificationStatus: "needs_review",
        scan: {
          batchId, position: crop.index, crop, sourcePhoto, overlay: overlayPath, scannedAt: new Date().toISOString(),
          state: "found", confidence: null, flags: [], choices: [], pickedId: null, soldComps: emptySoldComps(), forSale: false, drafts: null,
        },
      },
    }));
  }
  // A card photographed but not found must be said out loud, not left for the owner to notice.
  const missed = opinion.count != null && opinion.count > saved.length ? opinion.count - saved.length : 0;
  return { batchId, cards: saved, found: saved.length, counted: opinion.count, missed, countError: opinion.error || null };
}

/** Look the card up and compare it with the official pictures. */
async function lookUp({ read: { seen }, bytes, deps }) {
  let found = null;
  let catalogError = null;
  const pictures = {};
  let upsideDown = false;
  if (seen?.name && seen.number && seen.side !== "back" && seen.pokemonCard !== false) {
    try {
      found = await deps.catalog.find({ name: seen.name, number: seen.number });
      const entries = [...found.matches, ...found.reprints, ...(found.siblings || [])];
      const images = await Promise.all(entries.map((entry) => deps.catalog.picture(entry)));
      const withImage = entries.map((entry, i) => ({ entry, image: images[i] })).filter((row) => row.image);
      const scores = await deps.comparePictures(bytes, withImage.map((row) => row.image));
      entries.forEach((entry) => { pictures[entry.id] = null; });
      withImage.forEach((row, i) => { pictures[row.entry.id] = scores[i].inliers; });
      const best = [...scores].sort((a, b) => b.inliers - a.inliers)[0];
      upsideDown = Boolean(best?.upside_down && best.inliers >= 25);
      if (found.matches.length === 1) found = { ...found, matches: [await deps.catalog.withPrices(found.matches[0])] };
    } catch (problem) {
      catalogError = String(problem?.message || "failed");
      found = null;
    }
  }
  return { found, catalogError, pictures, upsideDown, upright: upsideDown ? await deps.turnOver(bytes) : bytes };
}

function judged({ card, read: { seen, error, reader }, looked, secondNumber, confidencePolicy = null, sameArtAmbiguous = false }) {
  const { scan } = card.fields;
  const { found, catalogError, pictures, upsideDown } = looked;
  const result = assess({ seen, readError: error, found, catalogError, secondNumber, pictures, crop: scan.crop, confidencePolicy, sameArtAmbiguous });
  const { rarity, ...facts } = result.fields;
  return {
    ...card.fields, ...facts, rarity, identificationStatus: "needs_review",
    scan: {
      ...scan, state: "identified", confidence: result.confidence, flags: result.flags, choices: result.choices, pickedId: result.pickedId,
      initialConfidence: result.confidence, initialPickedId: result.pickedId, initialFields: result.fields,
      evidence: { seen, secondNumber, readError: error, pictureMatches: pictures, reader, turnedOver: upsideDown }, identifiedAt: new Date().toISOString(),
    },
  };
}

function choiceFromMemoryMatch(match) {
  return {
    id: match.id,
    name: match.name || "Unknown card",
    set: match.set || match.setId || "Unknown set",
    rarity: null,
    image: match.image ? (String(match.image).endsWith(".webp") ? match.image : `${match.image}/low.webp`) : null,
    number: match.total && /^\d+$/.test(String(match.localId || "")) ? `${match.localId}/${match.total}` : String(match.localId || ""),
    finishes: [],
  };
}

/**
 * When picture memory is set up, narrow to the closest 10 cards and rank them with the existing
 * SIFT artwork check. Works even when the free AI photo readers are down.
 * HARD RULE: Picture memory alone can NEVER make a match sure or fill in card facts.
 */
async function offerByPictureMemory({ fields, bytes, deps }) {
  const { scan } = fields;
  if (!deps.pictureMemory || typeof deps.pictureMemory.search !== "function") return { fields, fingerprint: null };
  try {
    const res = await deps.pictureMemory.search(bytes, { top: MAX_PICTURE_MEMORY_CHOICES });
    if (!res || !res.setup || !Array.isArray(res.matches) || !res.matches.length) {
      return {
        fields: res && res.setup === false
          ? { ...fields, scan: { ...scan, evidence: { ...scan.evidence, pictureMemoryStatus: "picture memory not set up" } } }
          : fields,
        fingerprint: res?.fingerprint || null,
      };
    }
    const fingerprint = res.fingerprint || null;
    // Never overwrite a high-confidence match, unless same-art ambiguity requires flagging.
    if (scan.confidence !== "low" && !res.sameArtAmbiguous) {
      return {
        fields: { ...fields, scan: { ...scan, evidence: { ...scan.evidence, pictureMemoryTop: res.matches.slice(0, 10).map((m) => ({ id: m.id, score: m.score })) } } },
        fingerprint,
      };
    }

    let entries = [];
    if (typeof deps.catalog?.byIds === "function") {
      try { entries = await deps.catalog.byIds(res.matches.map((m) => m.id)); } catch { entries = []; }
    }
    const byId = new Map(entries.map((e) => [e.id, e]));
    let rankedChoices = [];
    const siftScores = {};

    if (entries.length && typeof deps.catalog?.picture === "function" && typeof deps.closestPictures === "function") {
      const images = await Promise.all(entries.map((entry) => deps.catalog.picture(entry).catch(() => null)));
      const shown = entries.map((entry, i) => ({ entry, image: images[i] })).filter((row) => row.image);
      if (shown.length) {
        const scores = await deps.closestPictures(bytes, shown.map((row) => row.image));
        shown.forEach((row, i) => { siftScores[row.entry.id] = scores[i]?.score ?? 0; });
        const ordered = shown
          .map((row, i) => ({
            entry: row.entry,
            sift: scores[i]?.score ?? 0,
            listed: Boolean(scores[i]?.listed),
            mem: res.matches.find((m) => m.id === row.entry.id)?.score ?? 0,
          }))
          .sort((a, b) => (b.sift !== a.sift ? b.sift - a.sift : b.mem - a.mem))
          .slice(0, MAX_PICTURE_MEMORY_CHOICES);
        const priced = await Promise.all(ordered.map((row) => (deps.catalog.withPrices ? deps.catalog.withPrices(row.entry).catch(() => row.entry) : row.entry)));
        rankedChoices = priced.map(choiceOf);
      }
    }

    if (!rankedChoices.length) {
      rankedChoices = res.matches.slice(0, MAX_PICTURE_MEMORY_CHOICES).map((m) => (byId.has(m.id) ? choiceOf(byId.get(m.id)) : choiceFromMemoryMatch(m)));
    }

    const ids = new Set(rankedChoices.map((c) => c.id));
    const nextFlags = [...scan.flags];
    if (!nextFlags.some((f) => f.code === "picture_memory_choices")) nextFlags.push(flag("picture_memory_choices"));
    if (res.sameArtAmbiguous && !nextFlags.some((f) => f.code === "same_art_unsure")) nextFlags.push(flag("same_art_unsure"));

    // Picture memory alone ALWAYS keeps confidence low and facts blank when the match wasn't already print-verified.
    return {
      fields: {
        ...fields,
        scan: {
          ...scan,
          confidence: scan.confidence === "high" && res.sameArtAmbiguous ? "medium" : scan.confidence,
          flags: nextFlags,
          choices: [...rankedChoices, ...scan.choices.filter((c) => !ids.has(c.id))].slice(0, MAX_PICTURE_MEMORY_CHOICES),
          evidence: {
            ...scan.evidence,
            pictureMemoryTop: res.matches.slice(0, 10).map((m) => ({ id: m.id, score: m.score, closeToTop: Boolean(m.closeToTop) })),
            pictureMemorySift: siftScores,
            pictureMemoryCanConfirmAlone: false,
          },
        },
      },
      fingerprint,
    };
  } catch (problem) {
    return {
      fields: { ...fields, scan: { ...scan, evidence: { ...scan.evidence, pictureMemoryError: String(problem?.message || "failed").slice(0, 200) } } },
      fingerprint: null,
    };
  }
}

/**
 * The name was read but the number was not good enough: offer the cards with the closest artwork.
 * Several sets can share one picture, so this only ever adds choices. The card stays blank.
 */
async function offerByPicture({ fields, bytes, deps }) {
  const { scan } = fields;
  const name = scan.evidence.seen?.name;
  let nextFields = fields;
  let fingerprint = null;

  if (scan.confidence === "low" && scan.flags.some((row) => NUMBER_TROUBLE.includes(row.code))) {
    const fromMem = await offerByPictureMemory({ fields: nextFields, bytes, deps });
    nextFields = fromMem.fields;
    fingerprint = fromMem.fingerprint;
  }

  if (!name || nextFields.scan.confidence !== "low" || !nextFields.scan.flags.some((row) => NUMBER_TROUBLE.includes(row.code))) {
    return { fields: nextFields, fingerprint };
  }
  try {
    const entries = await deps.catalog.sameName(name);
    const images = await Promise.all(entries.map((entry) => deps.catalog.picture(entry)));
    const shown = entries.map((entry, i) => ({ entry, image: images[i] })).filter((row) => row.image);
    const scores = await deps.closestPictures(bytes, shown.map((row) => row.image));
    const best = shown.map((row, i) => ({ entry: row.entry, ...scores[i] })).filter((row) => row.listed)
      .sort((a, b) => b.score - a.score).slice(0, MAX_PICTURE_CHOICES);
    if (!best.length) return { fields: nextFields, fingerprint };
    const priced = await Promise.all(best.map((row) => deps.catalog.withPrices(row.entry)));
    const ids = new Set(priced.map((entry) => entry.id));
    return {
      fields: {
        ...nextFields,
        scan: {
          ...nextFields.scan,
          flags: [...nextFields.scan.flags, flag("picture_choices")],
          choices: [...priced.map(choiceOf), ...nextFields.scan.choices.filter((choice) => !ids.has(choice.id))],
          evidence: { ...nextFields.scan.evidence, artwork: Object.fromEntries(best.map((row) => [row.entry.id, row.score])) },
        },
      },
      fingerprint,
    };
  } catch (problem) {
    return {
      fields: { ...nextFields, scan: { ...nextFields.scan, evidence: { ...nextFields.scan.evidence, artworkError: String(problem?.message || "failed").slice(0, 200) } } },
      fingerprint,
    };
  }
}

/** Read and look up cards that were already saved. Reviewed cards are never touched. */
async function identifyCards({ cardIds, deps }) {
  const ids = [...new Set((Array.isArray(cardIds) ? cardIds : []).map(String))];
  if (!ids.length || ids.length > MAX_IDENTIFY) throw bad(`Identify 1 to ${MAX_IDENTIFY} cards at a time.`);
  const cards = (await Promise.all(ids.map((id) => deps.getCard(id)))).filter((card) => card?.needsReview && card.fields?.scan);
  if (!cards.length) throw bad("Those cards are not waiting for review.", 404);
  // Text copies, because the file vault hands back the live card and not a snapshot of it.
  const asStarted = cards.map((card) => JSON.stringify(card.fields));
  const photos = await Promise.all(cards.map((card) => deps.download(card.frontImage)));
  const reads = await deps.readCards(photos);
  const looks = [];
  for (const [i, read] of reads.entries()) looks.push(await lookUp({ read, bytes: photos[i], deps }));
  // The number is only worth a second look when the print already points at one card.
  const single = looks.flatMap((looked, i) => (looked.found?.matches.length === 1 ? [i] : []));
  const numbers = single.length ? await deps.readNumbers(await Promise.all(single.map((i) => deps.numberStrip(looks[i].upright)))) : [];
  const updated = [];
  for (const [i, card] of cards.entries()) {
    const at = single.indexOf(i);
    const confidencePolicy = typeof deps.confidencePolicyFor === "function"
      ? await deps.confidencePolicyFor({ read: reads[i], looked: looks[i], crop: card.fields.scan.crop }).catch(() => null)
      : null;
    const baseFields = judged({ card, read: reads[i], looked: looks[i], secondNumber: at < 0 ? null : numbers[at] || null, confidencePolicy });
    let { fields, fingerprint } = await offerByPicture({ fields: baseFields, bytes: looks[i].upright, deps });
    if (typeof deps.correctionMemory?.findHint === "function") {
      try {
        const hint = await deps.correctionMemory.findHint({
          readSnapshot: {
            name: fields.player || reads[i].seen?.name || null,
            number: fields.cardNumber || reads[i].seen?.number || null,
            set: fields.set || null,
            variant: fields.variant || null,
            pickedId: fields.scan.pickedId || null,
          },
          readerUsed: reads[i].reader || null,
          photoFingerprint: fingerprint,
        });
        if (hint) {
          const flags = fields.scan.flags.some((f) => f.code === "correction_hint")
            ? fields.scan.flags
            : [...fields.scan.flags, flag("correction_hint")];
          fields = { ...fields, scan: { ...fields.scan, flags, brainHint: hint } };
        }
      } catch { /* hint lookup is advisory only */ }
    }
    const turned = looks[i].upsideDown ? await deps.upload(card.frontImage.replace(/[^/]+$/, `front-${crypto.randomUUID()}.jpg`), looks[i].upright, "image/jpeg") : null;
    // Reading takes a while. If the owner changed this card in another tab meanwhile, theirs wins.
    const latest = await deps.getCard(card.id);
    if (!latest || JSON.stringify(latest.fields) !== asStarted[i] || !latest.needsReview) {
      if (latest) updated.push(latest);
      continue;
    }
    updated.push(await deps.updateCard(card.id, { fields, needsReview: true, ...(turned ? { frontImage: turned } : {}) }));
  }
  return updated;
}

function pickedChoice(scan) {
  return scan.choices.find((choice) => choice.id === scan.pickedId) || null;
}

/** The TCGplayer number for the version picked, or null. A suggestion, never a price. */
function suggestionFor(card) {
  const scan = card.fields?.scan;
  const choice = scan ? pickedChoice(scan) : null;
  const finish = choice?.finishes.find((row) => row.label === card.fields.variant);
  // A stamped card (a holiday or promo print) is a different product from the plain one.
  if (scan?.evidence?.seen?.specialStamp && !finish?.special) return null;
  return finish?.market > 0 ? { amount: finish.market, source: finish.source, updated: finish.updated || null, version: finish.label } : null;
}

const cleanText = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) || null : undefined);

async function applyFacts(card, patch, deps) {
  let { fields } = card;
  let { scan } = fields;
  if (patch.pickId !== undefined) {
    const choice = scan.choices.find((row) => row.id === patch.pickId);
    if (!choice) throw bad("That is not one of the matches offered for this card.");
    const priced = await deps.catalog.withPrices(choice);
    const finish = onlyFinish(priced.finishes);
    const codes = versionFlags(priced.finishes, scan.evidence?.seen);
    scan = {
      ...scan, pickedId: choice.id, choices: scan.choices.map((row) => (row.id === choice.id ? priced : row)),
      confidence: "picked", flags: codes.map(flag),
    };
    fields = { ...fields, player: choice.name, set: choice.set, cardNumber: choice.number, rarity: choice.rarity, variant: finish?.label || null, scan };
  }
  if (patch.variant !== undefined) {
    const allowed = pickedChoice(scan)?.finishes.some((finish) => finish.label === patch.variant);
    if (!allowed) throw bad("Pick a version that exists for this card.");
    fields = { ...fields, variant: patch.variant };
  }
  // Typed by hand: the card is whatever the owner says, so a catalog price no longer applies.
  const typed = { player: cleanText(patch.player, 200), set: cleanText(patch.set, 200), cardNumber: cleanText(patch.cardNumber, 40) };
  const changed = Object.entries(typed).filter(([key, value]) => value !== undefined && value !== (fields[key] ?? null));
  if (changed.length) {
    fields = { ...fields, ...Object.fromEntries(changed), variant: null, rarity: null, scan: { ...fields.scan, pickedId: null, confidence: "typed" } };
  }
  const condition = cleanText(patch.condition, 200);
  if (condition !== undefined) fields = { ...fields, conditionNotes: condition };
  return fields;
}

function priceFrom(patch, card) {
  if (patch.useSuggestion === true) {
    const suggestion = suggestionFor(card);
    if (!suggestion) throw bad("There is no suggested price for this version.");
    return suggestion.amount;
  }
  if (patch.price === undefined) return undefined;
  if (patch.price === null || patch.price === "") return null;
  const price = ["number", "string"].includes(typeof patch.price) ? Number(patch.price) : NaN;
  if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) throw bad("Type a price above 0, or leave it blank.");
  return Math.round(price * 100) / 100;
}

/** One change the owner made to one card in the review queue. */
async function reviewCard({ cardId, patch = {}, deps }) {
  const card = await deps.getCard(String(cardId));
  if (!card?.fields?.scan) throw bad("That scanned card was not found.", 404);
  const before = JSON.stringify([card.fields.player, card.fields.set, card.fields.cardNumber, card.fields.variant, card.fields.conditionNotes, card.price ?? null, card.onHand]);
  let next = { ...card, fields: await applyFacts(card, patch, deps) };
  const price = priceFrom(patch, next);
  if (price !== undefined) next = { ...next, price: price ?? undefined };
  if (patch.onHand !== undefined) {
    if (!Number.isInteger(patch.onHand) || patch.onHand < Math.max(1, card.listed) || patch.onHand > 10_000) throw bad("Copies must be a whole number of 1 or more.");
    next = { ...next, onHand: patch.onHand };
  }
  const after = JSON.stringify([next.fields.player, next.fields.set, next.fields.cardNumber, next.fields.variant, next.fields.conditionNotes, next.price ?? null, next.onHand]);

  const factsChanged = ["player", "set", "cardNumber", "variant"].some((key) => (card.fields[key] ?? null) !== (next.fields[key] ?? null));
  let reviewed = !card.needsReview && !factsChanged;
  if (patch.confirm === true) {
    if (!next.fields.player || !next.fields.set || !next.fields.cardNumber) throw bad("Fill in the card name, set and number first.");
    if (pickedChoice(next.fields.scan) && !next.fields.variant) throw bad("Pick the version of this card first.");
    reviewed = true;
  }
  let { scan } = next.fields;
  if (patch.forSale !== undefined) {
    if (patch.forSale === true && !reviewed) throw bad("Check the card first, then mark it for sale.");
    scan = { ...scan, forSale: patch.forSale === true, drafts: patch.forSale === true ? scan.drafts || buildDrafts(next) : null };
  }
  if (!reviewed) scan = { ...scan, forSale: false, drafts: null };
  else if (scan.forSale && before !== after) scan = { ...scan, drafts: refreshDrafts(next, scan.drafts, card) };
  if (patch.editDraft) scan = { ...scan, drafts: editDraft(scan.drafts, patch.editDraft) };
  if (patch.approveDraft) scan = { ...scan, drafts: approveDraft(scan.drafts, String(patch.approveDraft)) };

  const saved = await deps.updateCard(card.id, {
    fields: { ...next.fields, identificationStatus: reviewed ? "confirmed" : "needs_review", scan },
    needsReview: !reviewed, onHand: next.onHand, ...(price !== undefined ? { price } : {}),
  });
  if (!saved) throw bad("That card is no longer in the vault.", 404);
  if (patch.confirm === true && reviewed && typeof deps.onCardConfirmed === "function") {
    try {
      await deps.onCardConfirmed({ beforeCard: card, confirmedCard: saved });
    } catch { /* learning must never block saving the owner's card */ }
  }
  return saved;
}

module.exports = { scanPhoto, identifyCards, reviewCard, suggestionFor, MAX_IDENTIFY };
