// POST /api/card-vault/:id/reel
// Authenticated, customer-scoped Remotion render. The MP4 is saved in that
// customer's private Supabase Storage folder and can only be signed by them.

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { requireSession } = require("../../../../lib/requireSession");
const { enforceCustomerRateLimit } = require("../../../../lib/customerRateLimit");
const { createVault, getCard, createVaultSignedReadUrl } = require("../../../../lib/cardVault");
const { CARD_SHOWCASE_FORMAT } = require("../../../../lib/video-studio/cardShowcase");
const { createCardShowcaseReel } = require("../../../../lib/cardShowcaseReel");

export const config = {
  api: { bodyParser: { sizeLimit: "1mb" } },
  maxDuration: 300,
};

let remotionBundlePromise = null;

function getCardId(req) {
  const value = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
  if (typeof value !== "string" || !/^card-[a-zA-Z0-9-]{8,80}$/.test(value)) return null;
  return value;
}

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

export default async function handler(req, res) {
  if (req.method !== "POST" && req.method !== "GET") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;
  const cardId = getCardId(req);
  if (!cardId) return res.status(400).json({ ok: false, error: "Invalid card id." });

  let vault;
  try {
    vault = createVault({ userId: session.userId, accessToken: session.accessToken });
  } catch {
    return res.status(503).json({ ok: false, error: "Customer Card Vault is not configured on this server." });
  }

  if (req.method === "GET") {
    try {
      const card = await getCard(vault, cardId);
      if (!card?.showcaseReelPath) return res.status(404).json({ ok: false, error: "No reel has been made for this card yet." });
      const downloadUrl = await createVaultSignedReadUrl(vault, card.showcaseReelPath, 3600, `${card.id}-showcase.mp4`);
      return res.status(200).json({ ok: true, reelPath: card.showcaseReelPath, downloadUrl });
    } catch {
      return res.status(404).json({ ok: false, error: "Reel not found." });
    }
  }

  if (!await enforceCustomerRateLimit(session, res, "card-showcase-reel", { max: 3, windowSeconds: 3600 })) return;

  let tempDir = null;
  try {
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
    return res.status(201).json({ ok: true, ...result });
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    console.error("[card-vault/reel] render failed", status);
    return res.status(status === 503 ? 503 : status >= 500 ? 502 : status).json({
      ok: false,
      error: status === 503
        ? "Background removal or customer rate limiting is not configured on this server."
        : status < 500
          ? error.message
          : "Could not render the Card Showcase reel. Check the server's render and provider configuration.",
    });
  } finally {
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
