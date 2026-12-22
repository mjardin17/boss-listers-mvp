"use strict";
// Takes keys, passwords, card numbers and buyer contact details out of chat text
// before it is saved on disk, cached on the phone, or shown in the Lounge.
// It works on patterns, so a bare name typed by Josh is not recognised.
const { redactSecrets } = require("./builderSafety");
const { scrubText } = require("./loungeActivity");

const PHONE = /(?:\+?1[ .-]?)?(?:\(\d{3}\)\s?|\b\d{3}[ .-])\d{3}[ .-]\d{4}\b/g;
const STREET = /\b\d{1,6}\s+(?:[A-Z][\w'.-]*\s+){1,4}(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Way|Pl|Place|Ter|Terrace|Pkwy|Hwy)\b\.?(?:,?\s*(?:Apt|Unit|#)\s*\w+)?/g;
const SPOKEN = /\b(password|passcode|pin|api key|token|secret)\s+(is|was)\s+\S+/gi;

function scrubChat(value, max = 4000) {
  const text = redactSecrets(String(value ?? "")).replace(SPOKEN, "$1 $2 [hidden]").replace(PHONE, "[phone]").replace(STREET, "[address]");
  return scrubText(text, max);
}

module.exports = { scrubChat };
