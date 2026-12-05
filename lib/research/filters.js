// lib/research/filters.js
// Things a Best Sellers page lists that Josh cannot or should not resell: digital plans, Amazon's own devices, very heavy goods
// (the flat postage assumption would be wrong), and eBay-restricted categories. Returns a plain reason, or null to keep the item.
const RULES = [
  [/\b(subscription|membership|gift card|e-?gift|digital (?:code|download|game)|software|download|kindle (?:unlimited|edition)|prime (?:video|membership)|auto-?renewal|monthly plan|\bplan\b.{0,40}(?:month|year|renew))\b/i, "digital product or subscription, nothing to ship"],
  [/^\s*(amazon|echo|kindle|fire (?:tv|hd|max)|ring|blink|eero|alexa|ember)\b/i, "Amazon's own device: Amazon resale terms and no wholesale source"],
  [/\b(supplements?|vitamins?|probiotics?|melatonin|cbd|prescription|medicine|medication|pain relief|diet pills?|protein powder|pet (?:medicine|supplement))\b/i, "health product: eBay restricts or bans many of these"],
  [/\b(cat litter|dog food|cat food|fertilizer|mulch|potting soil|salt|ice melt|laundry detergent|detergent pods?)\b/i, "heavy or bulky consumable: postage eats the profit"],
  [/\b(ammo|ammunition|firearm|gun|knife set|vape|e-?cigarette|tobacco|alcohol|wine|beer)\b/i, "restricted item on eBay"],
];

function heavyPounds(title) {
  const m = String(title).match(/(\d+(?:\.\d+)?)\s*-?\s*(?:lb|lbs|pound|pounds)\b/i);
  return m ? Number(m[1]) : 0;
}

function excludeReason(title) {
  const t = String(title || "");
  for (const [re, why] of RULES) if (re.test(t)) return why;
  if (heavyPounds(t) >= 10) return "heavy item (10 lb or more): postage eats the profit";
  return null;
}

module.exports = { excludeReason, heavyPounds };
