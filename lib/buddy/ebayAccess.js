"use strict";
// lib/buddy/ebayAccess.js
// One shared way for scheduled steps to hold eBay gracefully: a missing or
// refused connection is a plain-words skip, never a crash, and never raw
// connector error text on a screen.
const CONSENT_PATTERN =
  /invalid_grant|revoked|consent|access_denied|not connected|hasn.?t connected|unauthorized/i;

/**
 * The plain reason a step cannot use eBay right now, mapped from the real
 * failure. Steps show it as a skip with what to do, not an error.
 */
function plainReconnectReason(error) {
  const message = String(error?.message || error)
    .replace(/\s+/g, " ")
    .trim();
  if (/not connected|hasn.?t connected/i.test(message))
    return "Needs eBay connected — connect it on Channels → Connect eBay; this step waits quietly until then.";
  if (CONSENT_PATTERN.test(message) || Number(error?.statusCode) === 401 || Number(error?.statusCode) === 403)
    return `Needs a reconnect on Channels → Connect eBay (${message.slice(0, 80)}) — the saved authorization was refused; this step waits quietly until then.`;
  if (/scope|permission/i.test(message))
    return "Needs a reconnect that approves the newer eBay permissions (sell.fulfillment, sell.finance, sell.negotiation) — this step waits quietly until then.";
  return `Needs eBay reachable (${message.slice(0, 80)}) — Buddy will try again next run and never alerts for this.`;
}

/** Resolves {token} or {skip: reason}; never throws. */
async function ebayTokenOrSkip(mint) {
  try {
    return { token: await mint() };
  } catch (error) {
    return { skip: plainReconnectReason(error) };
  }
}

module.exports = { plainReconnectReason, ebayTokenOrSkip };
