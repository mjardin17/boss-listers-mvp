// lib/intake/server.ts
// Real-world wiring for the intake pipeline: photo fetching (SSRF-safe),
// live eBay asking prices, and saving an INACTIVE draft product.

import type { IntakeDeps } from "./pipeline";
import type { IntakeItem } from "./store";
import { listingDescription, listingPrice, listingQuantity } from "./batchPlan";
import { loadLessons, loungeAllowsPaid } from "../buddy/lessons";

const { createClient } = require("@supabase/supabase-js");
const { safeFetch } = require("../safeFetch");
const { ebayListedPrices, getEbayAppToken } = require("../itemPriceSearch");
const { identifyCard } = require("../cardIdentification");
const { collectGradeLadder } = require("../cardGradeLadder");

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const OK_TYPES = ["image/jpeg", "image/png", "image/webp"];

function cardDetails(item: IntakeItem) {
  const fields = item.cardFields || {};
  const card = item.card;
  if (!card && !fields.player && !fields.set) return null;
  const details: Record<string, unknown> = {
    set: card?.set || fields.set || null,
    card_number: card?.cardNumber || fields.cardNumber || null,
    grade: fields.grade || null,
    grading_company: fields.gradingCompany || null,
    variant: fields.variant || fields.parallel || null,
    rarity: card?.rarity || fields.rarity || null,
    holo: card?.holo ?? fields.holo ?? null,
  };
  return Object.values(details).some((value) => value != null && value !== "") ? details : null;
}

/** Upserts the inactive product for one intake item. Nothing here is published. */
export async function saveIntakeProduct(tenantId: string, item: IntakeItem): Promise<string> {
  const sku = item.sku || `IN-${item.id.slice(0, 8).toUpperCase()}`;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Could not save the draft product.");
  }
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const row: Record<string, unknown> = {
    tenant_id: tenantId,
    sku,
    title: item.edits?.title || item.draft.title || sku,
    description: listingDescription(item) || item.draft.title || sku,
    price: listingPrice(item),
    quantity: listingQuantity(item),
    image_url: item.photos[0] || null,
    image_urls: item.photos.length ? item.photos : null,
    condition: item.edits?.condition || item.draft.condition || "used",
    category: item.edits?.category || item.draft.category || null,
    card_details: cardDetails(item),
    status: "draft",
    source: "manual",
    published: false,
  };
  let { error } = await supabase.from("products").upsert(row, { onConflict: "tenant_id,sku" });
  if (error && /card_details|image_urls|category/.test(String(error.message || ""))) {
    delete row.card_details;
    delete row.image_urls;
    delete row.category;
    ({ error } = await supabase.from("products").upsert(row, { onConflict: "tenant_id,sku" }));
  }
  if (error) throw new Error("Could not save the draft product.");
  return sku;
}

function priceChartingAccess(tenantId: string): { token?: string; disabledReason?: string } {
  const token = process.env.PRICECHARTING_API_TOKEN;
  const allowed = String(process.env.PRICECHARTING_ALLOWED_TENANT_ID || "").trim().toLowerCase();
  const tenantMatches = Boolean(allowed && allowed === String(tenantId || "").trim().toLowerCase());
  const enabled = process.env.PRICECHARTING_API_ENABLED === "true" && Boolean(token) && (tenantMatches || process.env.PRICECHARTING_COMMERCIAL_LICENSE_CONFIRMED === "true");
  if (enabled && token) return { token };
  if (token) return { disabledReason: "PriceCharting is turned off for this account until it is enabled for internal use or a commercial license is confirmed. No PriceCharting price was fetched." };
  return { disabledReason: "PriceCharting is not configured (no API token). No PriceCharting price was fetched." };
}

export async function depsForIntake(tenantId = ""): Promise<IntakeDeps> {
  return {
    allowPaid: await loungeAllowsPaid(),
    lessons: loadLessons(),
    fetchPhoto: async (url) => {
      const r = await safeFetch(url, { maxBytes: MAX_PHOTO_BYTES });
      const mediaType = String(r.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (r.status !== 200 || !OK_TYPES.includes(mediaType)) throw new Error("A photo could not be read (not a JPEG, PNG or WebP).");
      return { mediaType, base64: Buffer.from(r.body).toString("base64") };
    },
    priceLookup: async (title) => {
      const found = await ebayListedPrices(title);
      return found && found.count >= 3 ? { median: found.median, low: found.low, high: found.high, count: found.count } : null;
    },
    identifyCard: async (images) => {
      const front = images[0];
      if (!front) return { status: "unknown", confidenceScore: 0, fields: {}, error: "No photo." };
      const bytes = (image: { base64: string }) => Buffer.from(image.base64, "base64");
      return identifyCard({
        frontBytes: bytes(front),
        frontMime: front.mediaType,
        backBytes: images[1] ? bytes(images[1]) : undefined,
        backMime: images[1]?.mediaType,
        apiKey: process.env.GEMINI_API_KEY,
        model: process.env.GEMINI_CARD_MODEL || "gemini-2.0-flash",
        anthropicApiKey: process.env.ANTHROPIC_API_KEY,
        claudeModel: process.env.ANTHROPIC_CARD_MODEL || process.env.ANTHROPIC_VISION_MODEL || "claude-sonnet-5-5",
      });
    },
    gradeLadder: async ({ fields, identityStatus }) => {
      let ebayToken = null;
      try { ebayToken = await getEbayAppToken(); } catch { ebayToken = null; }
      return collectGradeLadder({
        fields: fields || {},
        identityStatus,
        ebayToken,
        priceCharting: priceChartingAccess(tenantId),
      });
    },
    saveDraft: (id, item) => saveIntakeProduct(id, item),
  };
}
