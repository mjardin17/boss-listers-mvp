// lib/buddy/photo.js
// Buddy photo reader routed through the shared AI provider chain. Nothing is posted live here.
const { identifyCard } = require("../cardIdentification");
const { toInventoryCardDetails } = require("../cardFields");
const { runCardTeam } = require("../research/cardTeam");
const { coversMargin, floorPrice } = require("./listingHealth");
const { validMargin } = require("./repricing");

const round2 = (n) => Math.round(n * 100) / 100;

const ITEM_PROMPT = `You are looking at one product photo for a reseller. Reply with strict JSON only:
{"title":"marketplace title, max 80 chars, only what is visible","brand":string|null,"category":string|null,
"condition":"New"|"Used"|"Unknown","color":string|null,"size":string|null,"description":"2-3 plain sentences of what is visible"}
Never guess a price, rarity or authenticity.`;

const money = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? `$${Number(v).toFixed(2)}` : "no listings");

function cardTitle(f) {
  return [f.year, f.set, f.player, f.cardNumber ? `#${f.cardNumber}` : null, f.variant || f.parallel].filter(Boolean).join(" ") || "Trading Card";
}

function skuFrom(prefix, ...parts) {
  const slug = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);
  return [prefix, ...parts.map((p) => slug(p) || "X"), Date.now().toString(36).toUpperCase()].join("-");
}

function parseJson(text) {
  const value = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try { return JSON.parse(value); } catch {
    const start = value.indexOf("{");
    const end = value.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(value.slice(start, end + 1));
    throw new Error("The provider did not return valid JSON.");
  }
}

async function readPhoto({ bytes, mime, generateTextImpl, providerOptions = {}, env = process.env, fetchImpl = fetch }) {
  if (typeof generateTextImpl !== "function") return { ok: false, error: "The unified AI provider router is required to read photos." };
  if (!bytes || !bytes.length) return { ok: false, error: "No photo was provided." };

  const id = await identifyCard({
    frontBytes: bytes,
    frontMime: mime,
    apiKey: "",
    generateTextImpl,
    providerOptions,
  });
  if (id.status === "confirmed" || id.status === "likely") {
    const f = id.fields || {};
    let tiers = [];
    try {
      const team = await runCardTeam({ player: f.player || "", set: f.set || "", cardNumber: f.cardNumber || "", year: f.year || "", parallel: f.parallel || "" }, { env, fetchImpl });
      if (team.ok) tiers = team.tiers.map((t) => ({ label: t.label, median: t.found ? t.median : null, listings: t.listings, sold: t.soldCheck, priceCharting: t.priceCharting }));
    } catch { /* prices are optional; the card details still come back */ }
    const title = cardTitle(f);
    const priceLines = tiers.map((t) => `${t.label}: ${money(t.median)}${t.median != null ? ` (${t.listings} listing${t.listings === 1 ? "" : "s"})` : ""}`).join(", ");
    const raw = tiers.find((t) => t.label.startsWith("Raw") && t.median != null);
    return {
      ok: true,
      kind: "card",
      title,
      fields: f,
      confidence: id.confidenceScore,
      tiers,
      reply: `That's ${title} (${f.cardGame || f.sport || "card"}, ${id.status} match, ${id.confidenceScore}%). eBay asking prices: ${priceLines || "none found"}. Few listings means a shaky number; the Card Scan page has PriceCharting links for real sold prices. Want it in your vault, or posted to BossListers?`,
      draft: {
        sku: skuFrom("CARD", f.set, f.cardNumber, "RAW"),
        title,
        description: f.conditionNotes || "",
        price: raw ? raw.median : 0,
        quantity: 1,
        condition: f.graded ? `${f.gradingCompany || ""} ${f.grade || ""}`.trim() : "Ungraded",
        category: f.cardGame || f.sport || "Trading Cards",
        cardDetails: toInventoryCardDetails(f),
      },
    };
  }
  if (String(id.error || "").startsWith("Identification failed:")) return { ok: false, error: "No model could read this photo just now. Try again when a provider is available." };

  try {
    const result = await generateTextImpl({
      system: "Describe only visible product details. Do not infer price, rarity, authenticity, or hidden condition. Return JSON only.",
      prompt: ITEM_PROMPT,
      images: [{ mediaType: mime, base64: Buffer.from(bytes).toString("base64") }],
      temperature: 0.1,
      maxTokens: 900,
    }, {
      ...providerOptions,
      validateText: (text) => {
        providerOptions.validateText?.(text);
        const parsed = parseJson(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.title) throw new Error("The provider did not return an item title.");
        return parsed;
      },
    });
    const item = parseJson(result.text);
    if (!item || typeof item !== "object" || !item.title) return { ok: false, error: "The model could not identify a visible item title." };
    const title = String(item.title).slice(0, 80);
    return {
      ok: true,
      kind: "item",
      title,
      fields: item,
      provider: result.provider,
      model: result.model,
      reply: `That looks like: ${title}${item.brand ? ` (brand ${item.brand})` : ""}, condition ${item.condition || "Unknown"}. I filled in the details. Set your price on the listing screen. Want me to post it to BossListers?`,
      draft: {
        sku: skuFrom("ITEM", item.brand, item.category),
        title,
        description: item.description || "",
        price: 0,
        quantity: 1,
        condition: item.condition && item.condition !== "Unknown" ? item.condition : "Used",
        category: item.category || "Other",
      },
    };
  } catch {
    return { ok: false, error: "No model could read this photo just now. Try again when a provider is available." };
  }
}

/**
 * Turn a photo draft into a complete listing: price from sold comps that never
 * drops below the owner's margin floor, item specifics from what the model
 * could actually see, and the input for per-channel drafts. Pure; the caller
 * supplies comps and the saved margin. `cost` is the seller's own number — the
 * floor is never guessed from nothing.
 */
function completeListing({ draft, fields = {}, comps, marginPct, cost }) {
  const title = String(draft?.title || "").trim();
  const medianRaw = comps ? Number(comps.median ?? comps.range?.midpoint) : NaN;
  const median = Number.isFinite(medianRaw) && medianRaw > 0 ? round2(medianRaw) : null;
  const count = Math.max(0, Math.floor(Number(comps?.count) || 0));
  const knownCost = cost != null && Number.isFinite(Number(cost)) && Number(cost) >= 0 ? round2(Number(cost)) : null;
  const product = {
    sku: draft?.sku || "photo-draft",
    title,
    cost: knownCost,
    category: draft?.category || "",
    condition: draft?.condition || "",
    quantity: 1,
    status: "active",
  };
  // Fees are priced like eBay, the shop's primary channel, until a channel is
  // picked. A missing weight keeps the calculator's one-pound assumption, and
  // floorPrice only needs a known number to start from.
  const basis = { marketplace: "ebay", listed_price: median ?? 0 };
  const floor = validMargin(marginPct) && knownCost != null ? floorPrice(product, basis, marginPct) : null;
  let price = median;
  let evidence =
    count > 0 && median != null
      ? `${count} sold comps, median $${median.toFixed(2)}`
      : "no verified sold comps";
  let source = median != null ? "sold comps median" : null;
  if (floor != null && (price == null || price < floor)) {
    price = floor;
    source = median != null ? "raised to the margin floor" : "margin floor";
    evidence = `${evidence}; price set at the ${marginPct}% margin floor`;
  }
  const floorNote =
    validMargin(marginPct) && knownCost == null
      ? ` Add what the item cost you so the ${marginPct}% margin floor can be checked.`
      : "";
  const reason =
    price == null
      ? `No verified sold comps${floor == null ? " and no cost, so no margin floor" : ""} — I will not invent a price.${floorNote}`
      : `${evidence}. ${floor != null ? `Margin floor $${floor.toFixed(2)} at ${marginPct}% holds.` : floorNote || "No saved margin, so no floor was applied."}`;
  const keyDetails = [
    fields.brand ? `Brand: ${fields.brand}` : "",
    fields.color ? `Color: ${fields.color}` : "",
    fields.size ? `Size: ${fields.size}` : "",
    fields.model ? `Model: ${fields.model}` : "",
  ].filter(Boolean);
  const crossListInput = {
    title,
    description: draft?.description || title,
    category: draft?.category || "",
    condition: draft?.condition || "",
    brand: fields.brand || "",
    keyDetails,
  };
  return {
    price,
    floor,
    median,
    compsCount: count,
    compsProvider: comps?.provider || null,
    cost: knownCost,
    reason,
    crossListInput,
  };
}

/**
 * The caller's saved minimum margin for a tenant, or null when none is
 * configured. Shared by the /api/buddy/photo page route and the Buddy
 * photo_listing_draft tool so both read the same pricing_settings row.
 */
async function savedMargin(tenantId) {
  try {
    const { createClient } = require("@supabase/supabase-js");
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { data, error } = await db.from("pricing_settings").select("margin_pct").eq("tenant_id", tenantId).maybeSingle();
    if (error) return null;
    const pct = data ? Number(data.margin_pct) : null;
    return validMargin(pct) ? pct : null;
  } catch {
    return null;
  }
}

module.exports = { completeListing, readPhoto, cardTitle, savedMargin };