"use strict";

// Connects Buy Offer bulk intake (Part B 1 & 1b) to the EXISTING cardBatch splitter,
// free photo readers, TCGdex/TCGCSV catalog, and Part C multi-source price check —
// while keeping every card strictly SEPARATE from card_vault until "I bought it".

const crypto = require("node:crypto");
const sharp = require("sharp");
const { assess, onlyFinish, choiceOf } = require("../cardBatch/assess");
const { normalizeName, normalizeNumber } = require("../cardValue/match");
const { toCents } = require("./money");
const { comparePriceSources, buildTcgplayerSlot, buildCardmarketSlot, emptySoldSlot } = require("./priceCheck");

async function makeCropPreviewDataUrl(bytes) {
  try {
    const thumb = await sharp(bytes)
      .resize({ width: 320, withoutEnlargement: true })
      .jpeg({ quality: 78 })
      .toBuffer();
    return `data:image/jpeg;base64,${thumb.toString("base64")}`;
  } catch {
    return null;
  }
}

async function turnOverImage(bytes) {
  return sharp(bytes).rotate(180).jpeg({ quality: 92 }).toBuffer();
}

function buildItemPriceCheckFromFinish(finish, { maxGapPercent = null } = {}) {
  if (!finish || finish.market == null || finish.market <= 0) {
    return comparePriceSources([buildTcgplayerSlot({}), buildCardmarketSlot({}), emptySoldSlot()], { maxGapPercent });
  }
  const fromCsv = /tcgcsv/i.test(String(finish.source || ""));
  const tcgSlot = buildTcgplayerSlot(
    fromCsv
      ? { tcgcsv: { marketPrice: finish.market, updatedAt: finish.updated || null, productId: finish.productId } }
      : { tcgdex: { marketPrice: finish.market, updatedAt: finish.updated || null, productId: finish.productId } }
  );
  return comparePriceSources([tcgSlot, buildCardmarketSlot({}), emptySoldSlot()], { maxGapPercent });
}

/**
 * Splits ONE multi-card photo (e.g., 9-pocket binder page or single card photo) using the
 * existing batch splitter + free readers + TCGdex/TCGCSV catalog, WITHOUT touching card_vault.
 *
 * Reports exact counts seen (`foundCount`, `countedByReader`, `missedCount`) so empty pockets
 * or missed cards are always visible to the owner.
 */
async function processOfferPhoto({
  fileName = "photo.jpg",
  photo,
  mediaType = "image/jpeg",
  extension = "jpg",
  single = false,
  maxGapPercent = null,
  deps,
}) {
  const batchId = `offer-photo-${crypto.randomUUID()}`;
  const opinion = single ? { count: null, boxes: [] } : await deps.countCards({ photo, mediaType });
  const detected = await deps.detectCards({ photo, extension, single, boxes: opinion.boxes || [] });
  const crops = Array.isArray(detected?.cards) ? detected.cards : [];

  if (!crops.length) {
    return {
      ok: false,
      batchId,
      fileName,
      foundCount: 0,
      countedByReader: opinion.count ?? null,
      missedCount: opinion.count ?? 0,
      error: "No cards were found in this photo. Lay the binder page flat with even light and retry.",
      items: [],
    };
  }

  const cropBuffers = crops.map((c) => c.bytes);
  const reads = await deps.readCards(cropBuffers);

  const looks = [];
  for (let i = 0; i < reads.length; i++) {
    const read = reads[i];
    const seen = read?.seen || null;
    let found = null;
    let catalogError = null;
    const pictures = {};
    let upsideDown = false;

    if (seen?.name && seen.number && seen.side !== "back" && seen.pokemonCard !== false) {
      try {
        found = await deps.catalog.find({ name: seen.name, number: seen.number });
        const entries = [...found.matches, ...found.reprints, ...(found.siblings || [])];
        const images = await Promise.all(entries.map((entry) => deps.catalog.picture(entry)));
        const withImage = entries.map((entry, idx) => ({ entry, image: images[idx] })).filter((row) => row.image);
        const scores = withImage.length ? await deps.comparePictures(cropBuffers[i], withImage.map((row) => row.image)) : [];
        entries.forEach((entry) => { pictures[entry.id] = null; });
        withImage.forEach((row, idx) => { pictures[row.entry.id] = scores[idx]?.inliers ?? null; });
        const best = [...scores].sort((a, b) => (b.inliers || 0) - (a.inliers || 0))[0];
        upsideDown = Boolean(best?.upside_down && best.inliers >= 25);
        if (found.matches.length === 1) {
          found = { ...found, matches: [await deps.catalog.withPrices(found.matches[0])] };
        }
      } catch (err) {
        catalogError = String(err?.message || "catalog lookup failed");
        found = null;
      }
    }
    const upright = upsideDown ? await (deps.turnOver || turnOverImage)(cropBuffers[i]) : cropBuffers[i];
    looks.push({ found, catalogError, pictures, upsideDown, upright });
  }

  // Enlarged bottom-strip double-check of collector numbers for single-match cards
  const singleIndices = looks.flatMap((looked, i) => (looked.found?.matches.length === 1 ? [i] : []));
  let secondNumbers = [];
  if (singleIndices.length && typeof deps.numberStrip === "function" && typeof deps.readNumbers === "function") {
    const strips = await Promise.all(singleIndices.map((i) => deps.numberStrip(looks[i].upright)));
    secondNumbers = await deps.readNumbers(strips);
  }

  const items = [];
  for (let i = 0; i < crops.length; i++) {
    const crop = crops[i];
    const read = reads[i] || { seen: null, error: "Reader failed" };
    const looked = looks[i];
    const at = singleIndices.indexOf(i);
    const secondNumber = at >= 0 ? (secondNumbers[at] || null) : null;

    const judged = assess({
      seen: read.seen,
      readError: read.error,
      found: looked.found,
      catalogError: looked.catalogError,
      secondNumber,
      pictures: looked.pictures,
      crop,
    });

    const pickedChoice = judged.pickedId
      ? judged.choices.find((c) => c.id === judged.pickedId) || null
      : null;
    const pickedFinish = pickedChoice && judged.finish
      ? pickedChoice.finishes.find((f) => f.label === judged.finish) || null
      : null;

    // Sure match ONLY when assess() is high confidence AND set, number, and unique finish are confirmed
    // (and no graded/special stamp/1st edition ambiguity).
    const hasBlockingFlag = judged.flags.some((f) =>
      ["first_edition", "first_edition_seen", "shadowless", "pick_finish", "reprint", "special_stamp", "graded", "not_english"].includes(f.code)
    );
    const sureMatch = Boolean(
      judged.confidence === "high" &&
      judged.fields.player &&
      judged.fields.set &&
      judged.fields.cardNumber &&
      pickedFinish &&
      !hasBlockingFlag
    );

    const priceCheck = sureMatch ? buildItemPriceCheckFromFinish(pickedFinish, { maxGapPercent }) : null;
    const cropPreview = await makeCropPreviewDataUrl(looked.upright);

    items.push({
      id: `offer-card-${crypto.randomUUID()}`,
      sourceType: "photo_scan",
      sourceFile: fileName,
      batchId,
      position: crop.index ?? i + 1,
      catalogId: pickedChoice?.id || null,
      name: judged.fields.player || read.seen?.name || null,
      set: judged.fields.set || null,
      number: judged.fields.cardNumber || read.seen?.number || null,
      rarity: judged.fields.rarity || null,
      version: pickedFinish?.label || null,
      firstEdition: Boolean(pickedFinish?.firstEdition),
      graded: Boolean(read.seen?.graded),
      // Photo NEVER decides condition! Always starts as "not_checked".
      condition: "not_checked",
      quantity: 1,
      confirmed: sureMatch,
      confirmedInHand: false,
      confidence: judged.confidence,
      flags: judged.flags,
      choices: judged.choices,
      cropPreviewUrl: cropPreview,
      officialImageUrl: pickedChoice?.image || judged.choices[0]?.image || null,
      trustedPriceCents: priceCheck?.trustedOfferCents ?? null,
      priceCheck,
      priceSource: priceCheck?.selectedSource || null,
    });
  }

  const counted = opinion.count ?? null;
  const missedCount = counted != null && counted > items.length ? counted - items.length : 0;

  return {
    ok: true,
    batchId,
    fileName,
    foundCount: items.length,
    countedByReader: counted,
    missedCount,
    countError: opinion.error || null,
    items,
  };
}

/**
 * Matches one imported list row (or manually typed name + number + set) against the real catalog.
 * Only marks `confirmed: true` when set, card number, and finish uniquely match a real catalog card.
 */
async function matchListItemToCatalog(item, { catalog, maxGapPercent = null }) {
  if (!item?.name) return { ...item, confirmed: false };
  try {
    const found = item.number
      ? await catalog.find({ name: item.name, number: item.number })
      : { matches: await catalog.sameName(item.name), reprints: [], siblings: [], near: [] };

    let candidates = [...(found.matches || []), ...(found.reprints || []), ...(found.near || [])];
    if (item.set && candidates.length > 1) {
      const wantSet = normalizeName(item.set);
      const filtered = candidates.filter((c) => {
        const cs = normalizeName(c.set || "");
        return cs === wantSet || cs.includes(wantSet) || wantSet.includes(cs);
      });
      if (filtered.length) candidates = filtered;
    }

    if (item.number && candidates.length > 1) {
      const wantNum = normalizeNumber(item.number).split("/")[0];
      const filtered = candidates.filter((c) => normalizeNumber(c.localId).split("/")[0] === wantNum);
      if (filtered.length) candidates = filtered;
    }

    if (!candidates.length) {
      return {
        ...item,
        confirmed: false,
        flags: [{ code: "not_in_catalog", text: "No exact catalog card matched this row. Pick or confirm manually." }],
        choices: [],
      };
    }

    // Price top candidates (cap at 5 to stay fast)
    const pricedCandidates = await Promise.all(candidates.slice(0, 5).map((c) => catalog.withPrices(c)));
    const choices = pricedCandidates.map(choiceOf);

    if (pricedCandidates.length === 1) {
      const card = pricedCandidates[0];
      let chosenFinish = onlyFinish(card.finishes);
      if (!chosenFinish && item.version) {
        const wantVer = normalizeName(item.version);
        const matchesVer = card.finishes.filter((f) => {
          const fl = normalizeName(f.label);
          if (item.firstEdition && !f.firstEdition) return false;
          if (!item.firstEdition && f.firstEdition) return false;
          return fl === wantVer || fl.includes(wantVer) || wantVer.includes(fl);
        });
        if (matchesVer.length === 1) chosenFinish = matchesVer[0];
      }

      if (chosenFinish) {
        const priceCheck = buildItemPriceCheckFromFinish(chosenFinish, { maxGapPercent });
        return {
          ...item,
          catalogId: card.id,
          name: card.name,
          set: card.set,
          number: choices[0].number,
          rarity: card.rarity,
          version: chosenFinish.label,
          firstEdition: Boolean(chosenFinish.firstEdition),
          confirmed: true,
          confidence: "high",
          choices,
          officialImageUrl: choices[0].image,
          trustedPriceCents: priceCheck.trustedOfferCents,
          priceCheck,
          priceSource: priceCheck.selectedSource,
          flags: [],
        };
      }

      return {
        ...item,
        catalogId: card.id,
        name: card.name,
        set: card.set,
        number: choices[0].number,
        rarity: card.rarity,
        confirmed: false,
        confidence: "medium",
        choices,
        officialImageUrl: choices[0].image,
        flags: [{ code: "pick_finish", text: "Pick the exact version/finish (and 1st Edition if applicable)." }],
      };
    }

    return {
      ...item,
      confirmed: false,
      confidence: "low",
      choices,
      officialImageUrl: choices[0]?.image || null,
      flags: [{ code: "several_matches", text: `${choices.length} catalog cards fit — pick the exact set and version.` }],
    };
  } catch (err) {
    return {
      ...item,
      confirmed: false,
      flags: [{ code: "catalog_down", text: `Catalog lookup failed: ${String(err?.message || "network error").slice(0, 120)}` }],
    };
  }
}

module.exports = {
  processOfferPhoto,
  matchListItemToCatalog,
  buildItemPriceCheckFromFinish,
};
