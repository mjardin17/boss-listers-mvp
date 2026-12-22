// lib/intake/server.ts
// Real-world wiring for the intake pipeline: photo fetching (SSRF-safe),
// live eBay asking prices, and saving an INACTIVE draft product.
//
// Nothing here posts anywhere. Josh approves in the Lounge first.
// Grouped items save as variation children under a parent shell product;
// solo items save as a single draft product as today.

import type { IntakeDeps } from "./pipeline";
import { loadLessons, loungeAllowsPaid } from "../buddy/lessons";

const { createClient } = require("@supabase/supabase-js");
const { safeFetch } = require("../safeFetch");
const { ebayListedPrices } = require("../itemPriceSearch");
const { runCardTeam } = require("../research/cardTeam");
const { identifyCard } = require("../cardIdentification");

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const OK_TYPES = ["image/jpeg", "image/png", "image/webp"];

// A parent shell SKU is derived from the groupKey so every item in the same
// group shares one parent. Group keys look like "diecast:mainline muscle cars".
function parentSkuFor(groupKey: string): string {
  return `GROUP-${String(groupKey).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;
}

export async function depsForIntake(): Promise<IntakeDeps> {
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
    readCard: async (image) => {
      const id = await identifyCard({ frontBytes: Buffer.from(image.base64, "base64"), frontMime: image.mediaType, apiKey: process.env.GEMINI_API_KEY });
      if (id.status !== "confirmed" && id.status !== "likely") return null;
      const f = id.fields || {};
      return f.player && (f.set || f.cardNumber) ? { name: f.player, set: f.set || "", number: f.cardNumber || "", year: f.year ? String(f.year) : "" } : null;
    },
    cardGrades: async (card) => {
      const team = await runCardTeam({ player: card.name, set: card.set, cardNumber: card.number, year: card.year });
      if (!team.ok) return null;
      return team.tiers.map((t: any) => ({ label: t.label, median: t.found ? t.median : null, listings: t.listings || 0, sold: t.soldCheck, priceCharting: t.priceCharting }));
    },
    saveDraft: async (tenantId, item) => {
      const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

      // --- Grouped item: save as a variation child under a parent shell ---
      if (item.draft.groupKey && !item.draft.solo) {
        return saveVariationDraft(supabase, tenantId, item);
      }

      // --- Solo item: save as a single draft product (as today) ---
      const sku = `IN-${item.id.slice(0, 8).toUpperCase()}`;
      const row = {
        tenant_id: tenantId, sku, title: item.draft.title || sku,
        description: item.draft.description || item.draft.title || sku,
        price: item.price?.suggested ?? 0, quantity: 1, image_url: item.photos[0] || null,
        condition: item.draft.condition || "used", status: "draft", source: "manual", published: false,
      };
      const { error } = await supabase.from("products").upsert(row, { onConflict: "tenant_id,sku" });
      if (error) throw new Error("Could not save the draft product.");
      return sku;
    },
  } as const;
}

/** Save one variation as a child products row under a parent shell.
 *  The parent shell (quantity 0, no ebay_listing_id) holds the builder config;
 *  each child is its own SKU with price, quantity, location, variation fields.
 *  Selling a child decrements that child, not the group. */
async function saveVariationDraft(supabase: any, tenantId: string, item: any): Promise<string> {
  const groupKey = item.draft.groupKey;
  const parentSku = parentSkuFor(groupKey);
  const childSku = `IN-${item.id.slice(0, 8).toUpperCase()}`;

  // Create the parent shell if it doesn't exist yet.
  const { data: existing } = await supabase.from("products").select("sku").eq("tenant_id", tenantId).eq("sku", parentSku).maybeSingle();
  if (!existing) {
    await supabase.from("products").upsert({
      tenant_id: tenantId, sku: parentSku,
      title: `Variation listing — ${item.draft.groupKey}`,
      description: "Parent shell for a buyer-pick variation listing. Nothing is live until Josh approves.",
      price: 0, quantity: 0, image_url: null,
      condition: "used", status: "draft", source: "manual", published: false,
      listing_config: { kind: "variation", groupKey },
    }, { onConflict: "tenant_id,sku" });
  }

  // Save this variation as a child product.
  const row = {
    tenant_id: tenantId, sku: childSku, parent_sku: parentSku,
    title: item.draft.title || childSku,
    description: item.draft.description || item.draft.title || childSku,
    price: item.price?.suggested ?? 0, quantity: 1, image_url: item.photos[0] || null,
    condition: item.draft.condition || "used", status: "draft", source: "manual", published: false,
    variation_name: item.draft.title || "",
    variation_attributes: item.draft.attributes || null,
    variation_position: 0,
    variation_active: true,
    ...(item.draft.location ? { location: item.draft.location } : {}),
  };
  const { error } = await supabase.from("products").upsert(row, { onConflict: "tenant_id,sku" });
  if (error) throw new Error("Could not save the variation draft product.");
  return childSku;
}
