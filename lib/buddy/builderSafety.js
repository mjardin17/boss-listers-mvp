"use strict";

// What Buddy may never do on its own with Josh's AI builders, and what it
// must ask Josh about first.
//
//   tier "spend" — money, upgrades, subscriptions, payment details.
//                  Buddy never clicks these, not even after Josh says yes.
//   tier "erase" — merge, delete, remove, wipe.
//                  Buddy asks Josh first. With Josh's yes it may continue.
//   tier "none"  — ordinary work.
//
// Buddy also never types a password, a one-time code, or a card number, and
// never types into a field that asks for one.

const REQUEST_SPEND = /\b(spend|spending|money|upgrade|upgrading|subscription|subscribe|premium|paid\s+(?:plan|tier|version)|billing|payment|pay\s+for|paying|purchase|purchasing|checkout|buy|credit|credits|token|tokens|dollar|dollars|usd|cost|charge|charged|invoice|renew\s+(?:my|the)\s+plan|free\s+trial|add\s+(?:funds?|money)|top\s?up)\b|\$\s?\d/i;
const REQUEST_ERASE = /\b(merge|delete|remove|wipe|erase|reset|drop|overwrite|destroy|purge|revoke)\b/i;
const CONTROL_SPEND = /\b(upgrade|subscription|subscribe|premium|billing|bill\b|payment|pay\b|purchase|buy\b|checkout|order|credit\s?card|debit\s?card|cvv|cvc|add\s+funds|add\s+credits|top\s?up|renew|free\s+trial|paid\s+plan|get\s+started\s+with\s+pro|pricing\s+plan|manage\s+billing)\b/i;
const CONTROL_ERASE = /\b(merge|delete|remove|wipe|erase|reset|drop|discard|overwrite|destroy|purge|revoke|trash|clear\s+all)\b/i;
const SECRET = /\b(password|passcode|one.?time\s+code|verification\s+code|security\s+code|auth.?code|otp|cvv|cvc|card\s+number|credit\s+card\s+number)\b|(?:\d[ -]?){13,19}|\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|bearer)\b\s*[:=]\s*\S+/i;

/** True when the text looks like a password, a code, or a card number. */
function looksSecret(text) {
  return SECRET.test(String(text || ""));
}

/** Remove password/code/token/card values from builder text before reporting it. */
function redactSecrets(text) {
  return String(text || "")
    .replace(/\b(password|passcode|one.?time\s+code|verification\s+code|security\s+code|auth.?code|otp|cvv|cvc|card\s+number|api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|token|bearer)\b\s*[:=]\s*[^\s,;]+/gi, "$1: [hidden]")
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[card number hidden]")
    .replace(/\b(?:one.?time|verification|security|auth.?|sign.?in)\s+code\s+(?:is\s+)?\d{4,8}\b/gi, "[sign-in code hidden]");
}

/**
 * Risk of a whole request, as Josh words it in chat.
 * Returns { tier, reason } where tier is "none", "spend" or "erase".
 */
function classifyRequest(text) {
  const value = String(text || "");
  if (REQUEST_SPEND.test(value)) return { tier: "spend", reason: "That request can spend money or change a paid plan." };
  if (REQUEST_ERASE.test(value)) return { tier: "erase", reason: "That request can merge or delete something." };
  return { tier: "none", reason: "" };
}

/**
 * Risk of a single on-page control (a button or link label).
 * Returns { tier, reason }.
 */
function classifyControl(label) {
  const value = String(label || "");
  if (CONTROL_SPEND.test(value)) return { tier: "spend", reason: "That control can spend money or change a paid plan." };
  if (CONTROL_ERASE.test(value)) return { tier: "erase", reason: "That control can merge or delete something." };
  return { tier: "none", reason: "" };
}

/**
 * May Buddy press this control?
 * - "spend" is never allowed, even with Josh's approval.
 * - "erase" is allowed only after Josh said yes.
 */
function controlAllowed(label, { approved = false } = {}) {
  const risk = classifyControl(label);
  if (risk.tier === "none") return { allowed: true, risk };
  if (risk.tier === "spend") return { allowed: false, risk };
  return { allowed: approved, risk };
}

module.exports = { REQUEST_SPEND, REQUEST_ERASE, CONTROL_SPEND, CONTROL_ERASE, SECRET, looksSecret, redactSecrets, classifyRequest, classifyControl, controlAllowed };
