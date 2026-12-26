// lib/cardReel.js
// Shared core for POST/GET /api/card-vault/:id/reel and the Buddy actions
// propose_card_reel (confirm card) and card_reel_url (read-only). Renders the
// 12-second vertical Card Showcase reel via Remotion into the customer's
// private vault folder. Callers keep the session/rate-limit checks.

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const CARD_ID_RE = /^card-[a-zA-Z0-9-]{8,80}$/;

function parseCardId(value) {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === "string" && CARD_ID_RE.test(v) ? v : null;
}

let remotionBundlePromise = null;

async function getRemotionBundle() {
  if (!remotionBundlePromise) {
    remotionBundlePromise = (async () => {
      const { bundle } = await import("@remotion/bundler");
      return bundle({
        entryPoint: path.join(process.cwd(), "video", "index.ts"),
        webpackOverride: (config) => config,
      });
    })();
  }
  try {
    return await remotionBundlePromise;
  } catch (error) {
    remotionBundlePromise = null;
    throw error;
  }
}

async function renderCardShowcase(props, outputFile) {
  const { getCompositions, renderMedia } = await import("@remotion/renderer");
  const { CARD_SHOWCASE_FORMAT } = require("./video-studio/cardShowcase");
  const serveUrl = await getRemotionBundle();
  const inputProps = { card: props };
  const compositions = await getCompositions(serveUrl, { inputProps });
  const composition = compositions.find((item) => item.id === "CardShowcase");
  if (!composition) throw new Error("The CardShowcase composition is missing from the Remotion bundle");
  const actual = {
    width: composition.width,
    height: composition.height,
    fps: composition.fps,
    durationInFrames: composition.durationInFrames,
  };
  if (Object.keys(CARD_SHOWCASE_FORMAT).some((key) => actual[key] !== CARD_SHOWCASE_FORMAT[key])) {
    throw new Error("The CardShowcase composition format does not match the 12-second vertical contract");
  }
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    outputLocation: outputFile,
    inputProps,
    timeoutInMilliseconds: 5 * 60 * 1000,
    jpegQuality: 82,
  });
  return { composition };
}

function vaultFor(session) {
  const { createVault } = require("./cardVault");
  return createVault({ userId: session.userId, accessToken: session.accessToken });
}

/**
 * POST path. Returns { status, json }. Keeps no files behind — temp dir removed.
 * The caller owns the customer rate limit (needs res for the 429).
 */
async function renderCardReel({ session, cardId }) {
  const { getCard, createVaultSignedReadUrl } = require("./cardVault");
  const { createCardShowcaseReel } = require("./cardShowcaseReel");

  let vault;
  try {
    vault = vaultFor(session);
  } catch {
    return { status: 503, json: { ok: false, error: "Customer Card Vault is not configured on this server." } };
  }

  let tempDir = null;
  try {
    // Keep the previous reel reference so the reply can say what was replaced.
    let previousReelPath = null;
    try {
      const before = await getCard(vault, cardId);
      previousReelPath = before?.showcaseReelPath || null;
    } catch {
      previousReelPath = null;
    }
    const result = await createCardShowcaseReel({
      vault,
      session,
      cardId,
      renderCardShowcase: async ({ props }) => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bosslisters-card-showcase-"));
        const outputFile = path.join(tempDir, "card-showcase.mp4");
        const rendered = await renderCardShowcase(props, outputFile);
        const videoBuffer = await fs.readFile(outputFile);
        return { ...rendered, videoBuffer };
      },
    });
    return {
      status: 201,
      json: {
        ok: true,
        ...result,
        previousReelPath,
        message: previousReelPath
          ? `Rendered a new Card Showcase reel for ${cardId}. The previous reel stays in your vault at ${previousReelPath} until you delete it there.`
          : `Rendered a new Card Showcase reel for ${cardId}.`,
      },
    };
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    console.error("[cardReel] render failed", status);
    return {
      status: status === 503 ? 503 : status >= 500 ? 502 : status,
      json: {
        ok: false,
        error: status === 503
          ? "Background removal or customer rate limiting is not configured on this server."
          : status < 500
            ? error.message
            : "Could not render the Card Showcase reel. Check the server's render and provider configuration.",
      },
    };
  } finally {
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * GET path. Signed read URL for the card's current reel. Returns { status, json }.
 */
async function cardReelDownloadUrl({ session, cardId }) {
  const { getCard, createVaultSignedReadUrl } = require("./cardVault");
  let vault;
  try {
    vault = vaultFor(session);
  } catch {
    return { status: 503, json: { ok: false, error: "Customer Card Vault is not configured on this server." } };
  }
  try {
    const card = await getCard(vault, cardId);
    if (!card?.showcaseReelPath) return { status: 404, json: { ok: false, error: "No reel has been made for this card yet." } };
    const downloadUrl = await createVaultSignedReadUrl(vault, card.showcaseReelPath, 3600, `${card.id}-showcase.mp4`);
    return { status: 200, json: { ok: true, reelPath: card.showcaseReelPath, downloadUrl } };
  } catch {
    return { status: 404, json: { ok: false, error: "Reel not found." } };
  }
}

module.exports = { renderCardReel, cardReelDownloadUrl, parseCardId };
