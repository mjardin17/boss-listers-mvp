"use strict";
// lib/photoProductExtract.js
// Shared "photo -> product info" extraction used by the app route
// POST /api/extract-from-photo (App Router) and the Buddy tool
// extract_product_from_photo. Paid Anthropic vision; callers gate spending.
// Returns a validated ProductInfo; throws ProductPhotoExtractError on failure.

const { z } = require("zod");

const ProductInfoSchema = z.object({
  title: z.string().min(1, "Title is required"),
  description: z.string(),
  category: z.string(),
  condition: z.enum(["new", "like_new", "good", "fair", "poor"]),
  price: z.number().min(0),
  keyFeatures: z.array(z.string()),
  tags: z.array(z.string()),
});

const EXTRACT_PROMPT = `Analyze this product image and extract the following information. Return ONLY a JSON object (no markdown, no extra text) with:
{
  "title": "Product name/title",
  "description": "Detailed description of the product",
  "category": "Product category",
  "condition": "Product condition: 'new', 'like_new', 'good', 'fair', or 'poor'",
  "price": "Estimated fair market price as a number",
  "keyFeatures": ["List", "of", "key", "features"],
  "tags": ["Relevant", "tags", "for", "searching"]
}

Be accurate and detailed. If you cannot determine a field, use reasonable estimates based on the image.`;

class ProductPhotoExtractError extends Error {}

/**
 * @param {{ base64: string, mimeType?: string, client?: any }} input
 */
async function extractProductFromPhoto({ base64, mimeType = "image/jpeg", client } = {}) {
  if (!base64 || typeof base64 !== "string") {
    const err = new ProductPhotoExtractError("No photo provided");
    err.status = 400;
    throw err;
  }
  const mediaType = ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(mimeType) ? mimeType : "image/jpeg";
  const anthropic = client || new (require("@anthropic-ai/sdk").Anthropic)();

  const response = await anthropic.messages.create({
    model: process.env.ANTHROPIC_VISION_MODEL || "claude-sonnet-5-5",
    max_tokens: 1500,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: base64 } },
          { type: "text", text: EXTRACT_PROMPT },
        ],
      },
    ],
  });

  const textContent = response.content.find((block) => block.type === "text");
  if (!textContent) throw new ProductPhotoExtractError("No text response from Claude");

  const jsonMatch = String(textContent.text || "").match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new ProductPhotoExtractError("Could not parse product information");

  const parsed = ProductInfoSchema.parse(JSON.parse(jsonMatch[0]));
  return {
    id: `product-${Date.now()}`,
    title: parsed.title,
    description: parsed.description,
    category: parsed.category,
    condition: parsed.condition,
    price: parsed.price,
    tags: parsed.tags,
    keyFeatures: parsed.keyFeatures,
  };
}

module.exports = { extractProductFromPhoto, ProductInfoSchema, EXTRACT_PROMPT, ProductPhotoExtractError };
