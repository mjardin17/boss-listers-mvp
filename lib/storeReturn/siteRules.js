// The single source of truth for insert-card copy and destination rules.
// Deliberately avoid fee-evasion language, direct-order nudges, and price
// comparisons. No card copy invites buyers to buy the same listed item cheaper.
const SITE_RULES = Object.freeze({
  ebay: Object.freeze({ card: "store_invite", storeLink: true, nextPurchaseCode: true, signupQr: true, allowed: ["warm_thanks", "store_url", "next_purchase_code", "signup_qr"] }),
  whatnot: Object.freeze({ card: "store_invite", storeLink: true, nextPurchaseCode: true, signupQr: true, allowed: ["warm_thanks", "store_url", "next_purchase_code", "signup_qr"] }),
  etsy: Object.freeze({ card: "store_invite", storeLink: true, nextPurchaseCode: true, signupQr: true, allowed: ["warm_thanks", "store_url", "next_purchase_code", "signup_qr"] }),
  amazon: Object.freeze({ card: "social_only", storeLink: false, nextPurchaseCode: false, signupQr: false, allowed: ["social_handles"] }),
  "tiktok-shop": Object.freeze({ card: "same_site_repeat", storeLink: false, nextPurchaseCode: false, signupQr: false, allowed: ["warm_thanks", "same_site_discount"] }),
  tiktok_shop: Object.freeze({ card: "same_site_repeat", storeLink: false, nextPurchaseCode: false, signupQr: false, allowed: ["warm_thanks", "same_site_discount"] }),
  poshmark: Object.freeze({ card: "same_site_repeat", storeLink: false, nextPurchaseCode: false, signupQr: false, allowed: ["warm_thanks", "same_site_discount"] }),
  mercari: Object.freeze({ card: "same_site_repeat", storeLink: false, nextPurchaseCode: false, signupQr: false, allowed: ["warm_thanks", "same_site_discount"] }),
});

function normalizeSite(value) {
  const site = String(value || "").trim().toLowerCase().replace(/\s+/g, "-");
  if (site === "tiktokshop" || site === "tiktok-shop") return "tiktok-shop";
  return site;
}
function ruleForSite(value) {
  const site = normalizeSite(value);
  return SITE_RULES[site] || Object.freeze({ card: "thanks_only", storeLink: false, nextPurchaseCode: false, signupQr: false, allowed: ["warm_thanks"] });
}

module.exports = { SITE_RULES, normalizeSite, ruleForSite };
