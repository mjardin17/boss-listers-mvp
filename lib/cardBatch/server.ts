// Wires the batch scan to the signed-in owner's vault, the free photo readers and the free catalogs.
import sharp from "sharp";
import { generateText } from "../assistant/providerRouter";

const vaultLib = require("../cardVault");
const { createCatalog } = require("./catalog");
const { detectCards, comparePictures, closestPictures } = require("./python");
const { numberStrip } = require("./strip");
const { readCards, readNumbers, countCards } = require("./reader");
const { suggestionFor } = require("./service");

interface Session { userId: string; accessToken: string }

const catalog = createCatalog();

export function batchDeps(session: Session) {
  const vault = vaultLib.createVault({ userId: session.userId, accessToken: session.accessToken });
  return {
    vault,
    catalog,
    detectCards,
    comparePictures, closestPictures,
    readCards: (crops: Buffer[]) => readCards({ crops, generateText }),
    numberStrip,
    readNumbers: (strips: Buffer[]) => readNumbers({ strips, generateText }),
    countCards: (input: { photo: Buffer; mediaType: string }) => countCards({ ...input, generateText }),
    turnOver: (bytes: Buffer) => sharp(bytes).rotate(180).jpeg({ quality: 92 }).toBuffer(),
    upload: (path: string, bytes: Buffer, type: string) => vaultLib.uploadVaultObject(vault, path, bytes, type),
    download: (path: string) => vaultLib.downloadVaultObject(vault, path),
    addCard: (card: object) => vaultLib.addCard(vault, card),
    getCard: (id: string) => vaultLib.getCard(vault, id),
    updateCard: (id: string, patch: object) => vaultLib.updateCard(vault, id, patch),
  };
}

/** What the page shows for one card: private pictures as short-lived links, plus the suggestion. */
export async function forPage(vault: object, card: any) {
  const link = (path?: string | null) => (path ? vaultLib.createVaultSignedReadUrl(vault, path, 3600).catch(() => null) : null);
  const [frontImageUrl, overlayUrl] = await Promise.all([link(card.frontImage), link(card.fields?.scan?.overlay)]);
  return { ...card, frontImageUrl, overlayUrl, suggestion: suggestionFor(card) };
}

/** Owner-facing message for a failure; details stay in the server log. */
export function failure(error: unknown, fallback: string) {
  const status = Number((error as { status?: number })?.status);
  const known = Number.isInteger(status) && status >= 400 && status < 500 && status !== 401 && status !== 403;
  return { status: known ? status : 500, message: known ? (error as Error).message : fallback };
}
