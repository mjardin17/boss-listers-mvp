// POST /api/omni-lister/analyze
// Universal product analyzer: image scan OR product name/ASIN
// Provider order: local Ollama (free) -> OpenRouter -> Anthropic
// Returns: structured product data (title, price, materials, sizes, etc.)

export const config = {
  api: {
    bodyParser: {
      sizeLimit: "20mb",
    },
  },
};

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const {
  probeOllama,
  pickOllamaModel,
  chatOllama,
  extractJsonObject,
} = require("../../../lib/localAi");

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const ANALYZE_PROMPT = `Analyze this product and extract ALL structured information.

Return ONLY a JSON object with these fields (use null for missing):
{
  "title": "Product name",
  "brand": "Brand name",
  "sku": "SKU or product code",
  "upc": "UPC/Barcode",
  "asin": "Amazon ASIN if applicable",
  "price": "Price as number",
  "currency": "USD, GBP, etc.",
  "description": "Product description",
  "materials": "Material composition",
  "care_instructions": "Care/laundry instructions",
  "sizes": {"XS": "24-25", "S": "26-27"},
  "colors": ["color1", "color2"],
  "condition": "new, like-new, used",
  "origin": "Made in...",
  "features": ["feature1", "feature2"],
  "weight": "weight with unit",
  "dimensions": {"length": "10cm", "width": "5cm"},
  "category": "clothing, electronics, etc.",
  "quantity_available": "number or null"
}

Rules:
- Only write what you can actually read or see in the photo. Never guess numbers (race numbers, model numbers, years); if a number is unclear, leave it out.
- If a barcode is visible, copy the digits printed under it into "upc" exactly; otherwise use null.
IMPORTANT: Return ONLY valid JSON, no other text.`;

function buildMessageContent(type, query, imageBase64, imageMediaType) {
  if (type === "image") {
    return [
      {
        type: "image",
        source: {
          type: "base64",
          media_type: imageMediaType || "image/jpeg",
          data: imageBase64,
        },
      },
      {
        type: "text",
        text: ANALYZE_PROMPT,
      },
    ];
  }
  return [
    {
      type: "text",
      text: `${ANALYZE_PROMPT}\n\nProduct query: "${query}"\n\nIf this is an ASIN, look up common data for that product.`,
    },
  ];
}

function userPrompt(type, query) {
  if (type === "image") return ANALYZE_PROMPT;
  return `${ANALYZE_PROMPT}\n\nProduct query: "${query}"\n\nIf this is an ASIN, look up common data for that product.`;
}

async function analyzeWithOllama(type, query, imageBase64) {
  const ollama = await probeOllama();
  if (!ollama.reachable) return null;
  const model = pickOllamaModel(ollama.models, { vision: type === "image" });
  if (!model) return null;
  const text = await chatOllama({
    model,
    prompt: userPrompt(type, query),
    imageBase64: type === "image" ? imageBase64 : null,
  });
  return { text, model, provider: "ollama" };
}

async function analyzeWithOpenRouter(messageContent) {
  const key = OPENROUTER_API_KEY && OPENROUTER_API_KEY.trim();
  if (!key) return null;
  const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
      "HTTP-Referer": "https://bosslisters.local",
      "X-Title": "BossListers Omni-Lister",
    },
    body: JSON.stringify({
      model: "meta-llama/llama-3.2-11b-vision-instruct:free",
      messages: [{ role: "user", content: messageContent }],
      temperature: 0.2,
      max_tokens: 1024,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const errorData = await response.text();
    throw new Error(`OpenRouter HTTP ${response.status}: ${errorData.slice(0, 300)}`);
  }
  const data = await response.json();
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error("OpenRouter returned an empty response");
  return { text, model: "llama-3.2-11b-vision", provider: "openrouter" };
}

async function analyzeWithAnthropic(messageContent) {
  const key = process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim();
  if (!key) return null;
  const modelName = process.env.ANTHROPIC_VISION_MODEL || "claude-sonnet-5-5";
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: modelName,
      max_tokens: 1536,
      messages: [{ role: "user", content: messageContent }],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const errorData = await response.text();
    throw new Error(`Anthropic HTTP ${response.status}: ${errorData.slice(0, 300)}`);
  }
  const data = await response.json();
  const text = (data.content || []).map((block) => block.text || "").join("\n");
  if (!text) throw new Error("Anthropic returned an empty response");
  return { text, model: modelName, provider: "anthropic" };
}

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

    if (
      (imageBase64 !== undefined && typeof imageBase64 !== "string") ||
      (query !== undefined && (typeof query !== "string" || query.length > 500))
    ) {
      return res.status(400).json({ ok: false, error: "Invalid payload." });
    }

    if (!type || (type === "image" && !imageBase64) || (type === "text" && !query)) {
      return res.status(400).json({
        ok: false,
        error: "Invalid payload. Provide type + (imageBase64 OR query)",
      });
    }

    const hasOpenRouter = Boolean(OPENROUTER_API_KEY && OPENROUTER_API_KEY.trim().length > 0);
    const hasClaude = Boolean(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim().length > 0);

    const messageContent = buildMessageContent(type, query, imageBase64, imageMediaType);
    let result = null;

    try {
      result = await analyzeWithOllama(type, query, imageBase64);
    } catch (err) {
      console.error("[omni-lister] ollama error:", err.message);
    }

    if (!result && hasOpenRouter) {
      try {
        result = await analyzeWithOpenRouter(messageContent);
      } catch (err) {
        console.error("[omni-lister] openrouter error:", err.message);
      }
    }

    if (!result && hasClaude) {
      try {
        result = await analyzeWithAnthropic(messageContent);
      } catch (err) {
        console.error("[omni-lister] claude upstream error:", err.message);
      }
    }

    if (!result) {
      if (!hasOpenRouter && !hasClaude) {
        console.error("[omni-lister/analyze] no local Ollama model and no OPENROUTER_API_KEY or ANTHROPIC_API_KEY");
        return res.status(503).json({ ok: false, error: "AI analysis is not configured on this server." });
      }
      return res.status(502).json({
        ok: false,
        error: "Product analysis is temporarily unavailable. Please try again.",
      });
    }

    let productData;
    try {
      productData = extractJsonObject(result.text);
    } catch (err) {
      console.error("[omni-lister] Parse error:", result.text);
      return res.status(502).json({
        ok: false,
        error: "Could not read the analysis result. Please try again.",
      });
    }

    return res.status(200).json({
      ok: true,
      product: productData,
      source: type === "image" ? "visual_scan" : "text_lookup",
      model: result.model,
    });
  } catch (err) {
    console.error("[omni-lister]", err.message);
    return res.status(500).json({
      ok: false,
      error: "Product analysis failed. Please try again.",
    });
  }
}
