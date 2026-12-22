"use strict";

const { XMLParser } = require("fast-xml-parser");
const xmlParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false, trimValues: true, processEntities: true });
const MONEY = /\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/g;
const GIFT_TERM = /\b(?:e\s*[-]?\s*gift\s*cards?|gift\s*cards?)\b/i;
const SELLERS = ["Costco.com", "Newegg", "egifter", "GiftCards.com", "Amazon", "Target", "Walmart", "Best Buy", "Kroger", "Staples", "Office Depot", "Dollar General"];
const BRANDS = ["Tractor Supply Company", "Sony PlayStation Store", "PlayStation Store", "Hotels.com", "Duluth Trading", "Albertsons Companies", "Office Depot", "OfficeMax", "Dollar General", "inKind", "Lowe's", "Lowes", "Home Depot", "Best Buy", "Stop&Shop", "Amtrak", "Instacart", "DoorDash", "GameStop", "Starbucks", "Visa", "Lidl", "Walmart", "Target", "Amazon", "eBay"];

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
  const raw = plainText(value, 2048).trim();
  if (!raw) return null;
  try {
    const url = new URL(raw, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    // Keep absolute publisher URLs byte-for-byte so referral codes and query strings survive.
    return /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : url.toString().slice(0, 2048);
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
// Publishers type curly apostrophes; matching uses straight ones, and the posted title is shown untouched.
function straightQuotes(text) { return String(text || "").replace(/[\u2018\u2019]/g, "'"); }
function extractSeller(text) {
  const prefix = text.match(/^\s*(?:\[[^\]]*\]\s*)?([A-Z][A-Za-z0-9.'&/ -]{1,30}):\s/);
  if (prefix) return prefix[1].replace(/\s*(?:visa\s+)?gift\s*cards?\b.*$/i, "").trim() || null;
  const explicit = text.match(/\b(?:at|from)\s+(?!(?:Over|Up|Select|Any|More|Participating)\b)([A-Z][A-Za-z0-9.'& -]{1,40}?)(?=\s*(?:\||\(|,|$))/);
  if (explicit) return explicit[1].trim().replace(/[.,]+$/, "").slice(0, 60);
  const match = SELLERS.find((seller) => new RegExp(seller.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(text));
  return match || null;
}
function extractBrand(text) {
  // "Dollar General Gift Card Sale: 20% Off DoorDash, GameStop & More": the first name is the shop, not the card.
  if (/^\s*[A-Z][A-Za-z0-9.'& -]{1,30}\s+gift\s*cards?\s+sale\b.*(?:,|&|\bmore\b)/i.test(text)) return null;
  const matches = BRANDS.map((brand) => ({ brand, index: text.search(new RegExp(brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")) })).filter((row) => row.index >= 0).sort((a, b) => a.index - b.index);
  const primary = matches.find((row) => row.brand !== "Amazon" || !/^\s*(?:\[(?:oos|sold\s*out)\]\s*)?Amazon\s*:/i.test(text));
  if (primary) return primary.brand;
  const cleaned = text.replace(MONEY, " ").replace(/\b(?:gift cards?|e\s*[-]?\s*gift cards?|email delivery|digital delivery|off|discount|save|deal|promo|code|at|from|buy|bonus|cash back|cashback|points|\d+%|\d+\+?%?)\b/gi, " ").replace(/[|,:+()[\]-]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 90) : null;
}
function parsedDate(value) {
  const text = plainText(value, 100);
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
const DAY_MS = 24 * 60 * 60 * 1000;
// A deal that "ends Dec 19" is still good on Dec 19, so the expiry is the end of that day.
function endOfDay(iso) { return iso ? new Date(Date.parse(iso) + DAY_MS - 1000).toISOString() : null; }
function expiryFrom(text, postedAt = null) {
  if (postedAt && /\btoday\s+only\b/i.test(text)) { const day = new Date(postedAt); day.setHours(23, 59, 59, 0); return day.toISOString(); }
  let match = text.match(/\b(?:expires?|expiration|valid through|offer ends?|ends)\s*(?:on|by|:)?\s*((?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+20\d{2}|\d{1,2}[/-]\d{1,2}[/-]20\d{2}|20\d{2}-\d{2}-\d{2})/i);
  if (match) return endOfDay(parsedDate(match[1]));
  match = text.match(/\b(?:\(|\b)(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})\s*[-–]\s*(\d{1,2})(?:\)|\b)/i);
  if (!match) return null;
  const year = postedAt ? new Date(postedAt).getUTCFullYear() : new Date().getUTCFullYear();
  return endOfDay(parsedDate(`${match[1]} ${match[3]}, ${year}`));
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
function isGiftCardOffer(title, description) {
  if (!GIFT_TERM.test(title)) return false;
  if (/\bno\s+(?:purchase\s+)?fee\b|\bfee\s+waived\b/i.test(title)) return false;
  const relevant = /\b(?:gift\s*card|e\s*[-]?\s*gift\s*card)s?\b/i.test(title);
  if (!relevant) return false;
  // "$90: Lowe's $100 Gift Card at Newegg" names the price first, then the card.
  if (/^\s*\$\s*\d[\d,.]*\s*[:,].{0,60}\$\s*\d[\d,.]*\s.{0,20}gift\s*card/i.test(title)) return true;
  // An incidental free card bundled with a non-card product is not a gift-card deal.
  const cardIsHeadlineOffer = /(?:e\s*[-]?\s*)?gift\s*cards?\s+sale|sale\b.{0,50}(?:e\s*[-]?\s*)?gift\s*cards?|buy\b.{0,120}(?:e\s*[-]?\s*)?gift\s*cards?|(?:e\s*[-]?\s*)?gift\s*cards?.{0,90}(?:save|off|discount|deal|just\s+\$|for\s+\$|cash\s*back|cashback|amex\s+offer)|(?:save|off|discount)\b.{0,60}(?:e\s*[-]?\s*)?gift\s*cards?|get\s+\$\s*\d[\d,.]*\s+back\b.{0,70}(?:e\s*[-]?\s*)?gift\s*cards?/i.test(title);
  if (cardIsHeadlineOffer) return true;
  // A card-focused post body can establish a sale when the headline says only "gift card deal".
  return /\b(?:buy|save|discount|\d+\s*%\s*off|cash\s*back|cashback|bonus|gift\s*card\s+sale)\b/i.test(description) && !/\b(?:glasses|phone|laptop|tablet|console|shipped)\b/i.test(title);
}
function classify(title, description) {
  if (!isGiftCardOffer(title, description)) return "not-a-deal";
  const all = `${title} ${description}`;
  if (/\b(?:cash\s*back|cashback|rewards?\s+points?|points\s+back|bonus\s+points?)\b|\bget\s+\$\s*\d[\d,.]*\s+back\b.{0,50}\b(?:amex|card\s+offer)\b/i.test(all)) return "points-cashback";
  if (/\bget\s+\$\s*\d[\d,.]*\s+in\s+(?:grocery\s+)?savings\b/i.test(all) || /\b(?:get|earn|receive|includes?)\s+(?:an?\s+)?(?:extra\s+)?(?:bonus|free|additional)\b/i.test(all) || /\b\d+(?:\.\d+)?%\s+(?:bonus|back\s+as\s+a\s+gift\s+card)/i.test(all) || /\bget\s+\d+(?:\.\d+)?%\s+(?:any\s+)?\$?\d+/i.test(all)) return "bonus-card";
  return "money-off";
}
function parseDeal(item, { feedId, feedUrl, sourceName, now = Date.now() } = {}) {
  const postedTitle = plainText(item?.title, 500);
  const title = straightQuotes(postedTitle);
  const description = straightQuotes(plainText(item?.description || item?.summary || item?.["content:encoded"] || item?.content, 6000));
  const type = classify(title, description);
  if (type === "not-a-deal" || !title) return null;
  const allText = `${title} ${description}`;
  const amounts = parseAmounts(title);
  const isBonus = type === "bonus-card";
  const soldOut = /^\s*\[(?:oos|sold\s*out|out\s+of\s+stock)\]/i.test(title) || /\b(?:sold\s+out|out\s+of\s+stock)\b/i.test(title);
  const isSpendThresholdPromo = (/\b(?:any|purchase|spend|order)\b/i.test(title) || /\bbuy\s+\$\s*\d[\d,]*(?:\.\d{1,2})?\s*\+[^,;]*\bvisa\s+gift\s*cards?/i.test(title)) && /\$\s*\d[\d,]*(?:\.\d{1,2})?\s*\+/i.test(title);
  let faceValues = [];
  if (!isBonus && !isSpendThresholdPromo) {
    const giftMarkers = [...title.matchAll(/\b(?:e\s*[-]?\s*gift\s*cards?|gift\s*cards?)\b/gi)];
    for (const marker of giftMarkers) {
      const preceding = amounts.filter((row) => row.end <= marker.index && marker.index - row.end <= 55);
      const nearest = preceding.at(-1);
      if (nearest && !faceValues.some((row) => row.index === nearest.index)) faceValues.push(nearest);
    }
  }
  const faceValue = faceValues.length ? Math.round(faceValues.reduce((sum, row) => sum + row.value, 0) * 100) / 100 : null;
  const nonFace = amounts.filter((row) => !faceValues.includes(row));
  let price = null;
  if (nonFace.length) {
    const explicitlyPaid = nonFace.filter((row) => {
      const before = title.slice(Math.max(0, row.index - 24), row.index);
      const after = title.slice(row.end, row.end + 35);
      return /(?:-|for|costs?|pay|price|just|\bat\s*)\s*$/i.test(before) || /^\s*(?:at\s+)?(?:costco|newegg|egifter)/i.test(after);
    });
    const beforeFace = faceValues.length ? nonFace.filter((row) => row.index < Math.min(...faceValues.map((face) => face.index))) : [];
    price = (explicitlyPaid.at(-1) || beforeFace.at(-1) || nonFace.at(-1)).value;
  }
  const percentMatches = [...allText.matchAll(/(\d{1,2}(?:\.\d{1,2})?)\s*%\s*(?:off|discount|back|bonus)?/gi)].map((m) => Number(m[1])).filter((v) => v > 0 && v <= 100);
  // Title only: a percent deep in a post body is often about something else.
  const explicitDiscounts = [...title.matchAll(/(?:\b(?:save|off|discount)\s*)(\d{1,2}(?:\.\d{1,2})?)\s*%|(\d{1,2}(?:\.\d{1,2})?)\s*%\s*(?:off|discount)/gi)].map((m) => Number(m[1] || m[2])).filter((v) => v > 0 && v <= 100);
  const tierPairs = [...allText.matchAll(/(\d{1,2}(?:\.\d{1,2})?)\s*%\s*off\s*\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)(?:\s*\+)?/gi)].map((m) => ({ percent: Number(m[1]), amount: amount(m[2]) })).filter((row) => row.percent > 0 && row.percent <= 100 && row.amount != null);
  const minimums = [...allText.matchAll(/(?:any|minimum(?:\s+spend)?|spend\s+at\s+least|purchase\s+of|buy)\s*\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)\s*\+|\b(?:buy|purchase)\s+\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)\s+in\s+gift\s*cards?/gi)].map((m) => amount(m[1] || m[2])).filter((v) => v != null);
  const dollarsOff = title.match(/\$\s*(\d[\d,]*(?:\.\d{1,2})?)\s+off\s+\$\s*(\d[\d,]*(?:\.\d{1,2})?)/i); // "$15 Off $300"
  const minSpend = dollarsOff ? amount(dollarsOff[2]) : tierPairs.length ? tierPairs.sort((a, b) => b.percent - a.percent)[0].amount : minimums[0] ?? null;
  const savingsMatch = title.match(/\b(?:save|saves|saving)\s+\$\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?)/i);
  const fixedSavings = dollarsOff ? amount(dollarsOff[1]) : savingsMatch ? amount(savingsMatch[1]) : null;
  const calculatedPercent = faceValue != null && price != null && faceValue > 0 && price <= faceValue ? Math.round(((faceValue - price) / faceValue) * 10000) / 100 : null;
  const discountPercent = isBonus || type === "points-cashback" ? null : explicitDiscounts[0] ?? calculatedPercent ?? (fixedSavings != null && minSpend ? Math.round(fixedSavings / minSpend * 10000) / 100 : null);
  const moneyOff = faceValue != null && price != null && price <= faceValue ? Math.round((faceValue - price) * 100) / 100 : null;
  const postedAt = parsedDate(item?.pubDate || item?.published || item?.updated || item?.date);
  const expiresAt = expiryFrom(allText, postedAt);
  const ageDays = postedAt ? Math.max(0, Math.floor((now - Date.parse(postedAt)) / 86400000)) : null;
  const expired = Boolean(expiresAt && Date.parse(expiresAt) < now);
  const older = soldOut || expired || ageDays != null && ageDays > 14;
  const url = itemUrl(item, feedUrl);
  const seller = extractSeller(title);
  const isGrocerySavings = /\bget\s+\$\s*\d[\d,.]*\s+in\s+(?:grocery\s+)?savings\b/i.test(allText);
  const hasClearNumbers = faceValue != null && price != null || discountPercent != null || isBonus && (percentMatches.length > 0 || isGrocerySavings) && minSpend != null;
  const deal = {
    id: `${feedId}:${url || title}`.slice(0, 300), feedId, sourceName: sourceName || feedId || "Deal source", title: postedTitle, brand: extractBrand(title), seller,
    type, faceValue: isBonus || isSpendThresholdPromo ? null : faceValue,
    price: isBonus || type === "points-cashback" || isSpendThresholdPromo || faceValue == null && fixedSavings != null ? null : price,
    moneyOff: isBonus || type === "points-cashback" ? null : moneyOff, fixedSavings,
    discountPercent, bonusPercent: isBonus && percentMatches.length ? Math.max(...percentMatches) : null,
    bonusAmount: isBonus && isGrocerySavings ? amount((allText.match(/\bget\s+\$\s*([\d,.]+)/i) || [])[1]) : null,
    minSpend: isBonus && minSpend == null ? minimums.length ? Math.min(...minimums) : null : minSpend,
    promoCode: promoCode(allText), postedAt, ageDays, expiresAt, expired, older, soldOut,
    url, needsPostCheck: !hasClearNumbers,
  };
  return deal;
}
function parseFeed(xml, { feedId, feedUrl, sourceName, now = Date.now() } = {}) {
  let parsed;
  try { parsed = xmlParser.parse(String(xml || "")); } catch { return []; }
  return asItems(parsed).map((item) => parseDeal(item, { feedId, feedUrl, sourceName, now })).filter(Boolean);
}

module.exports = { plainText, safeHttpUrl, parseDeal, parseFeed, classify, extractBrand, extractSeller, expiryFrom, promoCode, isGiftCardOffer };
