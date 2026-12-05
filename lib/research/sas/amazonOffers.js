// lib/research/sas/amazonOffers.js
// Amazon's public "All offers" list for one ASIN (the same panel a shopper opens with "Other sellers on Amazon"): every NEW offer,
// who sells it, and whether Amazon fulfils it (FBA) or the seller ships it (FBM). Offers with Amazon as the seller are flagged:
// that is the biggest warning on the page.
const { textOf } = require("./text");
const { AMAZON_SELLER_RE } = require("./amazonPage");

function chunkAfter(block, id) {
  const re = new RegExp(`id="${id}"`, "i");
  const m = re.exec(block);
  if (!m) return "";
  const rest = block.slice(m.index);
  const next = rest.slice(10).search(/id="aod-offer-(?:price|shipsFrom|soldBy|heading|[a-z]+)"/i);
  return next > 0 ? rest.slice(0, next + 10) : rest.slice(0, 3000);
}

function valueAfterLabel(chunk, label) {
  const t = textOf(chunk);
  const i = t.toLowerCase().indexOf(label.toLowerCase());
  const v = (i >= 0 ? t.slice(i + label.length) : t).trim();
  return v.replace(/\s*\(\s*[\d,]+\s+ratings?\s*\).*$/i, "").replace(/\s+\d+%\s+positive.*$/i, "").replace(/^[:\s]+/, "").trim() || null;
}

function classify(shipsFrom, soldBy) {
  if (soldBy && AMAZON_SELLER_RE.test(soldBy.trim())) return "AMAZON";
  if (shipsFrom && /^amazon/i.test(shipsFrom.trim())) return "FBA";
  if (soldBy || shipsFrom) return "FBM";
  return null;
}

function parseOffers(html) {
  const h = String(html || "");
  if (!h.trim()) return { ok: false, reason: "empty offers panel" };
  const marks = [];
  const re = /id="(aod-pinned-offer|aod-offer)"/gi;
  let m;
  while ((m = re.exec(h))) marks.push({ id: m[1].toLowerCase(), at: m.index });
  if (!marks.length) return { ok: false, reason: "no offers on the panel" };
  const offers = [];
  for (let i = 0; i < marks.length; i++) {
    const block = h.slice(marks[i].at, i + 1 < marks.length ? marks[i + 1].at : marks[i].at + 20000);
    const condition = textOf((/id="aod-offer-heading"[^>]*>([\s\S]*?)<\/(?:div|h5)>/i.exec(block) || [])[1] || "") || null;
    const priceM = /<span class="a-offscreen">\s*\$([\d,]+(?:\.\d{1,2})?)/i.exec(block);
    const price = priceM ? Number(priceM[1].replace(/,/g, "")) : null;
    const shipsFrom = valueAfterLabel(chunkAfter(block, "aod-offer-shipsFrom"), "Ships from");
    const soldBy = valueAfterLabel(chunkAfter(block, "aod-offer-soldBy"), "Sold by");
    offers.push({
      price, condition,
      isNew: condition ? /^new/i.test(condition) : true,
      shipsFrom, soldBy,
      fulfillment: classify(shipsFrom, soldBy),
      buyBox: marks[i].id === "aod-pinned-offer",
    });
  }
  const news = offers.filter((o) => o.isNew);
  const totalClaim = (/id="aod-total-offer-count"[^>]*value="(\d+)"/i.exec(h) || /value="(\d+)"[^>]*id="aod-total-offer-count"/i.exec(h) || [])[1];
  const counts = {
    newOffers: news.length,
    fba: news.filter((o) => o.fulfillment === "FBA").length,
    fbm: news.filter((o) => o.fulfillment === "FBM").length,
    amazon: news.filter((o) => o.fulfillment === "AMAZON").length,
    unknown: news.filter((o) => !o.fulfillment).length,
  };
  return {
    ok: true, offers, counts,
    totalOffers: totalClaim ? Number(totalClaim) : null,
    // The panel loads about ten offers per page. If the page says there are more than we read, the counts are a floor.
    complete: totalClaim ? Number(totalClaim) <= offers.length : offers.length < 10,
    lowestNew: news.reduce((lo, o) => (o.price != null && (lo == null || o.price < lo) ? o.price : lo), null),
  };
}

module.exports = { parseOffers, classify };
