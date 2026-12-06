// Renders a separate local commercial for each site (or one site). Never posts anything.
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const v7 = require("../../../lib/commercialV7");
const { renderSiteWithScript } = require("../../../scripts/commercial");

export const config = { api: { responseLimit: false } };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "commercial-sites", { max: 5 })) return;

  const { name = "", title = "", price = "", image_url = "", description = "", site = "all", style = "" } = req.body || {};
  const image = String(image_url || "");
  if (!image.startsWith("/uploads/") && !/^https?:\/\//i.test(image)) {
    return res.status(400).json({ ok: false, error: "A product photo is needed to render a commercial." });
  }
  if (site !== "all" && !v7.PRESETS.includes(site)) {
    return res.status(400).json({ ok: false, error: "Unknown site." });
  }
  if (style && !v7.STYLES.includes(style)) {
    return res.status(400).json({ ok: false, error: "Unknown style." });
  }
  const product = { title: String(title || name).slice(0, 120), price: price === "" || price == null ? "" : String(price), image_url: image, description: String(description).slice(0, 2000) };
  const script = v7.judgeScript(v7.fallbackScript(product, "talking-head")).script;
  const sites = site === "all" ? v7.PRESETS : [site];
  const outDir = "public/commercials/sites";
  const videos = [];
  for (const s of sites) {
    try {
      const r = await renderSiteWithScript(product, s, outDir, { style: style || undefined });
      const file = String(r.video).replace(/\\/g, "/").split("/").pop();
      videos.push({ ...r, video: `/commercials/sites/${file}`, captionPack: v7.captionPack(product, script, s), ok: true });
    } catch (err) {
      console.error("commercial-sites render failed", s, err.message);
      videos.push({ site: s, ok: false, error: "Render failed for this site." });
    }
  }
  return res.status(200).json({ ok: videos.some((v) => v.ok), videos, posted: false });
}
