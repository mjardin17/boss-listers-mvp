// lib/research/sas/amazonSearch.js
// Amazon search results page (https://www.amazon.com/s?k=...): the list of matching products. Used for a product name or a barcode.
// Sponsored rows are dropped: they are ads, not the best match.
const { textOf, decode } = require("./text");

function parseSearch(html, { limit = 8 } = {}) {
  const h = String(html || "");
  const marks = [];
  const re = /<div[^>]+data-component-type="s-search-result"[^>]*>/gi;
  let m;
  while ((m = re.exec(h))) marks.push({ at: m.index, tag: m[0] });
  const items = [];
  for (let i = 0; i < marks.length; i++) {
    const card = h.slice(marks[i].at, i + 1 < marks.length ? marks[i + 1].at : marks[i].at + 25000);
    const asin = (/data-asin="([A-Z0-9]{10})"/.exec(marks[i].tag) || [])[1];
    if (!asin) continue;
    const sponsored = /puis-sponsored-label|s-sponsored-label|aria-label="Sponsored"|>\s*Sponsored\s*</i.test(card);
    const h2 = /<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(card);
    const title = textOf(h2 ? h2[1] : "") || decode((/aria-label="([^"]{5,300})"/.exec(h2 ? h2[0] : "") || [])[1] || "");
    if (!title) continue;
    const price = (/<span class="a-price"[^>]*>\s*<span class="a-offscreen">\s*\$([\d,]+(?:\.\d{1,2})?)/i.exec(card) || [])[1];
    const rating = (/(\d(?:\.\d)?) out of 5 stars/i.exec(card) || [])[1];
    const reviews = (/aria-label="([\d,]+)\s*(?:ratings?)?"[^>]*>\s*<span[^>]*>\s*\(?[\d.,KkMm]+\)?/i.exec(card) || /([\d,]+)\s+ratings?/i.exec(textOf(card)) || [])[1];
    const bought = (/([\d][\d,.]*)\s*([KkMm])?\+?\s+bought in past month/i.exec(textOf(card)) || []);
    items.push({
      asin, title, sponsored,
      price: price ? Number(price.replace(/,/g, "")) : null,
      rating: rating ? Number(rating) : null,
      reviews: reviews ? Number(String(reviews).replace(/,/g, "")) : null,
      boughtPastMonth: bought[1] ? Math.round(Number(bought[1].replace(/,/g, "")) * (bought[2] ? (/m/i.test(bought[2]) ? 1e6 : 1e3) : 1)) : null,
      image: (/<img[^>]+class="s-image"[^>]+src="(https:[^"]+)"/i.exec(card) || [])[1] || null,
      url: `https://www.amazon.com/dp/${asin}`,
    });
  }
  const organic = items.filter((x) => !x.sponsored);
  return { ok: organic.length > 0, items: organic.slice(0, limit), sponsoredSkipped: items.length - organic.length };
}

module.exports = { parseSearch };
