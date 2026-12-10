// lib/buddy/photo.js
// Buddy photo reader: Josh drops a photo in the buddy chat. A trading card is read with the card reader
// (with its backup models) and priced Raw / PSA 10 / 9 / 8 from eBay listings. Anything else is read as a
// general item. Either way the buddy returns a filled-in draft so one tap saves it to the vault or opens
// the listing screen. Nothing is posted live from here; prices are never invented.
const { identifyCard } = require("../cardIdentification");
const { toInventoryCardDetails } = require("../cardFields");
const { runCardTeam } = require("../research/cardTeam");

const ITEM_MODELS = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest"];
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

async function readItem({ bytes, mime, apiKey, fetchImpl }) {
  let lastErr;
  for (const model of ITEM_MODELS) {
    try {
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: ITEM_PROMPT }, { inlineData: { mimeType: mime, data: Buffer.from(bytes).toString("base64") } }] }],
          generationConfig: { temperature: 0.1, responseMimeType: "application/json" },
        }),
      });
      if (!res.ok) throw new Error(`Gemini ${res.status}`);
      const j = await res.json();
      const text = j?.candidates?.[0]?.content?.parts?.[0]?.text;
      const parsed = JSON.parse(text);
      if (parsed && parsed.title) return parsed;
      throw new Error("no title");
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("Item reader failed");
}

async function readPhoto({ bytes, mime, env = process.env, fetchImpl = fetch }) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return { ok: false, error: "No photo reader is set up (GEMINI_API_KEY missing)." };

  const id = await identifyCard({ frontBytes: bytes, frontMime: mime, apiKey, fetchImpl });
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

  const item = await readItem({ bytes, mime, apiKey, fetchImpl });
  const title = String(item.title).slice(0, 80);
  return {
    ok: true,
    kind: "item",
    title,
    fields: item,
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
}

module.exports = { readPhoto, cardTitle };
