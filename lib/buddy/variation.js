// lib/buddy/variation.js
// Buddy variation builder: Josh sends a stack of photos of one product in several sizes or colors.
// suggestVariation reads every photo in one free Gemini call and returns a main title plus one
// option per photo. editVariation applies a plain-words change ("make the blue one 3 at $12").
// Nothing is saved or posted here; the client saves through /api/listings/variation-drafts.
const MODELS = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest"];
const MAX_PHOTOS = 12;

const SUGGEST_PROMPT = (n) => `These ${n} photos are the SAME product in different options (sizes, colors or styles), one option per photo, in order.
Reply with strict JSON only:
{"title":"marketplace title for the whole listing without the option words, max 80 chars",
"description":"2-3 plain sentences of what is visible","condition":"New"|"Used","category":string|null,
"options":[{"name":"short option name, e.g. Blue / Large","size":string|null,"color":string|null}]}
Give exactly ${n} options in photo order. Only what is visible. Never guess a price or quantity.`;

const EDIT_PROMPT = (draft, instruction) => `Here is a variation listing draft as JSON:
${JSON.stringify(draft)}
The seller says: "${instruction}"
Apply only that change and reply with the full updated draft as strict JSON with the same shape
(title, description, condition, category, options[{name,size,color,quantity,price}]). Keep option order.
Prices are numbers in dollars or null, quantities whole numbers. Do not invent anything not asked.`;

function clean(text, max) {
  const s = text == null ? "" : String(text).trim();
  return s ? s.slice(0, max) : null;
}

function wholeOrNull(v, min) {
  const n = Number(v);
  return v !== null && v !== "" && Number.isFinite(n) && n >= min ? n : null;
}

/** Normalise a draft coming from the model or the client. */
function normalizeDraft(raw, count) {
  const r = raw && typeof raw === "object" ? raw : {};
  const list = Array.isArray(r.options) ? r.options : [];
  const total = count == null ? list.length : count;
  const options = Array.from({ length: total }, (_, i) => {
    const o = list[i] && typeof list[i] === "object" ? list[i] : {};
    const size = clean(o.size, 40);
    const color = clean(o.color, 40);
    const qty = wholeOrNull(o.quantity, 0);
    const price = wholeOrNull(o.price, 0);
    return {
      name: clean(o.name, 60) || [color, size].filter(Boolean).join(" / ") || `Option ${i + 1}`,
      size,
      color,
      quantity: qty == null ? 1 : Math.floor(qty),
      price: price == null ? null : Math.round(price * 100) / 100,
    };
  });
  return {
    title: clean(r.title, 80) || "",
    description: clean(r.description, 2000) || "",
    condition: r.condition === "New" ? "New" : "Used",
    category: clean(r.category, 80),
    options,
  };
}

async function askGemini({ parts, apiKey, fetchImpl }) {
  let lastErr;
  for (const model of MODELS) {
    try {
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { temperature: 0.1, responseMimeType: "application/json" } }),
      });
      if (!res.ok) throw new Error(`Gemini ${res.status}`);
      const j = await res.json();
      const text = j?.candidates?.[0]?.content?.parts?.[0]?.text;
      return JSON.parse(text);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("Photo reader failed");
}

async function suggestVariation({ photos, env = process.env, fetchImpl = fetch }) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return { ok: false, error: "No photo reader is set up (GEMINI_API_KEY missing)." };
  const list = (Array.isArray(photos) ? photos : []).slice(0, MAX_PHOTOS);
  if (list.length < 2) return { ok: false, error: "Send at least 2 photos, one per option." };
  const parts = [{ text: SUGGEST_PROMPT(list.length) }, ...list.map((p) => ({ inlineData: { mimeType: p.mime, data: Buffer.from(p.bytes).toString("base64") } }))];
  const draft = normalizeDraft(await askGemini({ parts, apiKey, fetchImpl }), list.length);
  const names = draft.options.map((o, i) => `${i + 1}. ${o.name}`).join("\n");
  return {
    ok: true,
    draft,
    reply: `One listing: "${draft.title}" with ${draft.options.length} options:\n${names}\nEach has quantity 1 and no price yet. Tell me changes (like "option 2 is Red, 3 of them at $15") or tap Edit. Save when it looks right.`,
  };
}

async function editVariation({ draft, instruction, env = process.env, fetchImpl = fetch }) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return { ok: false, error: "No reader is set up (GEMINI_API_KEY missing)." };
  const said = clean(instruction, 500);
  if (!said) return { ok: false, error: "Tell me what to change." };
  const before = normalizeDraft(draft);
  const after = normalizeDraft(await askGemini({ parts: [{ text: EDIT_PROMPT(before, said) }], apiKey, fetchImpl }), before.options.length);
  return { ok: true, draft: after, reply: "Done. Here is the updated listing. Anything else, or save it?" };
}

/** Build the /api/listings/variation-drafts body. imageUrls[i] belongs to option i. */
function toDraftBody(draft, imageUrls) {
  const d = normalizeDraft(draft);
  return {
    parent: { title: d.title, description: d.description, condition: d.condition, category: d.category },
    variations: d.options.map((o, i) => ({
      name: o.name,
      price: o.price,
      quantity: o.quantity,
      image_urls: imageUrls && imageUrls[i] ? [imageUrls[i]] : [],
      attributes: { size: o.size, color: o.color },
    })),
    buying: { multiPick: false, bundles: [], lotSwitch: true },
  };
}

module.exports = { suggestVariation, editVariation, normalizeDraft, toDraftBody, MAX_PHOTOS };
