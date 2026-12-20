"use strict";

const crypto = require("node:crypto");
const {
  getCard,
  downloadVaultObject,
  uploadVaultObject,
  deleteVaultObject,
  createVaultSignedReadUrl,
  updateCard,
} = require("./cardVault");
const { removeBackground, normalizeCutout } = require("./backgroundRemoval");
const {
  CARD_SHOWCASE_FORMAT,
  buildCardShowcaseProps,
  getMissingCardShowcaseFacts,
} = require("./video-studio/cardShowcase");

const MAX_REEL_BYTES = 50 * 1024 * 1024;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function assertCompositionFormat(composition) {
  if (!composition || Object.keys(CARD_SHOWCASE_FORMAT).some((key) => composition[key] !== CARD_SHOWCASE_FORMAT[key])) {
    throw new Error("The CardShowcase composition format does not match the 12-second vertical contract");
  }
  return {
    width: composition.width,
    height: composition.height,
    fps: composition.fps,
    durationInFrames: composition.durationInFrames,
  };
}

/**
 * Validate a customer-owned card, process its private photo, render the exact
 * Showcase format, upload it to that customer's private folder, then persist
 * only the reel path. Dependencies can be replaced in tests without touching
 * the database, providers, or Remotion.
 */
async function createCardShowcaseReel({
  vault,
  session,
  cardId,
  renderCardShowcase,
  adapters = {},
}) {
  if (typeof renderCardShowcase !== "function") throw new TypeError("A reel renderer is required");
  const storage = {
    getCard: adapters.getCard || getCard,
    downloadVaultObject: adapters.downloadVaultObject || downloadVaultObject,
    uploadVaultObject: adapters.uploadVaultObject || uploadVaultObject,
    deleteVaultObject: adapters.deleteVaultObject || deleteVaultObject,
    createVaultSignedReadUrl: adapters.createVaultSignedReadUrl || createVaultSignedReadUrl,
    updateCard: adapters.updateCard || updateCard,
    removeBackground: adapters.removeBackground || removeBackground,
    normalizeCutout: adapters.normalizeCutout || normalizeCutout,
  };

  if (!session?.userId || /[\\/]/.test(String(session.userId))) {
    throw httpError(401, "An authenticated customer is required.");
  }

  const card = await storage.getCard(vault, cardId);
  if (!card) throw httpError(404, "Card not found in your vault.");
  if (card.needsReview) throw httpError(400, "Confirm the card facts before making a reel.");
  if (!card.frontImage) throw httpError(400, "A front photo is required to make a reel.");

  const facts = buildCardShowcaseProps(card);
  const missing = getMissingCardShowcaseFacts(facts);
  if (missing.length) {
    throw httpError(400, `Missing confirmed card facts: ${missing.join(", ")}.`);
  }

  const sourcePath = card.frontCutout || card.frontImage;
  const source = await storage.downloadVaultObject(vault, sourcePath);
  const processed = card.frontCutout
    ? await storage.normalizeCutout(source)
    : await storage.removeBackground(source);
  if (!processed || !Buffer.isBuffer(processed.transparent) || !processed.transparent.length) {
    throw new Error("Image processing returned no transparent cutout");
  }

  const photoDataUrl = `data:image/png;base64,${processed.transparent.toString("base64")}`;
  const props = buildCardShowcaseProps(card, photoDataUrl);
  const rendered = await renderCardShowcase({ card, props, photoDataUrl });
  if (!rendered || !Buffer.isBuffer(rendered.videoBuffer) || !rendered.videoBuffer.length || rendered.videoBuffer.length > MAX_REEL_BYTES) {
    throw new Error("The rendered reel file was empty or too large");
  }
  const format = assertCompositionFormat(rendered.composition);

  const reelPath = `${session.userId}/cards/${card.id}/reels/${Date.now()}-${crypto.randomBytes(6).toString("hex")}.mp4`;
  let uploadedPath = reelPath;
  try {
    await storage.uploadVaultObject(vault, reelPath, rendered.videoBuffer, "video/mp4");
    const downloadUrl = await storage.createVaultSignedReadUrl(
      vault,
      reelPath,
      3600,
      `${card.id}-showcase.mp4`,
    );
    const savedCard = await storage.updateCard(vault, card.id, { showcaseReelPath: reelPath });
    if (!savedCard) throw httpError(404, "Card not found in your vault.");
    uploadedPath = null; // The authenticated card row now owns this object.

    return {
      cardId: card.id,
      reelPath,
      downloadUrl,
      format,
      priceShown: props.customerPrice !== null,
      message: "Reel saved privately. It was not posted or listed.",
    };
  } catch (error) {
    if (uploadedPath) await storage.deleteVaultObject(vault, uploadedPath).catch(() => {});
    throw error;
  }
}

module.exports = {
  MAX_REEL_BYTES,
  assertCompositionFormat,
  createCardShowcaseReel,
};
