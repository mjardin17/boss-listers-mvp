// GET /api/stock-commercials — the stock background catalogue + render status
// for the Make-video picker, plus the saved buy banner. Rendering happens via
// scripts/generate-stock-backgrounds.mjs, never from a web request.
// PUT /api/stock-commercials { banner } — save the buy banner settings.

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { CATEGORIES, CATEGORY_IDS, normalizeBannerSettings } = require("../../../lib/stockCommercials");
const { probeBackgrounds } = require("../../../lib/stockCommercialRegistry");
const { readBannerSettings, saveBannerSettings } = require("../../../lib/stockBannerSettings");

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "PUT") {
    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "stock-commercials", { max: 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method === "PUT") {
    let banner;
    try {
      banner = normalizeBannerSettings(req.body?.banner);
    } catch (error) {
      return res.status(400).json({ ok: false, error: error.message });
    }
    try {
      return res.status(200).json({ ok: true, banner: saveBannerSettings(session.tenantId, banner) });
    } catch (error) {
      console.error("[stock-commercials] banner save failed:", error.code || error.name);
      return res.status(500).json({ ok: false, error: "Could not save the banner settings." });
    }
  }
  try {
    const backgrounds = probeBackgrounds();
    const byCategory = {};
    for (const category of CATEGORY_IDS) {
      byCategory[category] = {
        category,
        label: CATEGORIES[category].label,
        introText: CATEGORIES[category].introText,
        outroText: CATEGORIES[category].outroText,
        backgrounds: backgrounds.filter((b) => b.category === category),
      };
    }
    return res.status(200).json({
      ok: true,
      categories: CATEGORY_IDS,
      backgrounds,
      byCategory,
      banner: readBannerSettings(session.tenantId),
      renderedCount: backgrounds.filter((b) => b.rendered).length,
      totalCount: backgrounds.length,
    });
  } catch (error) {
    console.error("[stock-commercials]", error.message);
    return res.status(500).json({ ok: false, error: "Could not load stock commercial backgrounds." });
  }
}
