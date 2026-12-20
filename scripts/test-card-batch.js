// Batch card scan. No network, no database, no real card art: the photo is drawn here and every
// catalog row is shaped like a real TCGdex answer (checked live 2026-12-16).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");
const vaultLib = require("../lib/cardVault");
const { assess: assessAll } = require("../lib/cardBatch/assess");
const { createCatalog, finishesOf } = require("../lib/cardBatch/catalog");
const { readCards, readNumbers, countCards, freeOptions } = require("../lib/cardBatch/reader");
const { buildDrafts, SITES } = require("../lib/cardBatch/drafts");
const { scanPhoto, identifyCards, reviewCard, suggestionFor } = require("../lib/cardBatch/service");
const { detectCards, comparePictures } = require("../lib/cardBatch/python");

const noWait = async () => {};
const finish = (label, extra = {}) => ({ label, type: "holo", firstEdition: false, shadowless: false, special: false, productId: 1, market: null, source: null, updated: null, ...extra });
const charizardEx = { id: "sv03-125", name: "Charizard ex", localId: "125", set: "Obsidian Flames", setId: "sv03", total: 197, rarity: "Double rare", image: null,
  finishes: [finish("Holofoil", { market: 4.48, source: "TCGplayer market price, from TCGdex" })] };
const baseZard = { id: "base1-4", name: "Charizard", localId: "4", set: "Base Set", setId: "base1", total: 102, rarity: "Rare", image: null,
  finishes: [finish("Holofoil", { market: 991.32 }), finish("1st Edition, shadowless, Holofoil", { firstEdition: true, shadowless: true, special: true }), finish("shadowless, Holofoil", { shadowless: true, special: true, market: 1632.93 })] };
const classicZard = { ...baseZard, id: "cel25cc-CC002", set: "Celebrations Classic Collection", setId: "cel25cc", total: 25, finishes: [finish("Holofoil", { market: 90 })] };
const seen = (more = {}) => ({ pokemonCard: true, side: "front", name: "Charizard ex", number: "125/197", language: "English", firstEditionStamp: "not_seen", specialStamp: null, graded: false, ...more });
const goodCrop = { pixels_wide: 700, sharpness: 400, skin_fraction: 0, how: "outline" };
// Unless a test says otherwise, the second reading of the number agreed with the first.
const assess = (evidence) => assessAll({ secondNumber: evidence.seen?.number || null, ...evidence });
const codes = (result) => result.flags.map((row) => row.code);
const isBlank = (result) => Object.values(result.fields).every((value) => value === null);

test("print and picture agreeing on one card is high confidence", () => {
  const result = assess({ seen: seen(), found: { matches: [charizardEx], reprints: [] }, pictures: { "sv03-125": 317 }, crop: goodCrop });
  assert.equal(result.confidence, "high");
  assert.deepEqual(result.fields, { player: "Charizard ex", set: "Obsidian Flames", cardNumber: "125/197", rarity: "Double rare", variant: "Holofoil" });
});

test("every kind of doubt leaves the card facts blank", () => {
  const found = { matches: [charizardEx], reprints: [] };
  const cases = {
    reader_failed: { seen: null, readError: "busy" },
    card_back: { seen: seen({ side: "back" }), found },
    not_pokemon: { seen: seen({ pokemonCard: false }), found },
    unreadable: { seen: seen({ number: null }), found },
    catalog_down: { seen: seen(), catalogError: "503" },
    not_in_catalog: { seen: seen(), found: { matches: [], reprints: [] } },
    not_english: { seen: seen({ language: "Japanese" }), found },
    picture_mismatch: { seen: seen(), found, pictures: { "sv03-125": 4 } },
    total_missing: { seen: seen({ number: "125" }), found },
    several_matches: { seen: seen(), found: { matches: [charizardEx, baseZard], reprints: [] } },
  };
  for (const [code, evidence] of Object.entries(cases)) {
    const result = assess({ crop: goodCrop, ...evidence });
    assert.equal(result.confidence, "low", code);
    assert.ok(isBlank(result), `${code} must not fill anything in`);
    assert.ok(codes(result).includes(code), code);
  }
});

test("a missing or unsure picture check is never high confidence", () => {
  const found = { matches: [charizardEx], reprints: [] };
  assert.equal(assess({ seen: seen(), found, pictures: { "sv03-125": null }, crop: goodCrop }).confidence, "medium");
  assert.equal(assess({ seen: seen(), found, pictures: { "sv03-125": 60 }, crop: goodCrop }).confidence, "medium");
  assert.equal(assess({ seen: seen(), found, pictures: { "sv03-125": 300 }, crop: { ...goodCrop, pixels_wide: 120 } }).confidence, "medium");
});

test("a number made up from memory is caught: Base Set 2 Charizard read as 4/102", () => {
  const baseTwo = { ...baseZard, id: "base4-4", set: "Base Set 2", setId: "base4", total: 130 };
  const evidence = { seen: seen({ name: "Charizard", number: "4/102" }), found: { matches: [baseZard], reprints: [], siblings: [baseTwo] }, pictures: { "base1-4": 260, "base4-4": 180 }, crop: goodCrop };
  const conflict = assess({ ...evidence, secondNumber: "4/130" });
  assert.equal(conflict.confidence, "low");
  assert.ok(isBlank(conflict) && codes(conflict).includes("number_conflict"));
  assert.deepEqual(conflict.choices.map((choice) => choice.id), ["base1-4", "base4-4"]);
  const unclear = assess({ ...evidence, secondNumber: null });
  assert.equal(unclear.confidence, "low");
  assert.ok(isBlank(unclear) && unclear.pickedId === null, "an unconfirmed number fills in nothing, as with a Base Set 2 Ninetales read as Base Set");
  assert.ok(codes(unclear).includes("number_unconfirmed"));
  const agreed = assess({ ...evidence, secondNumber: "004/102" });
  assert.equal(agreed.confidence, "high");
  assert.equal(agreed.fields.set, "Base Set");
});

test("1st Edition and shadowless are flagged and the version stays blank, even when a stamp was seen", () => {
  const input = { found: { matches: [baseZard], reprints: [] }, pictures: { "base1-4": 260 }, crop: goodCrop };
  const plain = assess({ seen: seen({ name: "Charizard", number: "4/102" }), ...input });
  assert.equal(plain.fields.variant, null);
  assert.ok(codes(plain).includes("first_edition") && codes(plain).includes("shadowless"));
  const stamped = assess({ seen: seen({ name: "Charizard", number: "4/102", firstEditionStamp: "seen" }), ...input });
  assert.equal(stamped.fields.variant, null);
  assert.ok(codes(stamped).includes("first_edition_seen"));
});

test("a same-picture reprint blanks the set; a reprint with other artwork is ignored", () => {
  const found = { matches: [baseZard], reprints: [classicZard] };
  const read = seen({ name: "Charizard", number: "4/102" });
  const doubt = assess({ seen: read, found, pictures: { "base1-4": 260, "cel25cc-CC002": 240 }, crop: goodCrop });
  assert.equal(doubt.confidence, "medium");
  assert.equal(doubt.fields.set, null);
  assert.equal(doubt.pickedId, null);
  assert.equal(doubt.choices.length, 2);
  const clear = assess({ seen: read, found, pictures: { "base1-4": 260, "cel25cc-CC002": 20 }, crop: goodCrop });
  assert.equal(clear.fields.set, "Base Set");
});

const detail = (id, localId, name, set, official, variants) => ({ id, localId, name, rarity: "Rare", image: `https://assets.example/${id}`, set: { id: id.slice(0, id.length - localId.length - 1), name: set, cardCount: { official } }, variants_detailed: variants });
const holo = (productId, market) => ({ type: "holo", subtype: "unlimited", size: "standard", thirdParty: { tcgplayer: productId }, pricing: { tcgplayer: market ? { updated: "now", holofoil: { productId, marketPrice: market, lowPrice: 1 } } : null } });
const CARDS = {
  "base1-4": detail("base1-4", "4", "Charizard", "Base Set", 102, [holo(42382, 991.32), { type: "holo", subtype: "shadowless", size: "standard", thirdParty: { tcgplayer: 106999 }, pricing: { tcgplayer: null } }, { type: "holo", size: "jumbo", pricing: { tcgplayer: { holofoil: { marketPrice: 5 } } } }]),
  "base4-4": detail("base4-4", "4", "Charizard", "Base Set 2", 130, [holo(42479, 508.09)]),
  "B1-4": detail("B1-4", "4", "Charizard", "Phone Set", 102, []),
  "cel25cc-CC002": detail("cel25cc-CC002", "CC002", "Charizard", "Celebrations Classic Collection", 25, [holo(1, 90)]),
};
function catalogFetch(log = []) {
  return async (url) => {
    log.push(url);
    const reply = (body) => ({ ok: true, status: 200, json: async () => body });
    if (url.endsWith("/series/tcgp")) return reply({ sets: [{ id: "B1" }] });
    if (url.includes("/cards?name=")) return reply([...Object.values(CARDS), { id: "base5-4", localId: "4", name: "Dark Charizard" }].map(({ id, localId, name }) => ({ id, localId, name })));
    const card = CARDS[decodeURIComponent(url.split("/cards/")[1])];
    return card ? reply(card) : { ok: false, status: 404 };
  };
}

test("the catalog uses the number after the slash, skips phone-game cards and other names, and reports reprints", async () => {
  const catalog = createCatalog({ fetchImpl: catalogFetch(), csv: {} });
  const found = await catalog.find({ name: "Charizard", number: "004/102" });
  assert.deepEqual(found.matches.map((card) => card.id), ["base1-4"]);
  assert.deepEqual(found.reprints.map((card) => card.id), ["cel25cc-CC002"]);
  assert.deepEqual(found.siblings.map((card) => card.id), ["base4-4"]);
  assert.equal((await catalog.find({ name: "Charizard", number: "4" })).matches.length, 2);
  assert.equal((await catalog.find({ name: "Charizard", number: "4/999" })).matches.length, 0);
});

test("only real TCGplayer market prices are used, and jumbo cards are left out", async () => {
  const finishes = finishesOf(CARDS["base1-4"]);
  assert.deepEqual(finishes.map((row) => [row.label, row.market]), [["Holofoil", 991.32], ["shadowless, Holofoil", null]]);
  const csv = { getGroups: async () => [{ groupId: 1663, name: "Base Set (Shadowless)" }], getPrices: async () => [{ productId: 106999, subTypeName: "Holofoil", marketPrice: 1632.93 }, { productId: 5, subTypeName: "Holofoil", marketPrice: 1 }] };
  const catalog = createCatalog({ fetchImpl: catalogFetch(), csv });
  const priced = await catalog.withPrices({ set: "Base Set", finishes });
  assert.deepEqual(priced.finishes.map((row) => row.market), [991.32, 1632.93]);
  const down = createCatalog({ fetchImpl: catalogFetch(), csv: { getGroups: async () => { throw new Error("down"); } } });
  assert.equal((await down.withPrices({ set: "Base Set", finishes })).finishes[1].market, null);
});

test("the photo reader is free only, retries when busy, and never invents a row", async () => {
  const options = freeOptions(() => {});
  assert.equal(options.allowPaid, false);
  for (const paid of ["openai", "anthropic", "deepseek"]) assert.ok(options.hold(paid));
  assert.equal(options.hold("gemini"), null);
  let calls = 0;
  const busyOnce = async (request, opts) => {
    calls += 1;
    if (calls === 1) throw new Error("503");
    const text = JSON.stringify({ cards: [{ photo: 2, name: "B", number: "2/10" }, { photo: 1, name: "A", number: "1/10", firstEditionStamp: "maybe" }] });
    opts.validateText(text);
    return { text, provider: "gemini" };
  };
  const rows = await readCards({ crops: [Buffer.from("a"), Buffer.from("b")], generateText: busyOnce, wait: noWait });
  assert.deepEqual(rows.map((row) => row.seen.name), ["A", "B"]);
  assert.equal(rows[0].seen.firstEditionStamp, "cannot_tell");
  const short = async () => ({ text: JSON.stringify({ cards: [{ photo: 1, name: "A" }] }), provider: "gemini" });
  const failed = await readCards({ crops: [Buffer.from("a"), Buffer.from("b")], generateText: short, wait: noWait });
  assert.ok(failed.every((row) => row.seen === null && row.error));
  const numbers = await readNumbers({ strips: [Buffer.from("a"), Buffer.from("b")], generateText: async () => ({ text: '{"numbers":[{"photo":2,"number":null},{"photo":1,"number":"4/130"}]}' }), wait: noWait });
  assert.deepEqual(numbers, ["4/130", null]);
  const count = await countCards({ photo: Buffer.from("a"), mediaType: "image/jpeg", generateText: async () => ({ text: '{"count":2,"boxes":[[0,0,500,500],[9,9,1,1]]}' }), wait: noWait });
  assert.deepEqual(count, { count: 2, boxes: [[0, 0, 500, 500]] });
});

test("when the main reader is busy the cards go to the backup in pairs, in the right order", async () => {
  const sizes = [];
  const onlyPairs = async (request) => {
    sizes.push(request.images.length);
    if (request.images.length > 2) throw new Error("503");
    const cards = request.images.map((image, i) => ({ photo: i + 1, name: Buffer.from(image.base64, "base64").toString() }));
    return { text: JSON.stringify({ cards }), provider: "groq", model: "backup" };
  };
  const crops = ["a", "b", "c", "d", "e"].map((name) => Buffer.from(name));
  const rows = await readCards({ crops, generateText: onlyPairs, wait: noWait });
  assert.deepEqual(rows.map((row) => row.seen.name), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(sizes, [5, 5, 2, 2, 1]);
  let holds = null;
  await countCards({ photo: Buffer.from("a"), mediaType: "image/jpeg", generateText: async (_, opts) => { holds = opts.hold("groq"); return { text: '{"count":0,"boxes":[]}' }; }, wait: noWait });
  assert.ok(holds, "the backup reads print only; it never draws card outlines");
});

/** A vault in a temp file, with every outside service replaced. */
function workshop({ count = 1, found = { matches: [charizardEx], reprints: [] }, read = seen(), score = 300 } = {}) {
  const vault = vaultLib.createVault(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bl-batch-test-")), "vault.json"));
  const files = new Map();
  const deps = {
    closestPictures: async (_crop, refs) => refs.map(() => ({ score: 0, listed: false })),
    catalog: { sameName: async () => [], find: async () => found, picture: async () => Buffer.from("ref"), withPrices: async (entry) => entry },
    countCards: async () => ({ count, boxes: [] }),
    detectCards: async () => ({ overlay: Buffer.from("o"), cards: [{ ...goodCrop, index: 1, bytes: Buffer.from("crop") }] }),
    comparePictures: async (_crop, refs) => refs.map(() => ({ inliers: score, upside_down: false })),
    readCards: async (crops) => crops.map(() => ({ seen: read, error: null, reader: "gemini" })),
    numberStrip: async (bytes) => bytes,
    readNumbers: async (strips) => strips.map(() => read.number),
    turnOver: async (bytes) => bytes,
    upload: async (name, bytes) => { files.set(name, bytes); return name; },
    download: async (name) => files.get(name),
    addCard: async (card) => vaultLib.addCard(vault, card),
    getCard: async (id) => vaultLib.getCard(vault, id),
    updateCard: async (id, patch) => vaultLib.updateCard(vault, id, patch),
  };
  const scan = () => scanPhoto({ userId: "u1", photo: Buffer.from("p"), mediaType: "image/jpeg", extension: "jpg", deps });
  const review = (cardId, patch) => reviewCard({ cardId, patch, deps });
  return { vault, deps, scan, review };
}

test("every card is in the vault for review before it is identified, with no price and not for sale", async () => {
  const { vault, deps, scan } = workshop({ count: 3 });
  const result = await scan();
  assert.equal(result.missed, 2, "cards the reader counted but the cropper missed are reported");
  const [saved] = vaultLib.listCards(vault);
  assert.equal(saved.needsReview, true);
  assert.equal(saved.price, undefined);
  assert.equal(saved.listed, 0);
  assert.equal(saved.fields.scan.forSale, false);
  assert.deepEqual(saved.fields.scan.soldComps, { status: "off", sales: [] });
  const [card] = await identifyCards({ cardIds: [saved.id], deps });
  assert.equal(card.fields.player, "Charizard ex");
  assert.equal(card.needsReview, true, "even a sure match waits for the owner");
  assert.equal(card.price, undefined, "a suggestion never becomes the price by itself");
  assert.equal(suggestionFor(card).amount, 4.48);
});

test("the price changes only when the owner types one or taps the suggestion", async () => {
  const { deps, scan, review } = workshop();
  const { cards: [{ id }] } = await scan();
  await identifyCards({ cardIds: [id], deps });
  assert.equal((await review(id, { confirm: true })).price, undefined);
  assert.equal((await review(id, { price: 6.5 })).price, 6.5);
  assert.equal((await review(id, { useSuggestion: true })).price, 4.48);
  assert.equal((await review(id, { price: "" })).price, undefined);
  await assert.rejects(review(id, { price: -1 }), /above 0/);
});

test("the owner must pick a reprint's set and the version before the card counts as checked", async () => {
  const { deps, scan, review } = workshop({ found: { matches: [baseZard], reprints: [classicZard] }, read: seen({ name: "Charizard", number: "4/102" }) });
  const { cards: [{ id }] } = await scan();
  await identifyCards({ cardIds: [id], deps });
  await assert.rejects(review(id, { confirm: true }), /set/);
  await assert.rejects(review(id, { pickId: "made-up" }), /not one of the matches/);
  const picked = await review(id, { pickId: "base1-4" });
  assert.equal(picked.fields.set, "Base Set");
  assert.equal(suggestionFor(picked), null, "no suggestion until the version is known");
  await assert.rejects(review(id, { confirm: true }), /version/);
  await assert.rejects(review(id, { variant: "Gold" }), /exists/);
  const done = await review(id, { variant: "shadowless, Holofoil", confirm: true });
  assert.equal(done.needsReview, false);
  assert.equal(suggestionFor(done).amount, 1632.93);
});

test("drafts appear only for a checked card marked for sale, and wait for approval", async () => {
  const { deps, scan, review } = workshop();
  const { cards: [{ id }] } = await scan();
  await identifyCards({ cardIds: [id], deps });
  await assert.rejects(review(id, { forSale: true }), /Check the card first/);
  assert.equal((await review(id, { confirm: true })).fields.scan.drafts, null);
  const drafts = (await review(id, { forSale: true })).fields.scan.drafts;
  assert.deepEqual(Object.keys(drafts), ["ebay", "facebook", "tiktok", "store"]);
  assert.ok(Object.values(drafts).every((draft) => draft.status === "waiting" && draft.price === null));
  await assert.rejects(review(id, { approveDraft: "ebay" }), /condition and price/);
  await review(id, { condition: "Near Mint", price: 5 });
  const edited = await review(id, { editDraft: { site: "ebay", title: "My own title" } });
  assert.equal(edited.fields.scan.drafts.ebay.title, "My own title");
  const approved = await review(id, { approveDraft: "ebay" });
  assert.equal(approved.fields.scan.drafts.ebay.status, "approved");
  assert.equal(approved.listed, 0, "approving a draft lists nothing");
  const changed = await review(id, { price: 7 });
  assert.equal(changed.fields.scan.drafts.ebay.status, "waiting", "a new price needs a new approval");
  assert.equal(changed.fields.scan.drafts.ebay.title, "My own title");
  assert.equal((await review(id, { forSale: false })).fields.scan.drafts, null);
});

test("typing different facts drops the catalog match, its suggestion and the drafts", async () => {
  const { deps, scan, review } = workshop();
  const { cards: [{ id }] } = await scan();
  await identifyCards({ cardIds: [id], deps });
  await review(id, { confirm: true });
  await review(id, { forSale: true });
  const typed = await review(id, { set: "Another Set" });
  assert.equal(typed.needsReview, true);
  assert.equal(typed.fields.variant, null);
  assert.equal(typed.fields.scan.drafts, null);
  assert.equal(suggestionFor(typed), null);
});

test("a stamped card is never offered the plain card's price", async () => {
  const { deps, scan, review } = workshop({ read: seen({ specialStamp: "Pikachu pumpkin" }) });
  const { cards: [{ id }] } = await scan();
  const [card] = await identifyCards({ cardIds: [id], deps });
  assert.ok(card.fields.scan.flags.some((row) => row.code === "special_stamp"));
  assert.equal(suggestionFor(card), null);
  await assert.rejects(review(id, { useSuggestion: true }), /no suggested price/);
});

test("when the number is unreadable the closest pictures are offered and nothing is filled in", async () => {
  const { deps, scan, review } = workshop({ read: seen({ number: null }) });
  const other = { ...charizardEx, id: "other-1", set: "Other Set" };
  const unlike = { ...charizardEx, id: "unlike-1", set: "Unlike Set" };
  const matching = { ...deps,
    catalog: { ...deps.catalog, sameName: async () => [unlike, other, charizardEx] },
    closestPictures: async () => [{ score: 5, listed: false }, { score: 40, listed: true }, { score: 90, listed: true }] };
  const { cards: [{ id }] } = await scan();
  const [card] = await identifyCards({ cardIds: [id], deps: matching });
  const { scan: result } = card.fields;
  assert.deepEqual(result.choices.map((choice) => choice.id), [charizardEx.id, "other-1"], "best picture first, unlike ones left out");
  assert.ok(result.flags.some((row) => row.code === "picture_choices"));
  assert.equal(result.confidence, "low");
  assert.equal(result.pickedId, null);
  for (const key of ["player", "set", "cardNumber", "variant"]) assert.equal(card.fields[key], null, key);
  assert.equal(card.price, undefined);
  const picked = await review(id, { pickId: "other-1" });
  assert.equal(picked.fields.set, "Other Set", "the owner's pick fills it in");
  assert.equal(picked.needsReview, true);
});

test("a failed picture search still leaves the card in review", async () => {
  const { deps, scan } = workshop({ read: seen({ number: null }) });
  const { cards: [{ id }] } = await scan();
  const broken = { ...deps, catalog: { ...deps.catalog, sameName: async () => { throw new Error("offline"); } } };
  const [card] = await identifyCards({ cardIds: [id], deps: broken });
  assert.equal(card.fields.scan.evidence.artworkError, "offline");
  assert.deepEqual(card.fields.scan.choices, []);
});

test("a misread number offers close matches and fills in nothing", () => {
  const result = assess({ seen: seen({ number: "125/191" }), found: { matches: [], reprints: [], near: [charizardEx] }, crop: goodCrop });
  assert.ok(isBlank(result) && codes(result).includes("not_in_catalog"));
  assert.deepEqual(result.choices.map((choice) => choice.id), ["sv03-125"]);
  assert.equal(result.pickedId, null);
});

test("a made-up site name cannot damage the drafts, and odd prices are refused", async () => {
  const { deps, scan, review } = workshop();
  const { cards: [{ id }] } = await scan();
  await identifyCards({ cardIds: [id], deps });
  await review(id, { confirm: true });
  await review(id, { forSale: true });
  for (const site of ["__proto__", "constructor", "amazon"]) {
    await assert.rejects(review(id, { editDraft: { site, title: "x", description: "y" } }), /no draft/);
    await assert.rejects(review(id, { approveDraft: site }), /no draft/);
  }
  await assert.rejects(review(id, { price: true }), /above 0/);
  await review(id, { editDraft: { site: "ebay", title: "Mine", description: "Mine" } });
  const changed = await review(id, { condition: "Damaged" });
  assert.equal(changed.fields.scan.drafts.ebay.outdated, true, "edited wording is marked once the facts move on");
});

test("an edit made while the reader is working is kept", async () => {
  const { deps, scan, review } = workshop();
  const { cards: [{ id }] } = await scan();
  const slow = { ...deps, readCards: async (crops) => { await review(id, { player: "Typed by owner" }); return deps.readCards(crops); } };
  const [card] = await identifyCards({ cardIds: [id], deps: slow });
  assert.equal(card.fields.player, "Typed by owner");
});

test("identifying again never touches a card the owner already checked", async () => {
  const { deps, scan, review } = workshop();
  const { cards: [{ id }] } = await scan();
  await identifyCards({ cardIds: [id], deps });
  await review(id, { confirm: true });
  await assert.rejects(identifyCards({ cardIds: [id], deps }), /not waiting for review/);
});

test("an upside-down card is turned the right way up and its photo replaced", async () => {
  const { deps, scan } = workshop();
  const { cards: [{ id, frontImage }] } = await scan();
  const turning = { ...deps, comparePictures: async (_crop, refs) => refs.map(() => ({ inliers: 300, upside_down: true })), turnOver: async () => Buffer.from("turned") };
  const [card] = await identifyCards({ cardIds: [id], deps: turning });
  assert.notEqual(card.frontImage, frontImage);
  assert.equal(String(await deps.download(card.frontImage)), "turned");
});

test("draft titles fit each site and state only confirmed facts", () => {
  const fields = { player: "Charizard", set: "A Very Long Expansion Name That Goes On And On Forever Edition", cardNumber: "4/102", variant: "1st Edition, shadowless, Holofoil", rarity: "Rare" };
  const drafts = buildDrafts({ fields, onHand: 1, frontImage: "x" });
  for (const [site, draft] of Object.entries(drafts)) assert.ok(draft.title.length <= SITES[site].titleMax && draft.title.startsWith("Charizard 4/102"));
  assert.doesNotMatch(JSON.stringify(drafts), /mint|rare find|authentic|investment/i);
  assert.throws(() => buildDrafts({ fields: { player: "Charizard" } }), /Confirm the card/);
});

test("nothing in the batch scan can list, post or call a paid reader", () => {
  const dir = path.join(__dirname, "..");
  const files = [...fs.readdirSync(path.join(dir, "lib/cardBatch")).map((f) => `lib/cardBatch/${f}`), ...fs.readdirSync(path.join(dir, "pages/api/card-batch")).map((f) => `pages/api/card-batch/${f}`), "components/CardBatchReview.js", "components/CardReviewRow.js", "components/CardDrafts.js"];
  for (const file of files) {
    const code = fs.readFileSync(path.join(dir, file), "utf8");
    assert.doesNotMatch(code, /post-everything|list-this|publish|AddItem|socialMediaPosters|multiPlatformPoster|supabaseInventory|ANTHROPIC_API_KEY|OPENAI_API_KEY/, file);
  }
});

/** A drawn card: plain shapes and lines, unlike any real card. */
async function drawnCard(seed) {
  let n = seed;
  const next = (max) => { n = (n * 16807) % 2147483647; return n % max; };
  const marks = Array.from({ length: 90 }, () => `<rect x="${40 + next(520)}" y="${60 + next(740)}" width="${8 + next(60)}" height="${4 + next(30)}" fill="hsl(${next(360)},70%,${25 + next(45)}%)"/>`).join("");
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="894"><rect width="640" height="894" rx="28" fill="#f4d23c"/><rect x="28" y="28" width="584" height="838" fill="#dfe8ee"/>${marks}</svg>`)).png().toBuffer();
}
const hasCropper = require("node:child_process").spawnSync(process.env.PYTHON_BIN || "python", ["-c", "import cv2, numpy, PIL"]).status === 0;

test("six tilted cards in one photo are all found, cropped and told apart", { skip: hasCropper ? false : "opencv is not installed here" }, async () => {
  const cards = await Promise.all([11, 22, 33, 44, 55, 66].map(drawnCard));
  const layers = await Promise.all(cards.map(async (card, i) => ({
    input: await sharp(card).rotate([4, -6, 180, 8, -3, 5][i], { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer(),
    left: 120 + (i % 3) * 860, top: 120 + Math.floor(i / 3) * 1120,
  })));
  const photo = await sharp({ create: { width: 2760, height: 2400, channels: 3, background: "#33424d" } }).composite(layers).jpeg().toBuffer();
  const { cards: found } = await detectCards({ photo, extension: "jpg" });
  assert.equal(found.length, 6);
  for (const [i, crop] of found.entries()) {
    const scores = await comparePictures(crop.bytes, cards);
    const best = scores.reduce((top, row, at) => (row.inliers > scores[top].inliers ? at : top), 0);
    assert.equal(best, i, "crops come back in reading order");
    assert.equal(scores[best].upside_down, i === 2);
  }
  const { cards: one } = await detectCards({ photo, extension: "jpg", single: true });
  assert.equal(one.length, 1);
});
