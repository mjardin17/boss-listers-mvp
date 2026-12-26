// POST /api/omni-lister/analyze
// Universal product analyzer: image scan OR product name/ASIN
// Provider order: local Ollama (free) -> OpenRouter -> Anthropic
// The analyzer itself lives in lib/omniAnalyze.js so the Buddy tool omni_analyze
// runs the exact same code. Returns structured product data.

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "20mb",
    },
  },
};

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { omniAnalyze } = require("../../../lib/omniAnalyze");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "ai-analyze", { max: 20 })) return;

  try {
    const { type, query, imageBase64, imageMediaType } = req.body || {};
    const out = await omniAnalyze({ type, query, imageBase64, imageMediaType });
    return res.status(200).json(out);
  } catch (err) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    const message = status < 500 ? err.message : "Product analysis failed. Please try again.";
    if (status >= 500) console.error("[omni-lister] analyze error:", err.message);
    return res.status(status).json({ ok: false, error: message });
  }
}
