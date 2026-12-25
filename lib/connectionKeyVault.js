"use strict";
// lib/connectionKeyVault.js
// Server-only home for the keys Josh pastes on the Connections screen
// (Bonanza, Facebook Marketplace Page). Each key set is tested with ONE
// cheap read-only call first, then saved into the existing encrypted
// credential store (lib/tokenManager.js — AES-256-GCM into Supabase
// social_media_credentials under a `keysite-<site>` platform row). Josh
// never edits .env files and never needs to know where keys live.
//
// Hard rules: a pasted value is never returned, logged, or echoed — only
// its last 4 characters after a successful test. A key that fails its
// test is not saved. A network problem is reported as "could not check",
// never as a bad key. Tests inject fake fetch/store implementations, so
// nothing here ever touches a real site in a test.

const { getKeySite, publicKeySite, last4 } = require("./connectionKeySites");
const tokenManager = require("./tokenManager");

const BONANZA_STANDARD_URL = "https://api.bonanza.com/api_requests/standard_request";
const MAX_FIELD_LENGTH = 2048;

function platformKeyForSite(siteId) {
  return `keysite-${siteId}`;
}

function isKeysitePlatform(platform) {
  return String(platform || "").trim().toLowerCase().startsWith("keysite-");
}

// Trim + shape-check pasted values. Returns plain-words errors only.
function sanitizeKeyValues(site, raw) {
  const values = {};
  const errors = [];
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  for (const field of site.fields) {
    const value = source[field.key];
    if (value === undefined || value === null || String(value).trim() === "") {
      if (field.required) errors.push(`Paste the ${field.label} first.`);
      continue;
    }
    if (typeof value !== "string") {
      errors.push(`The ${field.label} must be pasted as text.`);
      continue;
    }
    const clean = value.trim();
    if (clean.length > MAX_FIELD_LENGTH) {
      errors.push(`That ${field.label} looks too long — paste the whole key once, with nothing before or after it.`);
      continue;
    }
    if (/\s/.test(clean)) {
      errors.push(`That ${field.label} has spaces in it — paste the whole key once, with no spaces.`);
      continue;
    }
    values[field.key] = clean;
  }
  return { values, errors };
}

// One cheap read-only test per site. Never posts, publishes, or changes
// anything on the site. Returns { ok, detail, retryable? } with no values.
async function testSiteValues(site, values, fetchImpl = fetch) {
  if (site.id === "facebook") {
    // Reuse the Facebook connector's own live check (GET the Page's id +
    // name) with the pasted values — same plain-words verdicts as the
    // existing Test Connection button.
    const { FacebookConnector } = require("./channels/apiConnectors");
    const result = await new FacebookConnector().testConnection({
      env: { FB_ACCESS_TOKEN: values.pageAccessToken, FB_PAGE_ID: values.pageId },
      fetchImpl,
    });
    if (result.status === "connected") return { ok: true, detail: result.detail };
    if (result.reasonCode === "network_problem" || result.reasonCode === "cannot_check") {
      return { ok: false, retryable: true, detail: "Facebook could not be reached just now, so the key was not checked or saved. Tap Add key and try again in a minute." };
    }
    return { ok: false, detail: "Facebook did not accept that Page token for this Page. Check the token and Page ID, then try again." };
  }

  if (site.id === "bonanza") {
    // Mirror BonanzaConnector.testConnection: one read-only getCategories
    // call on the standard endpoint with the Developer ID header. Nothing
    // is listed or changed.
    let res;
    let json = null;
    try {
      res = await fetchImpl(BONANZA_STANDARD_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "X-BONANZLE-API-DEV-NAME": values.devId,
        },
        body: JSON.stringify({ getCategoriesRequest: { categoryParent: 0 } }),
        signal: AbortSignal.timeout(10_000),
      });
      json = await res.json().catch(() => null);
    } catch {
      return { ok: false, retryable: true, detail: "Bonanza could not be reached just now, so the keys were not checked or saved. Tap Add key and try again in a minute." };
    }
    const ack = json?.ack;
    if (res.ok && ack === "Success") {
      return {
        ok: true,
        detail: values.accessToken
          ? "Bonanza accepted the Developer ID and the seller access token is saved. Approve listing access on Bonanza if you have not already."
          : "Bonanza accepted the Developer ID (read-only categories check passed). Paste the seller access token with Add key after you approve access on Bonanza, so listings can post.",
      };
    }
    if (res.status === 429 || res.status >= 500) {
      return { ok: false, retryable: true, detail: "Bonanza did not answer the check just now, so the keys were not checked or saved. Tap Add key and try again in a minute." };
    }
    return { ok: false, detail: "Bonanza did not accept those keys. Check the Developer ID and Cert ID in your Bonanza developer app, then try again." };
  }

  return { ok: false, detail: "This site does not take a pasted key. Use Reconnect instead." };
}

function primaryValue(site, values) {
  if (values?.[site.primaryField]) return values[site.primaryField];
  const firstSecret = site.fields.find((field) => field.secret && values?.[field.key]);
  return firstSecret ? values[firstSecret.key] : "";
}

function storedBlob(site, values, lastTest) {
  return {
    accessToken: primaryValue(site, values),
    additionalData: { keysite: true, siteId: site.id, fields: values, lastTest },
  };
}

async function readStoredFields({ env, userId, siteId, getImpl }) {
  const get = getImpl || tokenManager.getCredentials;
  const creds = await get(env, userId, platformKeyForSite(siteId));
  const data = creds?.additionalData;
  if (!creds || data?.keysite !== true || data?.siteId !== siteId || !data.fields || typeof data.fields !== "object") return null;
  return { fields: data.fields, lastTest: data.lastTest || null, updatedAt: creds.updatedAt || creds.storedAt || null };
}

function envConfigured(site, env = {}) {
  if (site.id === "bonanza") return Boolean(String(env.BONANZA_DEV_ID || "").trim() && String(env.BONANZA_CERT_ID || "").trim());
  if (site.id === "facebook") return Boolean(String(env.FB_ACCESS_TOKEN || "").trim() && String(env.FB_PAGE_ID || "").trim());
  return false;
}

/**
 * Test-then-save a pasted key set. deps: { fetchImpl, storeImpl, getImpl, now }.
 * Returns a safe result object — never contains any pasted value except the
 * last 4 characters of the primary key after success.
 */
async function saveAndTestSiteKey({ env = process.env, userId, siteId, values, fetchImpl = fetch, storeImpl, getImpl, now = Date.now() } = {}) {
  const site = getKeySite(siteId);
  if (!site) return { ok: false, status: "needs_signin", error: "That site does not take a pasted key. Use Reconnect for sign-in sites." };
  if (!userId) return { ok: false, status: "needs_signin", error: "Sign in first, then paste the key." };
  const { values: clean, errors } = sanitizeKeyValues(site, values);
  if (errors.length) return { ok: false, status: "needs_signin", error: errors[0], errors };

  const tested = await testSiteValues(site, clean, fetchImpl);
  if (!tested.ok) {
    return { ok: false, status: "needs_signin", retryable: Boolean(tested.retryable), error: tested.detail };
  }

  const testedAt = new Date(now).toISOString();
  const store = storeImpl || tokenManager.storeCredentials;
  try {
    await store(env, userId, platformKeyForSite(site.id), storedBlob(site, clean, { ok: true, at: testedAt, detail: tested.detail }));
  } catch {
    return { ok: false, status: "needs_signin", error: "The key checked out, but it could not be saved in the secure vault. Tap Add key and try once more." };
  }
  return {
    ok: true,
    status: "working",
    siteId: site.id,
    label: site.label,
    detail: tested.detail,
    last4: last4(primaryValue(site, clean)),
    testedAt,
    storageText: site.storageText,
  };
}

/** Safe status for one site: configured?, last 4 only, last test outcome. */
async function getSiteKeyStatus({ env = process.env, userId, siteId, getImpl } = {}) {
  const site = getKeySite(siteId);
  if (!site) return null;
  const base = { ...publicKeySite(site), configured: false, status: "needs_signin", last4: null, testedAt: null, detail: "No key saved yet — tap Add key and paste it once.", source: null };
  if (!userId) return base;
  let stored = null;
  try {
    stored = await readStoredFields({ env, userId, siteId: site.id, getImpl });
  } catch {
    return base;
  }
  if (!stored) {
    if (envConfigured(site, env)) {
      return { ...base, configured: true, source: "server settings", detail: `${site.label} keys are saved in the server settings. Paste them with Add key to move them into the secure vault — no .env editing needed.` };
    }
    return base;
  }
  const testedOk = stored.lastTest?.ok === true;
  return {
    ...base,
    configured: true,
    source: "secure vault",
    status: testedOk ? "working" : "needs_signin",
    last4: last4(primaryValue(site, stored.fields)),
    testedAt: stored.lastTest?.at || null,
    detail: testedOk
      ? stored.lastTest?.detail || `${site.label} key is saved and checked out.`
      : "The saved key did not pass its last check. Tap Add key to paste it again.",
  };
}

async function listSiteKeyStatuses({ env = process.env, userId, getImpl } = {}) {
  const { KEY_SITES } = require("./connectionKeySites");
  const sites = [];
  for (const site of KEY_SITES) {
    sites.push(await getSiteKeyStatus({ env, userId, siteId: site.id, getImpl }));
  }
  return sites;
}

/**
 * Re-run the cheap read-only test with the values already in the vault and
 * refresh the stored test outcome. Never accepts a key from the caller.
 */
async function retestSiteKey({ env = process.env, userId, siteId, fetchImpl = fetch, storeImpl, getImpl, now = Date.now() } = {}) {
  const site = getKeySite(siteId);
  if (!site) return { ok: false, status: "needs_signin", error: "That site does not take a pasted key. Use Reconnect for sign-in sites." };
  if (!userId) return { ok: false, status: "needs_signin", error: "Sign in first, then check the key again." };
  let stored = null;
  try {
    stored = await readStoredFields({ env, userId, siteId: site.id, getImpl });
  } catch {
    stored = null;
  }
  if (!stored) return { ok: false, status: "needs_signin", error: "No key saved yet — tap Add key and paste it once." };

  const tested = await testSiteValues(site, stored.fields, fetchImpl);
  const testedAt = new Date(now).toISOString();
  const store = storeImpl || tokenManager.storeCredentials;
  try {
    await store(env, userId, platformKeyForSite(site.id), storedBlob(site, stored.fields, { ok: tested.ok, at: testedAt, detail: tested.detail }));
  } catch { /* keep the honest test result even if the note could not save */ }
  if (!tested.ok) return { ok: false, status: "needs_signin", retryable: Boolean(tested.retryable), siteId: site.id, error: tested.detail, testedAt };
  return {
    ok: true,
    status: "working",
    siteId: site.id,
    label: site.label,
    detail: tested.detail,
    last4: last4(primaryValue(site, stored.fields)),
    testedAt,
    storageText: site.storageText,
  };
}

module.exports = {
  BONANZA_STANDARD_URL,
  platformKeyForSite,
  isKeysitePlatform,
  sanitizeKeyValues,
  testSiteValues,
  saveAndTestSiteKey,
  getSiteKeyStatus,
  listSiteKeyStatuses,
  retestSiteKey,
};
