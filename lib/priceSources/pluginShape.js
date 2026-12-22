// lib/priceSources/pluginShape.js
// The source consensus layer: every price slot (raw, PSA 10, PSA 9, ...) is
// computed from ALL available sources, never one. A source is a single file
// in this directory exporting a plugin object matching this shape. The finder
// iterates the registry — it never imports a source by name — so adding a new
// source is a one-file plugin (name, fetch, terms flag, weight).
//
// PriceSlotResult:
//   value         price in USD, or null when unavailable
//   date          ISO date of the observation (sale date / fetched date)
//   salesCount    number of sales behind the value (null for guide/asking sources)
//   windowDays    lookback window in days
//   status        'price_available' | 'unavailable' | 'off'
//   explanation   human text shown in "where this number came from"
//   error         short error message, or null
//   creditsCharged|null
//
// Plugins must never throw; they return an unavailable result instead.
// fetch receives { fields, slot, fetchImpl, settings }.

const PLUGIN_SHAPE = {
  name: 'string, stable source id (never change after shipping)',
  label: 'string, human-readable source name',
  kind: '"raw" | "graded"',
  terms: {
    commercialUse: 'boolean, allowed in Joshua resale business',
    automatedReading: 'boolean, OK to fetch programmatically',
    attribution: 'string shown to the owner ("where this number came from")',
    note: 'extra terms text (e.g. non-commercial, opt-in only)',
  },
  weight: 'number, consensus weight (editable in settings)',
  enabled: 'boolean, false = off by default (optional sources)',
  fetch: '({ fields, slot, fetchImpl, settings }) => Promise<PriceSlotResult>',
};

function validatePlugin(plugin) {
  const problems = [];
  if (typeof plugin.name !== 'string' || !plugin.name) problems.push('name');
  if (typeof plugin.label !== 'string' || !plugin.label) problems.push('label');
  if (!['raw', 'graded'].includes(plugin.kind)) problems.push('kind');
  if (!plugin.terms || typeof plugin.terms.commercialUse !== 'boolean') problems.push('terms.commercialUse');
  if (typeof plugin.terms.automatedReading !== 'boolean') problems.push('terms.automatedReading');
  if (typeof plugin.terms.attribution !== 'string') problems.push('terms.attribution');
  if (typeof plugin.weight !== 'number' || !Number.isFinite(plugin.weight) || plugin.weight < 0) problems.push('weight');
  if (typeof plugin.enabled !== 'boolean') problems.push('enabled');
  if (typeof plugin.fetch !== 'function') problems.push('fetch');
  return problems;
}

function blankResult(status, explanation, error) {
  return {
    value: null,
    date: null,
    salesCount: null,
    windowDays: null,
    status,
    explanation,
    error: error || null,
    creditsCharged: null,
  };
}

function unavailableResult(explanation, error) {
  return blankResult('unavailable', explanation, error);
}

function offResult(explanation) {
  return blankResult('off', explanation, null);
}

function priceResult(value, { date = null, salesCount = null, windowDays = null, explanation = '', creditsCharged = null } = {}) {
  const n = Number(value);
  return {
    value: Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null,
    date: date || null,
    salesCount: salesCount != null ? Number(salesCount) : null,
    windowDays: windowDays != null ? Number(windowDays) : null,
    status: 'price_available',
    explanation,
    error: null,
    creditsCharged,
  };
}

function parseUSD(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

module.exports = {
  PLUGIN_SHAPE,
  validatePlugin,
  blankResult,
  unavailableResult,
  offResult,
  priceResult,
  parseUSD,
};
