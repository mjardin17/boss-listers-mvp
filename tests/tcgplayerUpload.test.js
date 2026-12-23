"use strict";

// tests/tcgplayerUpload.test.js — the TCGplayer upload file builder: column
// shape from TCGplayer's official glossary, condition mapping, price-suggestion
// rules (Medium/High only), never-guess matching, the listing guard, CSV
// write/parse, and the plain-words stock comparison for the read-back import.

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  UPLOAD_COLUMNS,
  REFERENCE_COLUMNS,
  EDITABLE_COLUMNS,
  CONDITIONS,
  DISAGREE_PCT,
  mapCondition,
  baseCondition,
  makeCacheKey,
  makeFieldsKey,
  money,
  rowsToCsv,
  buildUploadRows,
  parseCsvText,
  readTcgExport,
  compareStock,
  buildImportMessages,
} = require("../lib/tcgplayer/format");
const { deriveFieldsFromTitle } = require("../lib/tcgplayer/catalog");

const MATCH = {
  status: "matched",
  productId: 451396,
  subTypeName: "Normal",
  productName: "Charizard ex",
  setName: "SV03: Obsidian Flames",
  number: "125/197",
  rarity: "Double Rare",
  productLine: "Pokemon",
  marketPrice: 5.42,
  directLow: 4.99,
  lowPrice: 4.5,
};

function item(overrides = {}) {
  return {
    key: "stock:IH-1",
    title: "Charizard ex 125/197 Obsidian Flames",
    quantity: 2,
    condition: "Near Mint",
    fields: { name: "Charizard ex", set: "SV03: Obsidian Flames", cardNumber: "125/197" },
    ...overrides,
  };
}

test("column list matches TCGplayer's official CSV glossary", () => {
  assert.equal(UPLOAD_COLUMNS.length, 17);
  assert.equal(UPLOAD_COLUMNS[0], "TCGplayer ID");
  assert.equal(UPLOAD_COLUMNS[15], "Add to Quantity");
  assert.equal(UPLOAD_COLUMNS[16], "TCG Marketplace Price");
  assert.equal(REFERENCE_COLUMNS.length, 15);
  assert.deepEqual(EDITABLE_COLUMNS, ["Add to Quantity", "TCG Marketplace Price"]);
  assert.ok(!UPLOAD_COLUMNS.includes("My Store Price"), "Pro-only columns stay out of the file");
});

test("condition mapping accepts only TCGplayer's five conditions and known abbreviations", () => {
  assert.equal(mapCondition("Near Mint").condition, "Near Mint");
  assert.equal(mapCondition("nm").condition, "Near Mint");
  assert.equal(mapCondition("LP").condition, "Lightly Played");
  assert.equal(mapCondition("moderately played").condition, "Moderately Played");
  assert.equal(mapCondition("HP").condition, "Heavily Played");
  assert.equal(mapCondition("dmg").condition, "Damaged");
  assert.ok(mapCondition("").error, "blank stays blank");
  assert.ok(mapCondition("Raw").error, "raw is not guessed to Near Mint");
  assert.ok(mapCondition("PSA 9").graded, "graded cards are flagged, not mapped");
  assert.equal(CONDITIONS.length, 5);
});

test("baseCondition reads the foil spelling onto the base condition", () => {
  assert.equal(baseCondition("Near Mint Foil"), "Near Mint");
  assert.equal(baseCondition("Lightly Played"), "Lightly Played");
  assert.equal(baseCondition("Gem Mint"), null);
});

test("a matched, confident card becomes a ready row with every official column", () => {
  const built = buildUploadRows({
    items: [item()],
    matches: { "stock:IH-1": MATCH },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "Medium" } },
  });
  assert.equal(built.readyCount, 1);
  assert.equal(built.blockedCount, 0);
  assert.equal(built.needsManualMatch.length, 0);
  const [row] = built.rows;
  assert.equal(row.ready, true);
  assert.equal(row.cells["TCGplayer ID"], "451396");
  assert.equal(row.cells["Product Line"], "Pokemon");
  assert.equal(row.cells["Set Name"], "SV03: Obsidian Flames");
  assert.equal(row.cells["Product Name"], "Charizard ex");
  assert.equal(row.cells["Number"], "125/197");
  assert.equal(row.cells["Rarity"], "Double Rare");
  assert.equal(row.cells["Condition"], "Near Mint");
  assert.equal(row.cells["TCG Market Price"], "5.42");
  assert.equal(row.cells["TCG Direct Low"], "4.99");
  assert.equal(row.cells["TCG Low Price"], "4.50");
  assert.equal(row.cells["Total Quantity"], "0");
  assert.equal(row.cells["Pending Quantity"], "0");
  assert.equal(row.cells["Photo URL"], "");
  assert.equal(row.cells["Title"], "");
  assert.equal(row.cells["Add to Quantity"], "2");
  assert.equal(row.cells["TCG Marketplace Price"], "5.50");
  assert.ok(built.csv.startsWith(UPLOAD_COLUMNS.join(",")));
  assert.equal(built.csv.split("\n").length, 2);
});

test("Low or missing consensus confidence leaves the price blank and keeps the row out of the file", () => {
  const built = buildUploadRows({
    items: [item()],
    matches: { "stock:IH-1": MATCH },
    consensusBy: { "stock:IH-1": { value: 4.2, confidence: "Low" } },
  });
  assert.equal(built.readyCount, 0);
  assert.equal(built.csv, "");
  const [row] = built.rows;
  assert.equal(row.ready, false);
  assert.equal(row.cells["TCG Marketplace Price"], "");
  assert.ok(row.warnings.some((w) => /No price yet/.test(w)), "row is flagged in plain words");
  assert.equal(row.confidence, "Low");
});

test("Joshua's price, quantity and condition edits override the suggestions", () => {
  const built = buildUploadRows({
    items: [item({ condition: "lp" })],
    matches: { "stock:IH-1": MATCH },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "High" } },
    edits: { "stock:IH-1": { price: "6.25", quantity: 3, condition: "Lightly Played" } },
  });
  const [row] = built.rows;
  assert.equal(row.ready, true);
  assert.equal(row.cells["TCG Marketplace Price"], "6.25");
  assert.equal(row.cells["Add to Quantity"], "3");
  assert.equal(row.cells["Condition"], "Lightly Played");
});

test("rows never matchable to a catalog product go to needs a manual match and are never guessed", () => {
  const built = buildUploadRows({
    items: [item({ key: "a", title: "Mystery card" }), item({ key: "b", title: "Two finishes" })],
    matches: {
      a: { status: "no_match", reason: "No TCGplayer catalog product has this exact name and number." },
      b: { status: "needs_pick", reason: "Several printings match this card — pick the right one by hand (never guessed here).", choices: [{ productId: 1, subTypeName: "Normal" }] },
    },
    consensusBy: { a: null, b: null },
  });
  assert.equal(built.rows.length, 0);
  assert.equal(built.readyCount, 0);
  assert.equal(built.needsManualMatch.length, 2);
  assert.equal(built.needsManualMatch[0].reason.includes("exact name and number"), true);
  assert.equal(built.needsManualMatch[1].choices.length, 1);
  assert.equal(built.csv, "");
});

test("the Base Set 2 Charizard 4/130 never reaches a row or the CSV", () => {
  const built = buildUploadRows({
    items: [
      item({ key: "blocked1", title: "Charizard 4/130 Base Set 2", fields: { name: "Charizard", set: "Base Set 2", cardNumber: "4/130" } }),
      item({ key: "blocked2", title: "Charizard", fields: { name: "Charizard", set: "Base2", cardNumber: "4" } }),
      item({ key: "ok", title: "Pikachu 58/165" }),
    ],
    matches: { blocked1: MATCH, blocked2: MATCH, ok: MATCH },
    consensusBy: { blocked1: { value: 10, confidence: "High" }, blocked2: { value: 10, confidence: "High" }, ok: { value: 1, confidence: "High" } },
  });
  assert.equal(built.blockedCount, 2, "counted, never named");
  assert.equal(built.rows.length, 1);
  assert.equal(built.rows[0].key, "ok");
  assert.ok(!built.csv.includes("Charizard 4/130"));
  const serialized = JSON.stringify(built);
  assert.ok(!serialized.includes("4/130"), "no blocked name leaks into the response");
});

test("TCGplayer market price more than 30% off our consensus flags the row", () => {
  assert.equal(DISAGREE_PCT, 0.3);
  const far = buildUploadRows({
    items: [item()],
    matches: { "stock:IH-1": { ...MATCH, marketPrice: 9.1 } },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "Medium" } },
  });
  assert.ok(far.rows[0].warnings.some((w) => /more than 30% apart/.test(w)));
  const close = buildUploadRows({
    items: [item()],
    matches: { "stock:IH-1": { ...MATCH, marketPrice: 5.7 } },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "Medium" } },
  });
  assert.ok(!close.rows[0].warnings.some((w) => /more than 30% apart/.test(w)));
});

test("a previous TCGplayer export turns Add to Quantity into the right difference", () => {
  const built = buildUploadRows({
    items: [item({ quantity: 3 })],
    matches: { "stock:IH-1": MATCH },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "Medium" } },
    importCache: {
      [makeCacheKey("Charizard ex", "125/197", "Near Mint")]: { sku: "1234567", totalQuantity: 1, price: "5.00" },
    },
  });
  const [row] = built.rows;
  assert.equal(row.cells["TCGplayer ID"], "1234567", "his own SKU wins over the product ID");
  assert.equal(row.cells["Add to Quantity"], "2");
  assert.equal(row.cells["Total Quantity"], "1");
  assert.ok(row.warnings.some((w) => /BossListers has 3 copies/.test(w) && /showed 1/.test(w)));
  assert.ok(!row.warnings.some((w) => /catalog product ID/.test(w)));
});

test("without his SKU the row uses the catalog product ID and says so", () => {
  const built = buildUploadRows({
    items: [item()],
    matches: { "stock:IH-1": MATCH },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "Medium" } },
  });
  const [row] = built.rows;
  assert.equal(row.cells["TCGplayer ID"], "451396");
  assert.equal(row.usedProductId, true);
  assert.ok(row.warnings.some((w) => /Upload 1–2 test rows first/.test(w)));
});

test("quantity and price rules: whole numbers only, at least one cent", () => {
  const half = buildUploadRows({
    items: [item({ quantity: 1.5 })],
    matches: { "stock:IH-1": MATCH },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "Medium" } },
  });
  assert.equal(half.rows[0].ready, false);
  assert.ok(half.rows[0].warnings.some((w) => /whole number/.test(w)));

  const cheap = buildUploadRows({
    items: [item()],
    matches: { "stock:IH-1": MATCH },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "Medium" } },
    edits: { "stock:IH-1": { price: "0" } },
  });
  assert.equal(cheap.rows[0].ready, false);
  assert.ok(cheap.rows[0].warnings.some((w) => /\$0\.01/.test(w)));
});

test("cards sent to grade instead are counted out of the upload", () => {
  const built = buildUploadRows({
    items: [item({ key: "grade-me" }), item()],
    matches: { "grade-me": MATCH, "stock:IH-1": MATCH },
    consensusBy: { "grade-me": { value: 5, confidence: "High" }, "stock:IH-1": { value: 5, confidence: "High" } },
    gradeKeys: ["grade-me"],
  });
  assert.equal(built.gradeSentCount, 1);
  assert.equal(built.rows.length, 1);
  assert.equal(built.readyCount, 1);
});

test("graded cards are sent to the manual list, not into the pricing file", () => {
  const built = buildUploadRows({
    items: [item({ fields: { name: "Charizard", set: "Base Set", cardNumber: "4", graded: true } })],
    matches: { "stock:IH-1": MATCH },
    consensusBy: { "stock:IH-1": { value: 100, confidence: "High" } },
  });
  assert.equal(built.rows.length, 0);
  assert.equal(built.needsManualMatch.length, 1);
  assert.ok(/photos/.test(built.needsManualMatch[0].reason));
});

test("CSV writing escapes commas and quotes, and parsing reads them back", () => {
  const built = buildUploadRows({
    items: [item()],
    matches: { "stock:IH-1": { ...MATCH, productName: "Dragon, \"the\" hidden" } },
    consensusBy: { "stock:IH-1": { value: 5.5, confidence: "Medium" } },
  });
  assert.ok(built.csv.includes("\"Dragon, \"\"the\"\" hidden\""));
  const table = parseCsvText(built.csv);
  assert.equal(table[0].length, UPLOAD_COLUMNS.length);
  assert.equal(table[1][UPLOAD_COLUMNS.indexOf("Product Name")], "Dragon, \"the\" hidden");
});

test("readTcgExport reads a Seller Portal export and rejects anything else", () => {
  const csv = [
    "\uFEFFTCGplayer ID,Product Line,Set Name,Product Name,Number,Condition,Total Quantity,Add to Quantity,TCG Marketplace Price",
    "1234567,Pokemon,SV03: Obsidian Flames,Charizard ex,125/197,Near Mint,3,0,5.50",
    "7654321,Pokemon,SV03: Obsidian Flames,Pidgey ex,165/197,Lightly Played,1,0,1.25",
    "",
  ].join("\r\n");
  const read = readTcgExport(csv);
  assert.equal(read.error, undefined);
  assert.equal(read.rows.length, 2);
  assert.equal(read.rows[0].tcgId, "1234567");
  assert.equal(read.rows[0].name, "Charizard ex");
  assert.equal(read.rows[0].totalQuantity, 3);
  assert.equal(read.rows[1].condition, "Lightly Played");

  const wrong = readTcgExport("Name,Price\nCharizard,5");
  assert.ok(wrong.error && wrong.error.includes("TCGplayer ID"));
  assert.ok(readTcgExport("").error);
});

test("compareStock explains every difference in plain words", () => {
  const tcgRows = readTcgExport([
    "TCGplayer ID,Product Line,Set Name,Product Name,Number,Condition,Total Quantity,TCG Marketplace Price",
    "1,Pokemon,SV03: Obsidian Flames,Charizard ex,125/197,Near Mint,3,5.50",
    "2,Pokemon,SV01: Scarlet & Violet,Pikachu,58/165,Near Mint,1,0.25",
    "3,Pokemon,SV01: Scarlet & Violet,Mew ex,52/198,Near Mint,2,4.00",
    "",
  ].join("\n")).rows;
  const stock = [
    { sku: "IH-1", title: "Charizard ex 125/197 Obsidian Flames", quantity: 2, condition: "Near Mint", price: 5.5 },
    { sku: "IH-2", title: "Charizard ex 125/197 Obsidian Flames", quantity: 1, condition: "Near Mint", price: 5.5 },
    { sku: "IH-3", title: "Pikachu 58/165", quantity: 1, condition: "Near Mint", price: 0.25 },
    { sku: "IH-4", title: "Lugia V 186/196", quantity: 4, condition: "Near Mint", price: 9 },
  ];
  const result = compareStock(tcgRows, stock);

  const pikachu = result.matched.find((m) => m.label.includes("Pikachu"));
  assert.ok(pikachu.message.includes("both say 1 copy"));
  const mew = result.onlyOnTcg.find((m) => m.label.includes("Mew ex"));
  assert.ok(mew.message.includes("not in BossListers stock"));
  const charizard = result.ambiguous.find((m) => m.label.includes("Charizard"));
  assert.ok(charizard.message.includes("matches 2 BossListers items"));
  const lugia = result.onlyInBoss.find((m) => m.title.includes("Lugia"));
  assert.ok(lugia.message.includes("not in this TCGplayer export"));

  const diff = compareStock(
    [readTcgExport("TCGplayer ID,Product Name,Number,Total Quantity,TCG Marketplace Price\n999,Charizard ex,125/197,4,5.50\n").rows[0]],
    [{ sku: "IH-9", title: "Charizard ex 125/197", quantity: 2, condition: "Near Mint", price: 6 }],
  );
  assert.ok(diff.matched[0].message.includes("TCGplayer shows 4, BossListers stock shows 2 — TCGplayer is 2 ahead"));
  assert.ok(diff.matched[0].message.includes("Prices differ too"));
});

test("keys are normalized the same way everywhere", () => {
  assert.equal(makeCacheKey("Charizard ex", "125/197", "Near Mint"), makeCacheKey("charizard  EX", "0125/197", "near mint"));
  assert.ok(makeFieldsKey({ name: "Charizard ex", set: "SV03: Obsidian Flames", cardNumber: "125/197" })
    === makeFieldsKey({ name: "charizard ex", set: "sv03 obsidian flames", cardNumber: "125/197" }));
  assert.equal(money(5.5), "5.50");
  assert.equal(money(null), "");
});

test("Buddy opens the TCGplayer upload screen by name", () => {
  const { resolvePage } = require("../lib/buddy/navigation");
  assert.equal(resolvePage("tcgplayer file").path, "/tcgplayer-upload");
  assert.equal(resolvePage("tcgplayer upload").path, "/tcgplayer-upload");
  assert.equal(resolvePage("tcgplayer csv").path, "/tcgplayer-upload");

  const { routeIntent } = require("../lib/buddy/intentRouter");
  assert.equal(routeIntent("tcgplayer upload file").path, "/tcgplayer-upload");
  assert.equal(routeIntent("post my tcgplayer upload file").path, "/tcgplayer-upload");
  assert.equal(routeIntent("give me the tcgplayer file").path, "/tcgplayer-upload");
  assert.equal(routeIntent("post this on tcgplayer"), null, "posting to the marketplace still goes through the guard");
});

test("buildImportMessages leads with differences and counts the clean rows", () => {
  const exportRow = (qty, price = "0.25") => readTcgExport(
    `TCGplayer ID,Product Name,Number,Total Quantity,TCG Marketplace Price\n1,Pikachu,58/165,${qty},${price}\n`,
  ).rows[0];
  const stock = [{ sku: "IH-1", title: "Pikachu 58/165", quantity: 1, condition: "Near Mint", price: 0.25 }];

  const clean = buildImportMessages(compareStock([exportRow(1)], stock), null);
  assert.equal(clean.differences, 0);
  assert.ok(clean.messages[0].includes("No differences"));
  assert.ok(clean.messages[0].includes("1 card"));

  const off = buildImportMessages(compareStock([exportRow(4)], stock), null);
  assert.equal(off.differences, 1);
  assert.ok(off.messages[0].includes("TCGplayer shows 4, BossListers stock shows 1"));
  assert.ok(off.messages.some((m) => m.includes("match your BossListers stock exactly")) === false);

  const unavailable = buildImportMessages(null, "Your stock list could not be loaded right now.");
  assert.ok(unavailable.messages[0].includes("recorded"));

  const many = compareStock(
    Array.from({ length: 6 }, (_, i) => readTcgExport(
      `TCGplayer ID,Product Name,Number,Total Quantity\n${i + 1},Card ${i},${i + 1}/100,9\n`,
    ).rows[0]),
    [],
  );
  const capped = buildImportMessages(many, null, 3);
  assert.equal(capped.messages.length, 4, "3 differences plus the \"and more\" line");
  assert.ok(capped.messages[3].includes("more differences"));
});

test("the JSON store round-trips under DATA_DIR", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const previous = process.env.DATA_DIR;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tcg-store-"));
  process.env.DATA_DIR = tmp;
  try {
    const { readJson, writeJson, updateJson } = require("../lib/tcgplayer/store");
    await writeJson("x.json", { a: 1 });
    assert.deepEqual(await readJson("x.json", {}), { a: 1 });
    await updateJson("x.json", {}, (value) => { value.a += 1; return value; });
    assert.equal((await readJson("x.json", {})).a, 2);
    assert.deepEqual(await readJson("missing.json", { fallback: true }), { fallback: true });
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stock titles only yield fields that are literally in the title", () => {
  const groups = [{ id: 2873, name: "SV03: Obsidian Flames" }, { id: 2404, name: "SV01: Scarlet & Violet" }];
  const derived = deriveFieldsFromTitle("Charizard ex 125/197 Obsidian Flames Near Mint", groups);
  assert.equal(derived.cardNumber, "125/197");
  assert.equal(derived.set, "SV03: Obsidian Flames");
  assert.equal(derived.name, "Charizard ex");

  const noNumber = deriveFieldsFromTitle("Cool holo from the old days", groups);
  assert.equal(noNumber.cardNumber, null);

  const noSet = deriveFieldsFromTitle("Pikachu 58/165", groups);
  assert.equal(noSet.set, null);
  assert.equal(noSet.name, "Pikachu");
});
