// lib/listofa/listingWriter.js
// Listofa AI's listing writer (github.com/mjardin17/Ebay-amazon-app, server.ts POST /api/gemini/analyze-item), moved here:
//   buildListingPrompt  the same instructions Listofa sends its model (eBay Cassini title, item specifics, HTML description,
//                       Amazon title / 5 bullets / backend search terms), for BossListers' existing AI step to use
//   draftListing        a deterministic, free writer that builds the same fields from facts you give it, inventing nothing
//   checkListing        the limits Listofa enforces, as pass or fail: eBay title 80 chars, Amazon title 200, exactly 5 bullets,
//                       backend search terms under 250 BYTES, no spam words
// Nothing here posts anywhere. Pure and offline.

const EBAY_TITLE_MAX = 80;
const AMAZON_TITLE_MAX = 200;
const SEARCH_TERMS_MAX_BYTES = 250;
const SPAM = ["free shipping", "wow", "look", "l@@k", "!!!", "best price", "must see", "rare!!"];
const CONDITION_WORDS = {
  new: "Brand New", new_other: "New (Other)", open_box: "Like New / Open Box", like_new: "Like New / Open Box",
  very_good: "Very Good (Pre-owned)", good: "Good (Pre-owned)", used: "Good (Pre-owned)", parts: "For Parts / Repair",
};
const CONDITION_SHORT = { "Brand New": "New", "New (Other)": "New Other", "Like New / Open Box": "Open Box", "Very Good (Pre-owned)": "Very Good", "Good (Pre-owned)": "Used", "For Parts / Repair": "For Parts" };

const clean = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
const esc = (s) => clean(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const bytes = (s) => Buffer.byteLength(s, "utf8");

function conditionLabel(c) {
  const k = clean(c).toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, "");
  return CONDITION_WORDS[k] || (Object.values(CONDITION_WORDS).includes(clean(c)) ? clean(c) : "Good (Pre-owned)");
}

// Cassini-style: Brand, Model, key words, size/colour, condition. Fills left to right and stops before 80 characters.
function ebayTitle(f) {
  const cond = CONDITION_SHORT[conditionLabel(f.condition)];
  const parts = [f.brand, f.model, f.title, f.keySpec, f.color, f.size, cond].map(clean).filter(Boolean);
  const have = new Set(), out = [];
  for (const raw of parts) {
    const words = raw.split(" ").filter((w) => !have.has(w.toLowerCase()));     // never repeat a word
    if (!words.length) continue;
    let add = "";
    for (const w of words) {
      const next = [...out, add ? add + " " + w : w].join(" ");
      if (next.length > EBAY_TITLE_MAX) break;                                      // whole words only
      add = add ? add + " " + w : w;
    }
    if (!add) break;
    out.push(add);
    add.split(" ").forEach((w) => have.add(w.toLowerCase()));
    if (add.split(" ").length < words.length) break;                                 // part was cut: title is full
  }
  return out.join(" ").slice(0, EBAY_TITLE_MAX).trim();
}

function descriptionHtml(f, condition) {
  const feats = (f.features || []).map(clean).filter(Boolean);
  const specs = Object.entries(f.itemSpecifics || {}).filter(([, v]) => clean(v));
  const li = (a) => a.map((x) => `<li>${esc(x)}</li>`).join("");
  const sec = (h, body) => `<h3>${h}</h3>${body}`;
  return [
    sec("Item Overview", `<p>${esc(f.overview || [f.brand, f.model, f.title].map(clean).filter(Boolean).join(" "))}</p>`),
    (feats.length || specs.length) ? sec("Key Features &amp; Specs", `<ul>${li(feats)}${specs.map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join("")}</ul>`) : "",
    sec("Condition &amp; Cosmetic Details", `<p>${esc(condition)}.${f.flaws && f.flaws.length ? " Please note: " + esc(f.flaws.join("; ")) + "." : ""}${f.conditionNotes ? " " + esc(f.conditionNotes) : ""}</p>`),
    sec("Included Items", `<p>${esc(f.included || "Item as shown in the photos.")}</p>`),
    sec("Shipping &amp; Handling", `<p>${esc(f.shippingNote || "Ships within 1 business day of payment, carefully packed.")}</p>`),
  ].filter(Boolean).join("");
}

function backendTerms(f, title) {
  const used = new Set(title.toLowerCase().split(/\W+/));
  const words = [f.brand, f.model, ...(f.keywords || []), ...(f.features || [])].map(clean).join(" ").toLowerCase().split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !used.has(w));
  let out = "";
  for (const w of [...new Set(words)]) {
    const next = out ? out + " " + w : w;
    if (bytes(next) > SEARCH_TERMS_MAX_BYTES) break;
    out = next;
  }
  return out;
}

// facts: { title, brand, model, condition, color, size, keySpec, features[], itemSpecifics{}, flaws[], included, keywords[], price, ... }
function draftListing(facts = {}) {
  const f = facts || {};
  const condition = conditionLabel(f.condition);
  const title = ebayTitle(f);
  const feats = (f.features || []).map(clean).filter(Boolean);
  const amazonTitle = [f.brand, f.model || f.title, f.keySpec, f.color, f.size].map(clean).filter(Boolean).join(" ").slice(0, AMAZON_TITLE_MAX);
  const bullets = feats.slice(0, 5);
  const specifics = Object.assign({}, f.brand ? { Brand: clean(f.brand) } : {}, f.model ? { Model: clean(f.model) } : {},
    f.color ? { Color: clean(f.color) } : {}, f.size ? { Size: clean(f.size) } : {}, f.itemSpecifics || {});
  return {
    provenance: "drafted_from_seller_facts",
    ebay: { title, brand: clean(f.brand), model: clean(f.model), condition, category: clean(f.category), itemSpecifics: specifics,
            descriptionHtml: descriptionHtml(f, condition) },
    amazon: { title: amazonTitle, brand: clean(f.brand), bulletPoints: bullets, backendSearchTerms: backendTerms(f, amazonTitle),
              needsMoreBullets: bullets.length < 5 },
  };
}

function checkListing(l = {}) {
  const checks = [];
  const add = (id, ok, message) => checks.push({ id, status: ok ? "PASS" : "FAIL", message });
  const e = l.ebay || {}, a = l.amazon || {};
  add("ebay_title_present", clean(e.title).length > 0, "eBay title is present");
  add("ebay_title_length", clean(e.title).length <= EBAY_TITLE_MAX, `eBay title is ${clean(e.title).length} of ${EBAY_TITLE_MAX} characters`);
  const spam = SPAM.filter((w) => clean(e.title).toLowerCase().includes(w));
  add("ebay_title_spam", !spam.length, spam.length ? `Spammy words in the eBay title: ${spam.join(", ")}` : "No spammy words in the eBay title");
  add("ebay_description", clean(e.descriptionHtml).length >= 40, "eBay description has real content");
  if (a && (a.title || a.bulletPoints)) {
    add("amazon_title_length", clean(a.title).length > 0 && clean(a.title).length <= AMAZON_TITLE_MAX, `Amazon title is ${clean(a.title).length} of ${AMAZON_TITLE_MAX} characters`);
    add("amazon_bullets", Array.isArray(a.bulletPoints) && a.bulletPoints.length === 5, `Amazon needs exactly 5 bullet points (has ${(a.bulletPoints || []).length})`);
    add("amazon_search_terms", bytes(clean(a.backendSearchTerms)) <= SEARCH_TERMS_MAX_BYTES, `Backend search terms are ${bytes(clean(a.backendSearchTerms))} of ${SEARCH_TERMS_MAX_BYTES} bytes`);
  }
  return { ok: checks.every((c) => c.status === "PASS"), checks };
}

// The same instructions Listofa sends its model. Use with BossListers' existing AI step; ask for JSON.
function buildListingPrompt({ notes, itemTitle } = {}) {
  return `You are an elite eBay power seller, Amazon FBA analyst and listing optimizer (Cassini SEO standards).
Analyze this item${notes ? ` with seller notes: "${clean(notes)}"` : ""}${itemTitle ? ` for item: "${clean(itemTitle)}"` : ""}.
Return one JSON object with these EXACT keys. Use only what the photos and notes support; if something is unknown, say "unknown" and never invent a model number, ASIN or sales figure.
1. title: strictly under ${EBAY_TITLE_MAX} characters, Cassini-optimized: Brand, Model/Style, Key Spec, Color/Size, Condition keyword. No all-caps or spammy punctuation.
2. brand  3. model  4. category (eBay category path)
5. condition: one of "Brand New", "New (Other)", "Like New / Open Box", "Very Good (Pre-owned)", "Good (Pre-owned)", "For Parts / Repair"
6. itemSpecifics: object of key-value pairs
7. descriptionHtml: clean HTML with bold subheaders "Item Overview", "Key Features & Specs", "Condition & Cosmetic Details", "Included Items", "Shipping & Handling". Concise, buyer-friendly, no robotic fluff.
8. flawAndInspection: flawsDetected[], returnRiskLevel (Low/Medium/High), authenticityNotes, suggestedDisclaimer (to prevent "Item Not As Described" returns)
9. shippingOptimization: estimatedWeightOz, packageDimensions, recommendedCarrier, estimatedShippingCost
10. amazonListing: title (under ${AMAZON_TITLE_MAX} characters), brand, category, bulletPoints (exactly 5), backendSearchTerms (space-separated, under ${SEARCH_TERMS_MAX_BYTES} bytes), prepRequired, ungateRecommendation
Price comps are NOT your job here: pricing comes from real sold prices the seller supplies.`;
}

module.exports = { draftListing, checkListing, buildListingPrompt, ebayTitle, conditionLabel, EBAY_TITLE_MAX, AMAZON_TITLE_MAX, SEARCH_TERMS_MAX_BYTES };
