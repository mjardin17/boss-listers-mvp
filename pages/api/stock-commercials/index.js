// GET /api/stock-commercials — the stock background catalogue + render status
// for the Make-video picker, plus the saved buy banner and my styles. Rendering
// happens via scripts/generate-stock-backgrounds.mjs, never from a web request.
// PUT /api/stock-commercials { banner?, style? } — save the banner settings
// and/or one named style.
// DELETE /api/stock-commercials?style=<id> — delete one saved style.
// Styles only fill in the Make video screen: nothing here posts or schedules.

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { CATEGORIES, CATEGORY_IDS, normalizeBannerSettings, normalizeStyle } = require("../../../lib/stockCommercials");
const { probeBackgrounds } = require("../../../lib/stockCommercialRegistry");
const { readBannerSettings, saveBannerSettings } = require("../../../lib/stockBannerSettings");
const { listStyles, saveStyle, deleteStyle } = require("../../../lib/stockStyleSettings");

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (!["GET", "PUT", "DELETE"].includes(req.method)) {
    res.setHeader("Allow", "GET, PUT, DELETE");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "stock-commercials", { max: 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  if (req.method === "PUT") {
    const { banner, style } = req.body || {};
    if (!banner && !style) return res.status(400).json({ ok: false, error: "Nothing to save." });
    // Check both before writing either, so one Save is all or nothing.
    try {
      if (banner) normalizeBannerSettings(banner);
      if (style) normalizeStyle(style);
    } catch (error) {
      return res.status(400).json({ ok: false, error: error.message });
    }
    try {
      const saved = { ok: true };
      if (style) {
        saved.style = saveStyle(session.tenantId, style);
        saved.styles = listStyles(session.tenantId);
      }
      if (banner) saved.banner = saveBannerSettings(session.tenantId, banner);
      return res.status(200).json(saved);
    } catch (error) {
      if (error.statusCode === 400) return res.status(400).json({ ok: false, error: error.message });
      console.error("[stock-commercials] save failed:", error.code || error.name);
      return res.status(500).json({ ok: false, error: `Could not save the ${style ? "style" : "banner settings"}.` });
    }
  }
  if (req.method === "DELETE") {
    try {
      deleteStyle(session.tenantId, String(req.query.style || ""));
      return res.status(200).json({ ok: true, styles: listStyles(session.tenantId) });
    } catch (error) {
      console.error("[stock-commercials] style delete failed:", error.code || error.name);
      return res.status(500).json({ ok: false, error: "Could not delete the style." });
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
      styles: listStyles(session.tenantId),
      renderedCount: backgrounds.filter((b) => b.rendered).length,
      totalCount: backgrounds.length,
    });
  } catch (error) {
    console.error("[stock-commercials]", error.message);
    return res.status(500).json({ ok: false, error: "Could not load stock commercial backgrounds." });
  }
}
