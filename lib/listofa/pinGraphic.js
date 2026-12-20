// lib/listofa/pinGraphic.js
// Listofa's Pinterest pin studio (src/components/PinGraphicStudio.tsx, server.ts /api/gemini/generate-pin-copy) as a DRAFT maker:
//   fallbackPinCopy      free pin copy (hooks, title, description, badge, pills, hashtags) built from the item's facts
//   buildPinCopyPrompt   Listofa's prompt for the existing AI step; normalizePinCopy cleans and limits the answer
//   renderPinSvg         a 1000x1500 (2:3) vertical pin graphic as SVG text, from the copy and an optional photo you supply
// It only makes a file's worth of text. Nothing is posted to Pinterest.

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const xml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
const money = (n) => `$${(Math.round(Number(n) * 100) / 100).toFixed(Number(n) % 1 ? 2 : 0)}`;
const hashtag = (s) => String(s).replace(/^#/, "").replace(/[^A-Za-z0-9]/g, "").slice(0, 30).toLowerCase();
const DATA_IMAGE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const BASE_TAGS = ["ebayfinds", "dealalert", "resellercommunity", "bargainhunter", "shopsmall", "thriftfinds", "resellershop"];

function fallbackPinCopy({ productTitle = "Featured Item", brand = "", price = 0, comparePrice = 0, condition = "Very Good", category = "", keyFeatures = [] } = {}) {
  const name = clip([brand, productTitle].filter(Boolean).join(" "), 60);
  const off = comparePrice > price && price > 0 ? Math.round((1 - price / comparePrice) * 100) : 0;
  const pills = (keyFeatures || []).map((f) => clip(f, 30)).filter(Boolean).slice(0, 3);
  for (const d of ["Fast shipping", "Carefully packed", `${clip(condition, 20)} condition`]) if (pills.length < 3 && !pills.includes(d)) pills.push(d);
  return { provenance: "drafted_from_seller_facts",
    headlineHooks: [off ? `${off}% Off: ${clip(name, 40)}` : `Great Find: ${clip(name, 40)}`, `${clip(condition, 20)} ${clip(category || "Find", 24)} Steal`, "Grab It Before It Sells", `Why Everyone Wants This ${clip(category || "Deal", 20)}`].map((h) => clip(h, 60)),
    pinTitle: clip(`${name} ${category ? "| " + category : ""} ${price ? "| " + money(price) : ""}`.replace(/\s+/g, " "), 100),
    pinDescription: clip(`${name} in ${clip(condition, 20)} condition${price ? ` for ${money(price)}` : ""}. Ships fast and is packed with care. ${pills.join(". ")}.`, 380) + " " + BASE_TAGS.slice(0, 6).map((t) => "#" + t).join(" "),
    suggestedBadge: off >= 30 ? "STEAL DEAL" : "NEW LISTING", highlightPills: pills, hashtags: BASE_TAGS.slice(0, 6) };
}

function buildPinCopyPrompt({ productTitle = "Featured Item", brand = "", price = 0, comparePrice = 0, condition = "Very Good", category = "", keyFeatures = [] } = {}) {
  return `You are a Pinterest marketing specialist for eBay, Poshmark and resale shops.
Write high-CTR Pinterest pin copy for this product:
- Title: "${clip(productTitle, 120)}"  - Brand: "${clip(brand, 60)}"  - Resale price: $${Number(price) || 0}  - Compare/MSRP price: $${Number(comparePrice) || 0}
- Condition: "${clip(condition, 40)}"  - Category: "${clip(category, 60)}"  - Key features: ${JSON.stringify((keyFeatures || []).map((f) => clip(f, 60)).slice(0, 8))}
Only claim what is stated above: no invented discounts, tests, guarantees or authenticity claims.
Return one JSON object with EXACT keys: "headlineHooks" (4 punchy 4-9 word headlines for a 2:3 vertical pin), "pinTitle" (under 100 characters, search keywords), "pinDescription" (2-3 sentences then 6-8 hashtags), "suggestedBadge" (2-3 words), "highlightPills" (exactly 3 short benefit pills), "hashtags" (6-8 strings without #).`;
}

function normalizePinCopy(a, facts = {}) {
  const o = a && typeof a === "object" ? a : {};
  const base = fallbackPinCopy(facts);
  const list = (v, n, len) => (Array.isArray(v) ? v.map((x) => clip(x, len)).filter(Boolean).slice(0, n) : []);
  const hooks = list(o.headlineHooks, 4, 60), pills = list(o.highlightPills, 3, 30);
  const tags = list(o.hashtags, 8, 30).map(hashtag).filter(Boolean);
  return { provenance: "estimated_inferred_ai", headlineHooks: hooks.length ? hooks : base.headlineHooks, pinTitle: clip(o.pinTitle, 100) || base.pinTitle,
    pinDescription: clip(o.pinDescription, 500) || base.pinDescription, suggestedBadge: clip(o.suggestedBadge, 24) || base.suggestedBadge,
    highlightPills: pills.length === 3 ? pills : base.highlightPills, hashtags: tags.length >= 3 ? tags : base.hashtags };
}

function wrap(text, max, lines) {
  const out = []; let cur = "";
  for (const w of String(text).split(" ")) {
    if ((cur + " " + w).trim().length > max && cur) { out.push(cur); cur = w; } else cur = (cur + " " + w).trim();
  }
  if (cur) out.push(cur);
  return out.slice(0, lines);
}

// copy: from fallbackPinCopy / normalizePinCopy. facts: { price, comparePrice }. imageDataUrl: optional data:image/... URL you supply
// (any other value is ignored: the SVG never loads a web address).
function renderPinSvg(copy, { price = 0, comparePrice = 0, imageDataUrl = "", theme = "dark" } = {}) {
  const dark = theme !== "light";
  const bg = dark ? "#0f172a" : "#fff7ed", fg = dark ? "#ffffff" : "#111827", accent = "#f59e0b", sub = dark ? "#cbd5e1" : "#475569";
  const hook = wrap(copy.headlineHooks[0] || copy.pinTitle, 18, 3);
  const photo = DATA_IMAGE.test(String(imageDataUrl)) && String(imageDataUrl).length < 6_000_000
    ? `<image href="${xml(imageDataUrl)}" x="75" y="80" width="850" height="700" preserveAspectRatio="xMidYMid slice" clip-path="url(#r)"/>`
    : `<rect x="75" y="80" width="850" height="700" rx="36" fill="${dark ? "#1e293b" : "#fde68a"}"/><text x="500" y="440" font-size="40" text-anchor="middle" fill="${sub}" font-family="Arial, sans-serif">Add your photo</text>`;
  const pills = (copy.highlightPills || []).slice(0, 3).map((p, i) =>
    `<rect x="${75 + i * 285}" y="1290" width="270" height="70" rx="35" fill="${dark ? "#1e293b" : "#ffedd5"}" stroke="${accent}" stroke-width="2"/>` +
    `<text x="${75 + i * 285 + 135}" y="1334" font-size="24" text-anchor="middle" fill="${fg}" font-family="Arial, sans-serif">${xml(clip(p, 22))}</text>`).join("");
  const off = comparePrice > price && price > 0 ? Math.round((1 - price / comparePrice) * 100) : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1500" viewBox="0 0 1000 1500" role="img" aria-label="${xml(copy.pinTitle)}">
<defs><clipPath id="r"><rect x="75" y="80" width="850" height="700" rx="36"/></clipPath></defs>
<rect width="1000" height="1500" fill="${bg}"/>
${photo}
<rect x="75" y="710" width="${Math.max(220, 40 + (copy.suggestedBadge || "").length * 24)}" height="76" rx="38" fill="${accent}"/>
<text x="${75 + Math.max(220, 40 + (copy.suggestedBadge || "").length * 24) / 2}" y="760" font-size="34" font-weight="700" text-anchor="middle" fill="#111827" font-family="Arial, sans-serif">${xml(copy.suggestedBadge)}</text>
${hook.map((l, i) => `<text x="75" y="${900 + i * 92}" font-size="80" font-weight="800" fill="${fg}" font-family="Arial, sans-serif">${xml(l)}</text>`).join("\n")}
${price ? `<text x="75" y="1220" font-size="72" font-weight="800" fill="${accent}" font-family="Arial, sans-serif">${xml(money(price))}</text>` : ""}
${off ? `<text x="${75 + 40 + money(price).length * 42}" y="1220" font-size="36" fill="${sub}" font-family="Arial, sans-serif">${xml(money(comparePrice))} (${off}% off)</text>` : ""}
${pills}
</svg>`;
}

module.exports = { fallbackPinCopy, buildPinCopyPrompt, normalizePinCopy, renderPinSvg };
