// lib/research/amazonBestsellers.js
// Amazon Best Sellers / New Releases pages (public). Same page and the same CSS hooks Josh's idea_finder and
// storyforge scanner already read. Rank on a Best Sellers page is Amazon's own sales ranking for that category right now:
// that is the demand evidence. Price is the Amazon price shown on the page.
const { fetchPageRetry } = require("./http");

const BASE = "https://www.amazon.com";

// Categories that suit a small reseller. slug = the Best Sellers path.
const CATEGORIES = {
  "toys-and-games": { label: "Toys & Games", path: "/Best-Sellers-Toys-Games/zgbs/toys-and-games" },
  "tools": { label: "Tools & Home Improvement", path: "/Best-Sellers-Tools-Home-Improvement/zgbs/hi" },
  "home-kitchen": { label: "Home & Kitchen", path: "/Best-Sellers-Home-Kitchen/zgbs/home-garden" },
  "sports": { label: "Sports & Outdoors", path: "/Best-Sellers-Sports-Outdoors/zgbs/sporting-goods" },
  "pet": { label: "Pet Supplies", path: "/Best-Sellers-Pet-Supplies/zgbs/pet-supplies" },
  "beauty": { label: "Beauty & Personal Care", path: "/Best-Sellers-Beauty-Personal-Care/zgbs/beauty" },
  "electronics": { label: "Electronics", path: "/Best-Sellers-Electronics/zgbs/electronics" },
  "automotive": { label: "Automotive", path: "/Best-Sellers-Automotive/zgbs/automotive" },
  "office": { label: "Office Products", path: "/Best-Sellers-Office-Products/zgbs/office-products" },
  "patio": { label: "Patio, Lawn & Garden", path: "/Best-Sellers-Patio-Lawn-Garden/zgbs/lawn-garden" },
  "arts-crafts": { label: "Arts, Crafts & Sewing", path: "/Best-Sellers-Arts-Crafts-Sewing/zgbs/arts-crafts" },
  "baby": { label: "Baby", path: "/Best-Sellers-Baby/zgbs/baby-products" },
};

const decode = (s) => String(s || "")
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
  .replace(/\s+/g, " ").trim();

// The grid is one <div id="p13n-asin-index-N" ...> card per product. Split on that marker and read each card.
function parseBestsellers(html, { kind = "bestsellers", category = "" } = {}) {
  const text = String(html || "");
  const marks = [];
  const re = /id="p13n-asin-index-(\d+)"/g;
  let m;
  while ((m = re.exec(text))) marks.push({ idx: Number(m[1]), at: m.index });
  const items = [];
  for (let i = 0; i < marks.length; i++) {
    const card = text.slice(marks[i].at, i + 1 < marks.length ? marks[i + 1].at : marks[i].at + 12000);
    const asin = (card.match(/data-asin="([A-Z0-9]{10})"/) || card.match(/\/dp\/([A-Z0-9]{10})/) || [])[1];
    if (!asin) continue;
    const rankTxt = (card.match(/class="zg-bdg-text">#?(\d+)</) || [])[1];
    const title = decode((card.match(/line-clamp-\d[^"]*">([^<]{3,400})</) || card.match(/<img alt="([^"]{3,400})"/) || [])[1]);
    const priceTxt = (card.match(/p13n-sc-price[^"]*">\s*\$([\d,]+\.\d{2})/) || card.match(/a-color-price[^>]*>\s*(?:<[^>]+>)*\$([\d,]+\.\d{2})/) || [])[1];
    const ratingTxt = (card.match(/aria-label="([\d.]+) out of 5 stars, ([\d,]+) ratings?"/) || []);
    if (!title) continue;
    items.push({
      asin,
      rank: rankTxt ? Number(rankTxt) : marks[i].idx + 1,
      title,
      price: priceTxt ? Number(priceTxt.replace(/,/g, "")) : null,
      rating: ratingTxt[1] ? Number(ratingTxt[1]) : null,
      reviews: ratingTxt[2] ? Number(ratingTxt[2].replace(/,/g, "")) : null,
      image: (card.match(/<img[^>]+src="(https:[^"]+)"/) || [])[1] || null,
      url: `${BASE}/dp/${asin}`,
      kind, category,
    });
  }
  return items;
}

async function fetchCategory(slug, { kind = "bestsellers", pages = 1, fetchImpl, pauseMs = 3000, retryPauseMs = 5000 } = {}) {
  const cat = CATEGORIES[slug];
  if (!cat) return { ok: false, reason: `unknown category ${slug}`, items: [] };
  const base = kind === "new" ? cat.path.replace(/^\/Best-Sellers-[^/]+\/zgbs\//, "/gp/new-releases/") : cat.path;
  const items = [];
  const notes = [];
  for (let pg = 1; pg <= pages; pg++) {
    const url = `${BASE}${base}${pg > 1 ? `?pg=${pg}` : ""}`;
    const page = await fetchPageRetry(url, { fetchImpl }, { tries: 2, pauseMs: retryPauseMs });
    if (!page.ok) { notes.push(`page ${pg}: ${page.reason}`); break; }
    const got = parseBestsellers(page.text, { kind, category: slug });
    if (!got.length) { notes.push(`page ${pg}: no products found on the page`); break; }
    items.push(...got.map((it) => ({ ...it, sourceUrl: url, rank: it.rank + (pg - 1) * 50 })));
    if (pg < pages && pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
  }
  return { ok: items.length > 0, items, reason: items.length ? null : notes.join("; ") || "no products", notes };
}

module.exports = { CATEGORIES, parseBestsellers, fetchCategory };
