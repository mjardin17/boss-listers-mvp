// Decides how sure we are about one scanned card, from evidence only: the print that was read, what
// the catalog says exists, and whether the official picture matches the photo.
//
//   high    print and picture both point at one card
//   medium  the print points at one card, but something still needs the owner's eye
//   low     anything less. Every card fact stays blank; possible matches are offered, never filled in

const PICTURE_MATCH = 90;   // right cards scored 149-447 in trials, unrelated cards 71 or less
const PICTURE_MISMATCH = 25;
const MIN_PIXELS_WIDE = 300;  // 16 real cards at about 330 wide were read correctly, 2026-12-16
const MIN_SHARPNESS = 25;
const MAX_SKIN = 0.45;      // many cards are partly skin coloured, so only a lot of it means a hand

const FLAG_TEXT = {
  reader_failed: "The free photo reader could not be reached. Try \"Identify again\" in a little while.",
  not_pokemon: "This does not look like a Pokémon card.",
  card_back: "This is the back of a card. Scan the front.",
  unreadable: "The name or the number could not be read. Nothing was filled in.",
  not_in_catalog: "No card has exactly this name and number, so the number may be misread. Nothing was filled in.",
  picture_choices: "These cards have the closest picture. Check the set symbol and number on yours, then pick. Nothing was filled in.",
  catalog_down: "The card catalog did not answer. Try \"Identify again\".",
  number_conflict: "Two readings of the card number did not agree. Check the number on the card. Nothing was filled in.",
  number_unconfirmed: "The card number could not be double-checked, so it may be wrong. Nothing was filled in.",
  several_matches: "More than one card fits the print. Pick the right one.",
  total_missing: "The number after the slash could not be read, so the set is not certain.",
  picture_mismatch: "The official picture does not match this photo. Nothing was filled in.",
  picture_unsure: "The picture check could not settle it. Compare the two pictures yourself.",
  picture_unavailable: "No official picture was available to compare with.",
  reprint: "Another printing has the same picture. Check the number and look for an anniversary logo, then pick the set.",
  first_edition: "This card also exists in 1st Edition. Check for the stamp and pick the version.",
  first_edition_seen: "A 1st Edition stamp may be on this card. Check it and pick the version.",
  shadowless: "This card also exists without a shadow beside the picture box. Check it and pick the version.",
  pick_finish: "This card comes in more than one finish. Pick yours.",
  special_stamp: "A special stamp or logo may be printed on this card. Stamped cards sell for a different price, so none is suggested.",
  stamped_versions: "Stamped or special versions of this card exist. Check yours is the plain one.",
  not_english: "This card is not in English, and prices here are for English cards.",
  graded: "This looks like a graded card. The price shown is for ungraded cards.",
  small: "The card is small in the photo. Move closer for a surer answer.",
  blurry: "This card looks blurry.",
  hand: "A hand may be covering part of this card.",
  box_crop: "The card's edge was not found, so the crop may be loose.",
  picture_memory_choices: "Picture memory and artwork check found the closest cards. Check the set symbol, edition stamp, finish and number yourself. Nothing was filled in.",
  same_art_unsure: "Other printings or finishes share this artwork (1st Edition, shadowless, stamps, reverse foil, or reprints). Check your card and pick.",
  correction_hint: "You fixed this one before. Check the remembered match before confirming.",
  confidence_tightened: "Confidence rules tightened from your past checks, so this card waits for your eye.",
};

const flag = (code) => ({ code, text: FLAG_TEXT[code] });

function photoFlags(crop = {}, policy = null) {
  const minWidth = Math.max(MIN_PIXELS_WIDE, Number(policy?.minPixelsWide) || MIN_PIXELS_WIDE);
  const minSharp = Math.max(MIN_SHARPNESS, Number(policy?.minSharpness) || MIN_SHARPNESS);
  return [
    crop.pixels_wide < minWidth ? "small" : null,
    crop.sharpness < minSharp ? "blurry" : null,
    crop.skin_fraction > MAX_SKIN ? "hand" : null,
    crop.how === "reader_box" ? "box_crop" : null,
  ].filter(Boolean);
}

const blank = () => ({ player: null, set: null, cardNumber: null, rarity: null, variant: null });

function choiceOf(entry) {
  return {
    id: entry.id, name: entry.name, set: entry.set, rarity: entry.rarity, image: entry.image ? `${entry.image}/low.webp` : null,
    number: entry.total && /^\d+$/.test(entry.localId) ? `${entry.localId}/${entry.total}` : entry.localId, finishes: entry.finishes,
  };
}

/** The only version there is, or null when the owner has to look at the card and choose. */
function onlyFinish(finishes) {
  const plain = finishes.filter((finish) => !finish.special && !finish.firstEdition);
  const mustLook = finishes.some((finish) => finish.firstEdition || finish.shadowless);
  return plain.length === 1 && !mustLook ? plain[0] : null;
}

function versionFlags(finishes, seen) {
  const codes = [];
  if (finishes.some((finish) => finish.firstEdition)) codes.push(seen?.firstEditionStamp === "seen" ? "first_edition_seen" : "first_edition");
  if (finishes.some((finish) => finish.shadowless)) codes.push("shadowless");
  if (!onlyFinish(finishes)) codes.push("pick_finish");
  else if (finishes.length > 1) codes.push("stamped_versions");
  return codes;
}

/** "004/102" and "4/102" are the same print. */
const sameNumber = (a, b) => {
  const plain = (value) => String(value).toLowerCase().split("/").map((part) => part.replace(/^([a-z]*)0+(?=\d)/, "$1")).join("/");
  return plain(a) === plain(b);
};

/**
 * @param {{ seen: object|null, readError?: string|null, found?: { matches: object[], reprints: object[], tooMany?: boolean }|null,
 *   catalogError?: string|null, pictures?: Record<string, number|null>, crop?: object }} evidence
 *   secondNumber: the collector number read again from an enlarged strip without the artwork
 *   pictures: matching details per catalog id, null when there was no official picture
 */
function assess({ seen, readError = null, found = null, catalogError = null, secondNumber = null, pictures = {}, crop = {}, confidencePolicy = null, sameArtAmbiguous = false }) {
  const extra = photoFlags(crop, confidencePolicy);
  const low = (codes, entries = []) => ({
    confidence: "low", fields: blank(), finish: null, choices: entries.map(choiceOf), pickedId: null, flags: [...new Set([...codes, ...extra])].map(flag),
  });
  if (!seen || readError) return low(["reader_failed"]);
  if (seen.side === "back") return low(["card_back"]);
  if (seen.pokemonCard === false) return low(["not_pokemon"]);
  if (seen.graded) extra.push("graded");
  if (seen.specialStamp) extra.push("special_stamp");
  if (!seen.name || !seen.number) return low(["unreadable"]);
  if (catalogError || !found) return low(["catalog_down"]);
  if (seen.language && !/^en(glish)?$/i.test(seen.language)) return low(["not_english"], found.matches);
  if (!found.matches.length) return low(["not_in_catalog"], found.near || []);

  const totalMissing = !seen.number.includes("/") && /^\d+$/.test(seen.number);
  if (found.matches.length > 1 || found.tooMany || totalMissing) {
    return low([totalMissing ? "total_missing" : null, "several_matches"].filter(Boolean), found.matches);
  }

  const [card] = found.matches;
  const score = pictures[card.id];
  if (score != null && score < PICTURE_MISMATCH) return low(["picture_mismatch"], [card, ...found.reprints]);

  const siblings = found.siblings || [];
  if (secondNumber && !sameNumber(secondNumber, seen.number)) return low(["number_conflict"], [card, ...siblings, ...found.reprints]);

  // The reader answers from memory when the print is blurry: a Base Set 2 Ninetales came back as the
  // famous Base Set number. A number nobody could confirm never fills in a card.
  if (!secondNumber) return low(["number_unconfirmed"], [card, ...siblings, ...found.reprints]);

  const codes = [];
  const pictureMin = Math.max(PICTURE_MATCH, Number(confidencePolicy?.pictureMatchMin) || PICTURE_MATCH);
  if (score == null) codes.push("picture_unavailable");
  else if (score < pictureMin) codes.push(score >= PICTURE_MATCH ? "confidence_tightened" : "picture_unsure");
  // A reprint only matters when it shows the same artwork as this photo.
  const reprints = found.reprints.filter((entry) => pictures[entry.id] == null || pictures[entry.id] >= Math.max(PICTURE_MISMATCH, 0.3 * (score || 0)));
  const reprinted = reprints.length > 0;
  if (reprinted) codes.push("reprint");
  if (sameArtAmbiguous) codes.push("same_art_unsure");
  const picked = choiceOf(card);
  const finish = reprinted ? null : onlyFinish(card.finishes);
  if (!reprinted) codes.push(...versionFlags(card.finishes, seen));
  const forcedAsk = Boolean(confidencePolicy?.forceAskOwner);
  if (forcedAsk) codes.push("confidence_tightened");
  const sure = score != null && score >= pictureMin && !reprinted && !sameArtAmbiguous && !forcedAsk && !extra.length;
  return {
    confidence: sure ? "high" : "medium",
    fields: {
      player: card.name, cardNumber: picked.number,
      set: reprinted ? null : card.set, rarity: reprinted ? null : card.rarity, variant: finish?.label || null,
    },
    finish: finish?.label || null,
    pickedId: reprinted ? null : card.id,
    choices: [card, ...reprints].map(choiceOf),
    flags: [...new Set([...codes, ...extra])].map(flag),
  };
}

module.exports = { assess, onlyFinish, versionFlags, choiceOf, flag, FLAG_TEXT, PICTURE_MATCH, PICTURE_MISMATCH };
