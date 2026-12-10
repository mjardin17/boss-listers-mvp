"use strict";
// A different 4-beat script for each site, written by Gemini (free tier) with a
// truthful local fallback. Beat order matches the renderer: hook, detail, price, close.
// The price line is always built from the seller's own price, never by the AI.
const { SITE_PRESETS, cleanProduct, complianceCheck } = require("./commercialV7");

const GEMINI_MODEL = process.env.GEMINI_SCRIPT_MODEL || "gemini-2.5-flash";
const GEMINI_TIMEOUT_MS = 25000;
const HEADLINE_MAX = 48;
const VOICE_MAX = 140;

const SITE_VOICE_GUIDE = {
  tiktok: "Very fast and casual. Beat 1 must hook in under one second. Short punchy lines.",
  reels: "Upbeat and visual, like a friend showing a find. Hook first.",
  shorts: "Quick and clear, a little more detail than TikTok. Hook first.",
  youtube: "Calm, clear walk-through. Explain what the item is and what to look at.",
  facebook: "Friendly and local, like a neighbor selling something good.",
  x: "Very short and direct. Few words.",
  linkedin: "Clean, professional, business tone. No slang, no hype.",
  threads: "Relaxed and conversational.",
  pinterest: "Inspiring, idea-focused, about how the item fits a style or collection.",
};

function money(price) {
  const n = Number(price);
  return price === "" || price == null || Number.isNaN(n) ? null : `$${n.toFixed(2)}`;
}
function clip(text, max) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}
// About 2.4 spoken words per second, so each line fits its scene and is not cut off.
function voiceWords(site) {
  return Math.max(4, Math.floor((SITE_PRESETS[site].seconds / 4) * 2.4));
}
function fitWords(text, max) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  // Cut at the last natural break (comma, period) inside the limit, not mid-phrase.
  const kept = words.slice(0, max);
  let cut = -1;
  kept.forEach((w, i) => { if (/[,;:.!?]$/.test(w) && i + 1 >= Math.ceil(max / 2)) cut = i; });
  const part = cut >= 0 ? kept.slice(0, cut + 1) : kept;
  return part.join(" ").replace(/[,;:.!?-]+$/, "") + ".";
}
function priceBeat(p) {
  const m = money(p.price);
  return { headline: m || "Price not set", voice: m ? `Seller-set price: ${m}.` : "Price not set." };
}

function fallbackSiteScript(product, site) {
  const plan = SITE_PRESETS[site];
  if (!plan) throw new Error("Unknown platform preset");
  const p = cleanProduct(product), name = p.title || "this item";
  const lines = {
    punchy: [["Wait till you see this", `Wait till you see this. ${name}.`], ["Look at the details", "Look at these details up close."], null, ["Link in the listing", "Grab it before someone else does. Check the listing."]],
    short: [["Just listed", `Just listed: ${name}.`], ["Details in the listing", "Details in the listing."], null, ["See listing", "See the listing."]],
    detailed: [[name, `Let's take a closer look at ${name}.`], ["What to look at", p.description ? `Here is what the seller tells us: ${p.description}.` : "Here are the visible details, front to back."], null, ["Full details in the listing", "The full details and photos are in the listing."]],
    friendly: [["New in the shop", `New in the shop: ${name}.`], ["Take a look", "Take a look at the details."], null, ["Message or check the listing", "Check the listing or send a message."]],
    business: [["Now available", `Now available from our inventory: ${name}.`], ["Condition and details", "Condition and details are listed in full."], null, ["View the listing", "View the listing for specifications."]],
    inspiring: [["Save this idea", `Save this idea: ${name}.`], ["A great addition", "A nice addition to a collection or style."], null, ["Save and explore", "Save it and explore the listing."]],
  }[plan.tone];
  const beats = lines.map((l) => (l ? { headline: clip(l[0], HEADLINE_MAX), voice: fitWords(clip(l[1], VOICE_MAX), voiceWords(site)) } : priceBeat(p)));
  return { site, beats, generatedBy: "local-template" };
}

// The Vice City Live host: one laid-back late-night talk show host at a neon desk.
const HOST_GUIDE = "Spoken by the host of Vice City Live, a neon late-night talk show. He is laid-back, warm and a little funny, talks straight to camera in short lines, like a monologue bit presenting tonight's find. No catchphrases from real shows or games.";

function siteScriptPrompt(product, site, style, retryNote) {
  const p = cleanProduct(product), plan = SITE_PRESETS[site];
  return [
    `Write a ${plan.seconds}-second video ad script for ${plan.label}.`,
    `Tone: ${SITE_VOICE_GUIDE[site]}`,
    ...(style === "late-night-host" ? [`Voice: ${HOST_GUIDE}`] : []),
    `Item: ${p.title || "unnamed item"}. Seller facts: ${p.description || "none"}.`,
    "Return only JSON: {\"beats\":[{\"headline\":\"...\",\"voice\":\"...\"}, ... ]} with exactly 3 beats:",
    "beat 1 = the opening hook, beat 2 = one detail worth noticing, beat 3 = the closing call to check the listing.",
    `Headline: on-screen text, max 6 words. Voice: what the narrator says, max ${voiceWords(site)} words (each scene is only ${plan.seconds / 4} seconds).`,
    "Use only the facts given. Never invent reviews, ratings, sales numbers, scarcity, condition or price. Do not mention price. Do not make up stories about the seller or where the item came from.",
    ...(retryNote ? [retryNote] : []),
  ].join("\n");
}

function parseBeats(text, site, strict = false) {
  const raw = String(text || "").replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const data = JSON.parse(raw);
  const beats = Array.isArray(data?.beats) ? data.beats : [];
  if (beats.length !== 3) throw new Error("Gemini script needs exactly 3 beats");
  if (strict && site) {
    const max = voiceWords(site);
    if (beats.some((b) => String(b.voice || "").trim().split(/\s+/).filter(Boolean).length > max)) {
      const e = new Error("Gemini lines too long"); e.tooLong = true; throw e;
    }
  }
  const clean = beats.map((b) => ({ headline: clip(b.headline, HEADLINE_MAX), voice: fitWords(clip(b.voice, VOICE_MAX), site ? voiceWords(site) : 99) }));
  if (clean.some((b) => !b.headline || !b.voice)) throw new Error("Gemini script has an empty beat");
  if (!complianceCheck(clean.map((b) => `${b.headline} ${b.voice}`).join(" ")).ok) throw new Error("Gemini script failed the truth check");
  if (/\$\s?\d/.test(clean.map((b) => b.voice + b.headline).join(" "))) throw new Error("Gemini script mentioned a price");
  return clean;
}

async function writeSiteScript(product, site, opts = {}) {
  const fallback = fallbackSiteScript(product, site);
  const key = opts.apiKey ?? process.env.GEMINI_API_KEY;
  const fetchImpl = opts.fetch || fetch;
  if (!key) return { ...fallback, note: "No Gemini key; used local script." };
  const ask = async (retryNote) => {
    const r = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${opts.model || GEMINI_MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ parts: [{ text: siteScriptPrompt(product, site, opts.style, retryNote) }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.8 } }),
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`Gemini returned ${r.status}`);
    const data = await r.json();
    return data?.candidates?.[0]?.content?.parts?.map((x) => x.text || "").join("") || "";
  };
  try {
    // If a line is too long for its scene, ask Gemini once more for shorter lines instead of cutting.
    let beats;
    try { beats = parseBeats(await ask(), site, true); } catch (err) {
      if (!err.tooLong) throw err;
      const text = await ask(`Your last lines were too long. Every voice line must be ${voiceWords(site)} words or fewer and be a complete sentence.`);
      try { beats = parseBeats(text, site, true); } catch (err2) { if (!err2.tooLong) throw err2; beats = parseBeats(text, site); }
    }
    const [hook, detail, close] = beats;
    return { site, beats: [hook, detail, priceBeat(cleanProduct(product)), close], generatedBy: "gemini" };
  } catch (err) {
    return { ...fallback, note: `Gemini unavailable (${err.message}); used local script.` };
  }
}

module.exports = { HOST_GUIDE, voiceWords, fitWords, fallbackSiteScript, siteScriptPrompt, parseBeats, writeSiteScript, SITE_VOICE_GUIDE };
