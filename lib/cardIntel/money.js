"use strict";

// Pure integer-cent money helpers for Set Intelligence and Buy Offer.
// All internal math stays in integer cents; currencies are never mixed silently.

function toCents(dollars) {
  if (dollars === null || dollars === undefined || dollars === "") return null;
  const num = typeof dollars === "number" ? dollars : Number(String(dollars).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

function toSignedCents(dollars) {
  if (dollars === null || dollars === undefined || dollars === "") return null;
  const num = typeof dollars === "number" ? dollars : Number(String(dollars).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 100);
}

function fromCents(cents) {
  if (!Number.isFinite(cents)) return null;
  return Math.round(cents) / 100;
}

function formatCents(cents, currency = "USD") {
  if (cents === null || cents === undefined || !Number.isFinite(Number(cents))) return "Not available";
  const amount = Math.round(Number(cents)) / 100;
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount).toFixed(2);
  if (currency === "EUR") return `${sign}€${abs}`;
  return `${sign}$${abs}`;
}

/** Conservative downward rounding to integer cents (used for offers and caps). */
function floorCents(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.floor(value + 1e-9);
}

/** Conservative upward rounding to integer cents (used for fees/costs subtracted from offers). */
function ceilCents(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.ceil(value - 1e-9);
}

function percentFloorCents(baseCents, pct) {
  if (!Number.isFinite(baseCents) || !Number.isFinite(pct)) return 0;
  return floorCents((baseCents * pct) / 100);
}

function percentCeilCents(baseCents, pct) {
  if (!Number.isFinite(baseCents) || !Number.isFinite(pct)) return 0;
  return ceilCents((baseCents * pct) / 100);
}

/**
 * Converts EUR cents to USD cents ONLY when an explicit, dated official rate is supplied.
 * Never invents a rate and never silently treats EUR as USD.
 */
function convertEurToUsdCents(eurCents, fxRate) {
  if (eurCents === null || eurCents === undefined || !Number.isFinite(Number(eurCents))) return null;
  if (!fxRate || typeof fxRate !== "object") return null;
  const rate = Number(fxRate.rate);
  const date = typeof fxRate.date === "string" ? fxRate.date.trim() : "";
  const source = typeof fxRate.source === "string" ? fxRate.source.trim() : "";
  if (!Number.isFinite(rate) || rate <= 0 || !date || !source) return null;
  return {
    usdCents: Math.round(Number(eurCents) * rate),
    eurCents: Math.round(Number(eurCents)),
    rate,
    date,
    source,
  };
}

module.exports = {
  toCents,
  toSignedCents,
  fromCents,
  formatCents,
  floorCents,
  ceilCents,
  percentFloorCents,
  percentCeilCents,
  convertEurToUsdCents,
};
