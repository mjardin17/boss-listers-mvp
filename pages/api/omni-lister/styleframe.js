const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const {
  VALID_PRESETS,
  VALID_ACTIONS,
  listPresets,
  renderStyleframe,
} = require("../../../lib/styleframeRender");

export default async function handler(req, res) {
  const session = await requireSession(req, res);
  if (!session) return;

  if (req.method === "GET") {
    return res.status(200).json({ ok: true, presets: listPresets() });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const {
    cutout_url = "/cutouts/wc-shorts-cutout.png",
    preset = "amazon_white",
    action = "render_keyframes",
    sku = "default",
  } = req.body || {};

  if (typeof preset !== "string" || !VALID_PRESETS.includes(preset)) {
    return res.status(400).json({ ok: false, error: "Unknown preset" });
  }
  if (typeof action !== "string" || !VALID_ACTIONS.includes(action)) {
    return res.status(400).json({ ok: false, error: "Unknown action" });
  }
  if (!enforceTenantRateLimit(session, res, "styleframe", { max: 20 })) return;

  try {
    const out = await renderStyleframe({ cutoutUrl: cutout_url, preset, renderAction: action, sku });
    return res.status(200).json({
      ok: true,
      preset: out.preset,
      keyframes: out.keyframes,
      gif_url: out.gif_url,
      output_dir: out.output_dir,
    });
  } catch (err) {
    const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
    const message = status === 500 ? "Failed to render styleframes" : err.message;
    if (status === 500) console.error("API /api/omni-lister/styleframe error:", err);
    return res.status(status).json({ ok: false, error: message });
  }
}
