// Proof run for the batch card scan: one photo through the real cropper, the real free photo reader
// and the real free catalogs. Saves to a folder, never to the vault, and never lists anything.
//   node --env-file=.env.local scripts/prove-card-batch.mjs <photo> <out folder> [--single]
//   Add --again to read only the cards that are still blank from the last run (the reader was busy).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import sharp from "sharp";

const require = createRequire(import.meta.url);
const { loadTsModule } = require("./helpers/load-ts");
const { generateText } = loadTsModule("lib/assistant/providerRouter.ts");
const vaultLib = require("../lib/cardVault.js");
const { createCatalog } = require("../lib/cardBatch/catalog.js");
const { detectCards, comparePictures, closestPictures } = require("../lib/cardBatch/python.js");
const { numberStrip } = require("../lib/cardBatch/strip.js");
const { readCards, readNumbers, countCards } = require("../lib/cardBatch/reader.js");
const { scanPhoto, identifyCards, suggestionFor } = require("../lib/cardBatch/service.js");

const [photoPath, outDir, mode] = process.argv.slice(2);
if (!photoPath || !outDir) { console.error("Give a photo and an output folder."); process.exit(1); }
if (mode !== "--again") fs.rmSync(path.join(outDir, "vault.json"), { force: true });
fs.mkdirSync(outDir, { recursive: true });
const vault = vaultLib.createVault(path.join(outDir, "vault.json"));
const fileFor = (p) => path.join(outDir, p.replace(/[\\/]/g, "_"));
const deps = {
  catalog: createCatalog(), detectCards, comparePictures, closestPictures,
  readCards: (crops) => readCards({ crops, generateText }),
  numberStrip, readNumbers: (strips) => readNumbers({ strips, generateText }),
  countCards: (input) => countCards({ ...input, generateText }),
  turnOver: (bytes) => sharp(bytes).rotate(180).jpeg({ quality: 92 }).toBuffer(),
  upload: async (p, bytes) => { fs.writeFileSync(fileFor(p), bytes); return p; },
  download: async (p) => fs.readFileSync(fileFor(p)),
  addCard: async (card) => vaultLib.addCard(vault, card),
  getCard: async (id) => vaultLib.getCard(vault, id),
  updateCard: async (id, patch) => vaultLib.updateCard(vault, id, patch),
};
async function scanNew() {
  const photo = fs.readFileSync(photoPath);
  const { format } = await sharp(photo).metadata();
  const scan = await scanPhoto({ userId: "proof", photo, mediaType: `image/${format}`, extension: format === "jpeg" ? "jpg" : format, single: mode === "--single", deps });
  console.log(`found ${scan.found}, reader counted ${scan.counted}, missed ${scan.missed}`, scan.countError || "");
  return scan.cards;
}
const unread = () => vaultLib.listCards(vault).filter((card) => card.fields.scan.flags.some((f) => f.code === "reader_failed"));
const cards = mode === "--again" ? unread() : await scanNew();
for (let i = 0; i < cards.length; i += 6) await identifyCards({ cardIds: cards.slice(i, i + 6).map((c) => c.id), deps });
const report = vaultLib.listCards(vault).map((card) => ({
  card: card.fields.scan.position, confidence: card.fields.scan.confidence, name: card.fields.player, set: card.fields.set, number: card.fields.cardNumber,
  rarity: card.fields.rarity, version: card.fields.variant, price: card.price ?? null, suggestion: suggestionFor(card),
  flags: card.fields.scan.flags.map((f) => f.code), choices: card.fields.scan.choices.map((c) => `${c.set} ${c.number}`),
  read: card.fields.scan.evidence?.seen, secondNumber: card.fields.scan.evidence?.secondNumber, readError: card.fields.scan.evidence?.readError, pictures: card.fields.scan.evidence?.pictureMatches, reader: card.fields.scan.evidence?.reader, crop: card.frontImage, cropMethod: card.fields.scan.crop.how,
}));
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
for (const r of report) console.log(JSON.stringify(r));
