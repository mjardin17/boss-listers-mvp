"use strict";

const { XMLParser } = require("fast-xml-parser");
const xmlParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false, trimValues: true, processEntities: true });
const MONEY = /\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/g;
const GIFT_TERM = /\b(?:e\s*[-]?\s*gift\s*cards?|gift\s*cards?)\b/i;
const SELLERS = ["Costco.com", "Newegg", "egifter", "GiftCards.com", "Amazon", "Target", "Walmart", "Best Buy", "Kroger", "Staples"];
const BRANDS = ["Tractor Supply Company", "Sony PlayStation Store", "PlayStation Store", "Hotels.com", "Duluth Trading", "Lowe's", "Lowes", "Home Depot", "Best Buy", "Stop&Shop", "Amtrak", "Walmart", "Target", "Amazon", "eBay"];

function decodeEntities(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => { const code = Number(n); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""; })
    .replace(/&#x([\da-f]+);/gi, (_, n) => { const code = parseInt(n, 16); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""; });
}
function plainText(value, max = 500) {
  if (value == null) return "";
  const input = typeof value === "object" ? value["#text"] ?? value["__cdata"] ?? "" : value;
  return decodeEntities(String(input)).replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function safeHttpUrl(value, base) {
  let raw = plainText(value, 2048);
  if (!raw) return null;
  try {
    const url = new URL(raw, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    return url.toString().slice(0, 2048);
  } catch { return null; }
}
function itemUrl(item, feedUrl) {
  const link = item?.link;
  const raw = Array.isArray(link) ? (link.find((x) => x?.["@_rel"] === "alternate") || link[0]) : link;
  return safeHttpUrl(raw?.["@_href"] || raw || item?.guid?.["#text"] || item?.guid || item?.id, feedUrl);
}
function asItems(parsed) {
  const channel = parsed?.rss?.channel || parsed?.channel || parsed?.feed || {};
  const list = channel.item || channel.entry || parsed?.item || parsed?.entry || [];
  return (Array.isArray(list) ? list : list ? [list] : []).slice(0, 500);
}
function amount(value) { const n = Number(String(value).replace(/,/g, "")); return Number.isFinite(n) && n >= 0 && n <= 1000000 ? Math.round(n * 100) / 100 : null; }
function extractSeller(text) {
  const explicit = text.match(/\b(?:at|from)\s+([A-Z][A-Za-z0-9.'& -]{1,40}?)(?=\s*(?:\||\(|,|$))/i);
  if (explicit) return explicit[1].trim().replace(/[.,]+$/, "").slice(0, 60);
  const match = SELLERS.find((seller) => new RegExp(seller.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(text));
  return match || null;
}
function extractBrand(text) {
  for (const brand of BRANDS) if (new RegExp(brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(text)) return brand;
  const cleaned = text.replace(MONEY, " ").replace(/\b(?:gift cards?|e\s*[-]?\s*gift cards?|email delivery|digital delivery|off|discount|save|deal|promo|code|at|from|buy|bonus|cash back|cashback|points|\d+%|\d+\+?%?)\b/gi, " ").replace(/[|,:+()[\]-]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 90) : null;
}
function parsedDate(value) {
  const text = plainText(value, 100);
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
function expiryFrom(text) {
  const m = text.match(/\b(?:expires?|expiration|valid through|offer ends?|ends)\s*(?:on|by|:)?\s*((?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+20\d{2}|\d{1,2}[/-]\d{1,2}[/-]20\d{2}|20\d{2}-\d{2}-\d{2})/i);
  return m ? parsedDate(m[1]) : null;
}
function promoCode(text) {
  const m = text.match(/\b(?:promo(?:tion)?\s*code|coupon\s*code|code)\s*[:#-]?\s*([A-Z0-9][A-Z0-9_-]{2,19})\b/i);
  return m ? m[1].toUpperCase() : null;
}
function parseAmounts(text) {
  const values = [];
  let match;
  MONEY.lastIndex = 0;
  while ((match = MONEY.exec(text)) !== null) values.push({ value: amount(match[1]), index: match.index, end: MONEY.lastIndex, token: match[0] });
  return values.filter((row) => row.value != null);
}
function classify(title, description) {
  const all = `${title} ${description}`;
  if (/\b(?:cash\s*back|cashback|rewards?\s+points?|points\s+back|bonus\s+points?)\b/i.test(all)) return "points-cashback";
  if (/\b(?:get|earn|receive|includes?)\s+(?:an?\s+)?(?:extra\s+)?(?:bonus|free|additional)\b/i.test(all) || /\b\d+(?:\.\d+)?%\s+(?:bonus|back\s+as\s+a\s+gift\s+card)/i.test(all) || /\bget\s+\d+(?:\.\d+)?%\s+(?:any\s+)?\$?\d+/i.test(all)) return "bonus-card";
  if (/\b(?:limit|limited|limiting|restriction|restrictions|scam|settlement|lawsuit)\b/i.test(title) && /\b(?:limit|limiting|restriction|scam|settlement|lawsuit)\b/i.test(title)) return "not-a-deal";
  if (!GIFT_TERM.test(all)) return "not-a-deal";
  if (/\b(?:%\s*off|percent\s+off|\d+\s*%\s*off)\b/i.test(all) || /\b(?:gift\s*card|e\s*[-]?\s*gift\s*card)/i.test(title)) return "money-off";
  return "check-post";
}
function parseDeal(item, { feedId, feedUrl, now = Date.now() } = {}) {
  const title = plainText(item?.title, 350);
  const description = plainText(item?.description || item?.summary || item?.["content:encoded"] || item?.content, 1600);
  const type = classify(title, description);
  if (type === "not-a-deal" || !title) return null;
  const allText = `${title} ${description}`;
  const amounts = parseAmounts(title);
  const isBonus = type === "bonus-card";
  const isSpendThresholdPromo = /\b(?:any|purchase|spend|order)\b/i.test(title) && /\$\s*\d[\d,]*(?:\.\d{1,2})?\s*\+/i.test(title);
  let faceValues = [];
  if (!isBonus && !isSpendThresholdPromo) {
    const giftMarkers = [...title.matchAll(/\b(?:e\s*[-]?\s*gift\s*card|gift\s*card)\b/gi)];
    for (const marker of giftMarkers) {
      const preceding = amounts.filter((row) => row.end <= marker.index && marker.index - row.end <= 45);
      const nearest = preceding.at(-1);
      if (nearest && !faceValues.some((row) => row.index === nearest.index)) faceValues.push(nearest);
    }
  }
  const faceValue = faceValues.length ? Math.round(faceValues.reduce((sum, row) => sum + row.value, 0) * 100) / 100 : null;
  const nonFace = amounts.filter((row) => !faceValues.includes(row));
  let price = null;
  if (nonFace.length) {
    const explicitlyPaid = nonFace.filter((row) => {
      const before = title.slice(Math.max(0, row.index - 18), row.index);
      const after = title.slice(row.end, row.end + 25);
      return /(?:-|for|costs?|pay|price|\bat\s*)\s*$/i.test(before) || /^\s*(?:at\s+)?(?:costco|newegg|egifter)/i.test(after);
    });
    const beforeFace = faceValues.length ? nonFace.filter((row) => row.index < Math.min(...faceValues.map((face) => face.index))) : [];
    price = (explicitlyPaid.at(-1) || beforeFace.at(-1) || nonFace.at(-1)).value;
  }
  const percentMatches = [...allText.matchAll(/(\d{1,2}(?:\.\d{1,2})?)\s*%\s*(?:off|discount|back|bonus)?/gi)].map((m) => Number(m[1])).filter((v) => v > 0 && v <= 100);
  const explicitOff = [...allText.matchAll(/(\d{1,2}(?:\.\d{1,2})?)\s*%\s*off/gi)].map((m) => Number(m[1])).filter((v) => v > 0 && v <= 100);
  const tierPairs = [...allText.matchAll(/(\d{1,2}(?:\.\d{1,2})?)\s*%\s*off\s*\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)(?:\s*\+)?/gi)].map((m) => ({ percent: Number(m[1]), amount: amount(m[2]) })).filter((row) => row.percent > 0 && row.percent <= 100 && row.amount != null);
  const minimums = [...allText.matchAll(/(?:any|minimum(?:\s+spend)?|spend\s+at\s+least|purchase\s+of)\s*\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)\s*\+?/gi)].map((m) => amount(m[1])).filter((v) => v != null);
  const minSpend = tierPairs.length ? tierPairs.sort((a, b) => b.percent - a.percent)[0].amount : minimums[0] ?? null;
  const calculatedPercent = faceValue != null && price != null && faceValue > 0 && price <= faceValue ? Math.round(((faceValue - price) / faceValue) * 10000) / 100 : null;
  const discountPercent = isBonus ? null : calculatedPercent ?? (explicitOff.length ? Math.max(...explicitOff) : null);
  const moneyOff = faceValue != null && price != null && price <= faceValue ? Math.round((faceValue - price) * 100) / 100 : null;
  const postedAt = parsedDate(item?.pubDate || item?.published || item?.updated || item?.date);
  const expiresAt = expiryFrom(allText);
  const ageDays = postedAt ? Math.max(0, Math.floor((now - Date.parse(postedAt)) / 86400000)) : null;
  const expired = Boolean(expiresAt && Date.parse(expiresAt) < now);
  const older = expired || ageDays != null && ageDays > 14;
  const url = itemUrl(item, feedUrl);
  const seller = extractSeller(title);
  const hasClearNumbers = faceValue != null && price != null || discountPercent != null && minSpend != null || isBonus && percentMatches.length > 0 && minSpend != null;
  const needsPostCheck = !hasClearNumbers;
  const deal = {
    id: `${feedId}:${url || title}`.slice(0, 300), feedId, title, brand: extractBrand(title), seller,
    type: type === "check-post" ? "money-off" : type,
    faceValue: isBonus || isSpendThresholdPromo ? null : faceValue,
    price: isBonus || isSpendThresholdPromo ? null : price,
    moneyOff: isBonus ? null : moneyOff,
    discountPercent,
    bonusPercent: isBonus && percentMatches.length ? Math.max(...percentMatches) : null,
    minSpend: isBonus && minSpend == null ? minimums.length ? Math.min(...minimums) : null : minSpend,
    promoCode: promoCode(allText), postedAt, ageDays, expiresAt, expired, older,
    url, needsPostCheck, feedId,
  };
  if (deal.type === "money-off" && !deal.discountPercent && deal.moneyOff == null) deal.needsPostCheck = true;
  return deal;
}
function parseFeed(xml, { feedId, feedUrl, now = Date.now() } = {}) {
  let parsed;
  try { parsed = xmlParser.parse(String(xml || "")); } catch { return []; }
  return asItems(parsed).map((item) => parseDeal(item, { feedId, feedUrl, now })).filter(Boolean);
}

module.exports = { plainText, safeHttpUrl, parseDeal, parseFeed, classify, extractBrand, extractSeller, expiryFrom, promoCode };
