"use strict";

const crypto = require("node:crypto");
const { categoryForCard } = require("./source");
const { buildCandidates, resolveCandidates, unsupportedReason } = require("./match");
// One sync per calendar day. The run starts at slightly different times, so a full 24 hours would skip days.
const REFRESH_MS = 20 * 60 * 60 * 1000;
const PAGE_ROWS = 1000; // Supabase returns at most this many rows per request

function failDb(error, action) {
  if (error) throw new Error(`Card value ${action} failed (${String(error.code || "database")}).`);
  return error;
}
function createCardValueRepository(db) {
  if (!db || typeof db.from !== "function") throw new Error("Card value database is unavailable.");
  async function rows(query, action) {
    const { data, error } = await query;
    failDb(error, action);
    return data;
  }
  async function allRows(makeQuery, action) {
    const found = [];
    for (let from = 0; ; from += PAGE_ROWS) {
      const page = (await rows(makeQuery().range(from, from + PAGE_ROWS - 1), action)) || [];
      found.push(...page);
      if (page.length < PAGE_ROWS) return found;
    }
  }
  return {
    async getCards(userId) {
      return allRows(() => db.from("card_vault").select("id,user_id,fields,on_hand").eq("user_id", userId).order("id"), "card list");
    },
    async getMatch(userId, cardId) {
      const data = await rows(db.from("card_value_matches").select("*").eq("user_id", userId).eq("card_id", cardId).maybeSingle(), "match read");
      return data || null;
    },
    async getMatches(userId, cardIds) {
      if (!cardIds.length) return [];
      const wanted = new Set(cardIds.map(String));
      const found = await allRows(() => db.from("card_value_matches").select("*").eq("user_id", userId).order("card_id"), "match list");
      return found.filter((row) => wanted.has(String(row.card_id)));
    },
    async getLatestSnapshot(userId) {
      const data = await rows(db.from("card_value_daily").select("captured_at,source_updated_at,inventory_fingerprint,snapshot_date").eq("user_id", userId).order("captured_at", { ascending: false }).limit(1).maybeSingle(), "latest snapshot read");
      return data || null;
    },
    async getSnapshots(userId, sinceDate) {
      return allRows(() => db.from("card_value_daily").select("*").eq("user_id", userId).gte("snapshot_date", sinceDate).order("snapshot_date", { ascending: true }).order("card_id"), "history read");
    },
    async getSnapshotsForDay(userId, snapshotDate) {
      return allRows(() => db.from("card_value_daily").select("*").eq("user_id", userId).eq("snapshot_date", snapshotDate).order("card_id"), "latest day read");
    },
    async getSnapshotForDay(userId, cardId, snapshotDate) {
      const data = await rows(db.from("card_value_daily").select("*").eq("user_id", userId).eq("card_id", cardId).eq("snapshot_date", snapshotDate).maybeSingle(), "daily row read");
      return data || null;
    },
    async upsertMatches(records) {
      if (!records.length) return;
      await rows(db.from("card_value_matches").upsert(records, { onConflict: "user_id,card_id" }), "match save");
    },
    async upsertSnapshots(records) {
      if (!records.length) return;
      await rows(db.from("card_value_daily").upsert(records, { onConflict: "user_id,card_id,snapshot_date" }), "snapshot save");
    },
  };
}
function safeUserId(userId) {
  if (typeof userId !== "string" || !/^[0-9a-f-]{36}$/i.test(userId)) throw new Error("A valid card owner is required.");
  return userId;
}
function identityFingerprint(card) {
  const fields = card?.fields || {};
  const identity = {
    cardGame: fields.cardGame || null, sport: fields.sport || null, set: fields.set || null,
    cardNumber: fields.cardNumber == null ? null : String(fields.cardNumber), player: fields.player || null,
    parallel: fields.parallel || null, variant: fields.variant || null, edition: fields.edition || null,
    foil: fields.foil ?? null, holo: fields.holo ?? null, reverseHolo: fields.reverseHolo ?? null,
    graded: fields.graded ?? null, gradingCompany: fields.gradingCompany || null, grade: fields.grade || null,
  };
  return crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}
function fingerprint(cards) {
  const stable = cards.map((card) => ({
    id: String(card.id),
    fields: {
      cardGame: card.fields?.cardGame || null,
      sport: card.fields?.sport || null,
      set: card.fields?.set || null,
      cardNumber: card.fields?.cardNumber == null ? null : String(card.fields.cardNumber),
      player: card.fields?.player || null,
      parallel: card.fields?.parallel || null,
      variant: card.fields?.variant || null,
      edition: card.fields?.edition || null,
      foil: card.fields?.foil ?? null,
      holo: card.fields?.holo ?? null,
      reverseHolo: card.fields?.reverseHolo ?? null,
      graded: card.fields?.graded ?? null,
    },
    onHand: Number(card.on_hand || 0),
  })).sort((a, b) => a.id.localeCompare(b.id));
  return crypto.createHash("sha256").update(JSON.stringify(stable)).digest("hex");
}
function matchingGroups(groups, set) {
  const { groupsForSet } = require("./match");
  return groupsForSet(groups, set);
}
function outputMatch(userId, card, state, sourceUpdatedAt, now) {
  return {
    user_id: userId,
    card_id: String(card.id),
    card_fingerprint: identityFingerprint(card),
    match_status: state.status,
    product_id: state.selected?.productId ?? null,
    sub_type_name: state.selected?.subTypeName ?? null,
    selected_by: state.selectedBy || null,
    product_name: state.selected?.productName ?? null,
    group_id: state.selected?.groupId ?? null,
    group_name: state.selected?.groupName ?? null,
    choices: state.choices || [],
    message: state.message || null,
    source_updated_at: sourceUpdatedAt,
    updated_at: now,
  };
}
function outputSnapshot(userId, card, state, sourceUpdatedAt, inventoryFingerprint, snapshotDate, capturedAt) {
  const selected = state.selected;
  const marketPrice = selected?.marketPrice ?? null;
  return {
    user_id: userId,
    card_id: String(card.id),
    snapshot_date: snapshotDate,
    captured_at: capturedAt,
    on_hand: Number.isInteger(Number(card.on_hand)) ? Number(card.on_hand) : 0,
    market_price: marketPrice,
    counted: marketPrice !== null && Number(card.on_hand) > 0,
    status: marketPrice !== null ? "priced" : state.status === "matched" ? "no_price" : state.status,
    product_id: selected?.productId ?? null,
    sub_type_name: selected?.subTypeName ?? null,
    source_updated_at: sourceUpdatedAt,
    inventory_fingerprint: inventoryFingerprint,
  };
}
function selectedFromManual(match, candidates, card) {
  // A pick belongs to the card as it was described then; edited facts need a fresh pick.
  if (match?.card_fingerprint && card && match.card_fingerprint !== identityFingerprint(card)) return null;
  if (!match || match.selected_by !== "user" || match.product_id == null || !match.sub_type_name) return null;
  return candidates.find((choice) => String(choice.productId) === String(match.product_id) && choice.subTypeName === match.sub_type_name) || {
    productId: match.product_id,
    subTypeName: match.sub_type_name,
    productName: match.product_name || "Selected TCGCSV product",
    groupId: match.group_id,
    groupName: match.group_name || "",
    marketPrice: null,
  };
}
async function syncCardValues({ repo, db, userId, tcgcsv, snapshotDate, now = () => new Date(), minIntervalMs = REFRESH_MS } = {}) {
  const owner = safeUserId(userId);
  const repository = repo || createCardValueRepository(db);
  if (!tcgcsv || typeof tcgcsv.getLastUpdated !== "function") throw new Error("TCGCSV source client is required.");
  const instant = now();
  const nowIso = instant.toISOString();
  const cards = await repository.getCards(owner);
  // last-updated.txt is always the first TCGCSV endpoint read. Product archives are never queried.
  const sourceUpdatedAt = await tcgcsv.getLastUpdated();
  if (!sourceUpdatedAt) throw new Error("TCGCSV last-updated.txt was empty.");
  const latest = await repository.getLatestSnapshot(owner);
  const priorAt = latest?.captured_at ? Date.parse(latest.captured_at) : NaN;
  if (Number.isFinite(priorAt) && instant.getTime() - priorAt < minIntervalMs) {
    return { status: "skipped", reason: "The Card Vault value sync already ran today.", cards: cards.length };
  }
  const inventoryFingerprint = fingerprint(cards);
  if (latest && latest.source_updated_at === sourceUpdatedAt && latest.inventory_fingerprint === inventoryFingerprint) {
    return { status: "skipped", reason: "TCGCSV and the card list have not changed.", cards: cards.length, sourceUpdatedAt };
  }
  if (!cards.length) return { status: "skipped", reason: "There are no cards to value.", cards: 0, sourceUpdatedAt };

  const existingMatches = await repository.getMatches(owner, cards.map((card) => String(card.id)));
  const matchesByCard = new Map(existingMatches.map((row) => [String(row.card_id), row]));
  const groupsByCategory = new Map();
  const groupDataByCategory = new Map();
  const groupFailures = new Map();
  const priceableCards = cards.filter((card) => !unsupportedReason(card));
  const categories = [...new Set(priceableCards.map(categoryForCard).filter(Boolean))].sort((a, b) => a - b);
  for (const categoryId of categories) {
    try {
      const groups = await tcgcsv.getGroups(categoryId);
      groupDataByCategory.set(categoryId, groups);
      const wantedGroups = new Map();
      for (const card of priceableCards.filter((row) => categoryForCard(row) === categoryId)) {
        for (const group of matchingGroups(groups, card.fields?.set)) wantedGroups.set(String(group.groupId ?? group.id), group);
      }
      groupsByCategory.set(categoryId, [...wantedGroups.values()]);
    } catch {
      groupFailures.set(categoryId, "TCGCSV group list could not be read.");
      groupsByCategory.set(categoryId, []);
    }
  }

  const productsByCategoryGroup = new Map();
  const pricesByCategoryGroup = new Map();
  const allNeededGroups = categories.flatMap((categoryId) => (groupsByCategory.get(categoryId) || []).map((group) => ({ categoryId, group })));
  for (const { categoryId, group } of allNeededGroups) {
    const groupId = group.groupId ?? group.id;
    const key = `${categoryId}:${groupId}`;
    try {
      const products = await tcgcsv.getProducts(categoryId, groupId);
      const prices = await tcgcsv.getPrices(categoryId, groupId);
      productsByCategoryGroup.set(key, products);
      pricesByCategoryGroup.set(key, prices);
    } catch {
      groupFailures.set(key, "TCGCSV products or prices could not be read for this set.");
    }
  }

  const matchRows = [];
  const dailyRows = [];
  const capturedAt = now().toISOString();
  const day = snapshotDate || capturedAt.slice(0, 10);
  const failedGroups = new Set();
  for (const card of cards) {
    const cardId = String(card.id);
    const categoryId = categoryForCard(card);
    const unsupported = unsupportedReason(card);
    let state;
    if (unsupported) {
      state = { status: "unsupported", message: unsupported, choices: [], selected: null };
    } else if (!categoryId) {
      state = { status: "unsupported", message: "No free price source for this game.", choices: [], selected: null };
    } else if (groupFailures.has(categoryId)) {
      const previous = matchesByCard.get(cardId);
      const selected = selectedFromManual(previous, [], card);
      state = { status: "source_error", message: groupFailures.get(categoryId), choices: previous?.choices || [], selected, selectedBy: selected ? "user" : null };
      failedGroups.add(`category:${categoryId}`);
    } else {
      const groups = groupsByCategory.get(categoryId) || [];
      const groupMatches = matchingGroups(groupDataByCategory.get(categoryId) || [], card.fields?.set);
      const failed = groupMatches.find((group) => groupFailures.has(`${categoryId}:${group.groupId ?? group.id}`));
      if (failed) {
        const previous = matchesByCard.get(cardId);
        const selected = selectedFromManual(previous, [], card);
        const failedKey = `${categoryId}:${failed.groupId ?? failed.id}`;
        state = { status: "source_error", message: groupFailures.get(failedKey), choices: previous?.choices || [], selected, selectedBy: selected ? "user" : null };
        failedGroups.add(failedKey);
      } else {
        const productsByGroup = {};
        const pricesByGroup = {};
        for (const group of groups) {
          const groupId = group.groupId ?? group.id;
          const key = `${categoryId}:${groupId}`;
          productsByGroup[String(groupId)] = productsByCategoryGroup.get(key) || [];
          pricesByGroup[String(groupId)] = pricesByCategoryGroup.get(key) || [];
        }
        const candidates = buildCandidates(card, { categoryId, groups, productsByGroup, pricesByGroup });
        const manual = selectedFromManual(matchesByCard.get(cardId), candidates, card);
        const resolution = manual
          ? { status: "matched", selected: manual, choices: candidates }
          : resolveCandidates(candidates, card.fields);
        state = { status: resolution.status, selected: resolution.selected, choices: resolution.choices, selectedBy: manual ? "user" : resolution.selected ? "auto" : null };
        if (state.status === "no_match") state.message = "No exact game, set, collector number, and card name match was found.";
        if (state.status === "needs_pick") state.message = "Pick the exact card and finish; no price is included until you choose.";
        if (state.selected && state.selected.marketPrice == null) state.message = "No market price reported by TCGCSV for this finish.";
      }
    }
    matchRows.push(outputMatch(owner, card, state, sourceUpdatedAt, capturedAt));
    dailyRows.push(outputSnapshot(owner, card, state, sourceUpdatedAt, inventoryFingerprint, day, capturedAt));
  }
  await repository.upsertMatches(matchRows);
  await repository.upsertSnapshots(dailyRows);
  const priced = dailyRows.filter((row) => row.counted).length;
  return { status: failedGroups.size ? "partial" : "completed", cards: cards.length, counted: priced, notCounted: cards.length - priced, failedGroups: failedGroups.size, sourceUpdatedAt, snapshotDate: day };
}

async function saveManualMatch({ repo, db, userId, cardId, productId, subTypeName, now = () => new Date(), snapshotDate } = {}) {
  const owner = safeUserId(userId);
  const repository = repo || createCardValueRepository(db);
  const match = await repository.getMatch(owner, String(cardId));
  if (!match || match.match_status !== "needs_pick") throw new Error("This card does not have an exact match waiting to be selected.");
  const cards = await repository.getCards(owner);
  const card = cards.find((item) => String(item.id) === String(cardId));
  if (!card || match.card_fingerprint && match.card_fingerprint !== identityFingerprint(card)) throw new Error("This card's facts changed; wait for the next value sync before choosing.");
  const choice = (match.choices || []).find((item) => String(item.productId) === String(productId) && item.subTypeName === subTypeName);
  if (!choice) throw new Error("Pick one of the exact card and finish choices.");
  const capturedAt = now().toISOString();
  const day = snapshotDate || capturedAt.slice(0, 10);
  await repository.upsertMatches([{
    ...match,
    match_status: "matched",
    product_id: choice.productId,
    sub_type_name: choice.subTypeName,
    selected_by: "user",
    product_name: choice.productName,
    group_id: choice.groupId,
    group_name: choice.groupName,
    message: choice.marketPrice == null ? "No market price reported by TCGCSV for this finish." : null,
    updated_at: capturedAt,
  }]);
  const existingSnapshot = await repository.getSnapshotForDay(owner, String(cardId), day);
  if (existingSnapshot) {
    if (card) await repository.upsertSnapshots([{
      ...existingSnapshot,
      on_hand: Number(card.on_hand || 0),
      market_price: choice.marketPrice,
      counted: choice.marketPrice != null && Number(card.on_hand) > 0,
      status: choice.marketPrice == null ? "no_price" : "priced",
      product_id: choice.productId,
      sub_type_name: choice.subTypeName,
    }]);
  }
  return { status: "matched", productId: choice.productId, subTypeName: choice.subTypeName, marketPrice: choice.marketPrice };
}

function localSnapshotDate(date = new Date(), timezone = process.env.MORNING_RUN_TIMEZONE || "America/New_York") {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

module.exports = { REFRESH_MS, createCardValueRepository, fingerprint, syncCardValues, saveManualMatch, localSnapshotDate };
