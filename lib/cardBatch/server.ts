// Wires the batch scan to the signed-in owner's vault, the free photo readers and the free catalogs.
import sharp from "sharp";
import { generateText } from "../assistant/providerRouter";

const vaultLib = require("../cardVault");
const { createCatalog } = require("./catalog");
const { detectCards, comparePictures, closestPictures } = require("./python");
const { numberStrip } = require("./strip");
const { readCards, readNumbers, countCards } = require("./reader");
const { suggestionFor } = require("./service");
const { createBrainStore } = require("../cardBrain/store");
const { searchPictureMemory, embedCardPhoto } = require("../cardBrain/pictureMemory");
const {
  recordOwnerConfirmation,
  findCorrectionHint,
  snapshotsFromBatchCard,
  classifySetAge,
  classifyFinish,
  classifyPhotoQuality,
} = require("../cardBrain/corrections");
const {
  computeConfidenceCalibration,
  evaluateConfidencePolicy,
  policyForCard,
} = require("../cardBrain/confidence");

interface Session { userId: string; accessToken: string }

const catalog = createCatalog();

export function batchDeps(session: Session) {
  const vault = vaultLib.createVault({ userId: session.userId, accessToken: session.accessToken });
  const brainStore = createBrainStore({ userId: session.userId, accessToken: session.accessToken });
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
    pictureMemory: {
      search: (bytes: Buffer, opts?: object) => searchPictureMemory(bytes, opts),
    },
    correctionMemory: {
      findHint: async (query: object) => {
        const { corrections } = await brainStore.listCorrections();
        return findCorrectionHint({ corrections, ...query });
      },
    },
    confidencePolicyFor: async ({ read, looked, crop }: any) => {
      const { policy } = await brainStore.getConfidencePolicy();
      if (!policy) return null;
      const topMatch = looked?.found?.matches?.[0] || null;
      return policyForCard(policy, {
        reader: read?.reader || null,
        setAge: classifySetAge(topMatch?.setId || topMatch?.set),
        finish: classifyFinish(topMatch?.finishes?.[0]?.label),
        photoQuality: classifyPhotoQuality(crop),
      });
    },
    onCardConfirmed: async ({ beforeCard, confirmedCard }: any) => {
      const snap = snapshotsFromBatchCard(beforeCard, confirmedCard);
      let fingerprint = null;
      let sha256 = null;
      try {
        if (confirmedCard?.frontImage) {
          const bytes = await vaultLib.downloadVaultObject(vault, confirmedCard.frontImage);
          const embedded = await embedCardPhoto(bytes);
          if (embedded?.ok) {
            fingerprint = embedded.fingerprint;
            sha256 = embedded.sha256;
          }
        }
      } catch { /* picture memory not set up yet — still save correction without vector */ }
      await recordOwnerConfirmation({
        store: brainStore,
        confirmedByOwner: true,
        source: "owner_confirmed",
        cardId: confirmedCard.id,
        catalogId: confirmedCard.fields?.scan?.pickedId || null,
        ...snap,
        photoFingerprint: fingerprint,
        photoSha256: sha256,
      });
      const [{ corrections }, { policy: currentPolicy }] = await Promise.all([
        brainStore.listCorrections(),
        brainStore.getConfidencePolicy(),
      ]);
      const cal = computeConfidenceCalibration(corrections);
      const next = evaluateConfidencePolicy({ currentPolicy, calibration: cal, ownerApprovedLoosen: false });
      if (next.tightened || next.loosenBlocked) {
        await brainStore.saveConfidencePolicy({ policy: next.policy, pendingLoosen: next.pendingLoosen });
      }
    },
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
