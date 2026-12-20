// lib/intake/server.ts
// Real-world wiring for the intake pipeline: photo fetching (SSRF-safe),
// live eBay asking prices, and saving an INACTIVE draft product.

import type { IntakeDeps } from "./pipeline";
import { loadLessons, loungeAllowsPaid } from "../buddy/lessons";

const { createClient } = require("@supabase/supabase-js");
const { safeFetch } = require("../safeFetch");
const { ebayListedPrices } = require("../itemPriceSearch");
const { runCardTeam } = require("../research/cardTeam");
const { identifyCard } = require("../cardIdentification");

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const OK_TYPES = ["image/jpeg", "image/png", "image/webp"];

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
      const sku = `IN-${item.id.slice(0, 8).toUpperCase()}`;
      const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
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
  };
}
