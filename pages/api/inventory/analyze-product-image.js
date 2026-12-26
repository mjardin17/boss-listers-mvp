// POST /api/inventory/analyze-product-image
// Upload a product image (label, packaging, etc.)
// Claude vision AI extracts all product information
// Returns: SKU, title, price, sizes, materials, care instructions, UPC, etc.
// The extraction flow lives in lib/productImageAnalysis.js so the Buddy tool
// analyze_product_photo runs the exact same code.

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { analyzeProductImage } = require("../../../lib/productImageAnalysis");

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "20mb",
    },
  },
};

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  // Auth required: every call spends paid Anthropic credits.
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "ai-analyze", { max: 20 })) return;

  try {
    const { imageBase64, imageMediaType } = req.body || {};
    const out = await analyzeProductImage({ imageBase64, imageMediaType });
    return res.status(200).json(out);
  } catch (err) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    const message = status < 500 ? err.message : "Image analysis failed. Please try again.";
    if (status >= 500) console.error("[analyze-product-image]", err.message);
    return res.status(status).json({ ok: false, error: message });
  }
}
