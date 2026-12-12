// lib/buddy/photo.js
// Buddy photo reader routed through the shared AI provider chain. Nothing is posted live here.
const { identifyCard } = require("../cardIdentification");
const { toInventoryCardDetails } = require("../cardFields");
const { runCardTeam } = require("../research/cardTeam");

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

module.exports = { readPhoto, cardTitle };
