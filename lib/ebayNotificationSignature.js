"use strict";
const crypto = require("node:crypto");

const HEADER_LIMIT = 16 * 1024;
const DEFAULT_BODY_LIMIT = 256 * 1024;
const KEY_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const TOKEN_SAFETY_MS = 60 * 1000;
const keyCache = new Map();
const keyRequests = new Map();
const tokenCache = new Map();

class EbayKeyUnavailableError extends Error {
  constructor() { super("eBay notification public key is unavailable."); this.name = "EbayKeyUnavailableError"; }
}
class PayloadTooLargeError extends Error {
  constructor() { super("eBay notification payload is too large."); this.name = "PayloadTooLargeError"; }
}

function decodeBase64(value) {
  if (typeof value !== "string" || !value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 === 1) return null;
  try {
    const buffer = Buffer.from(value, "base64");
    if (!buffer.length || buffer.toString("base64").replace(/=+$/, "") !== value.replace(/=+$/, "")) return null;
    return buffer;
  } catch { return null; }
}

function parseEbaySignatureHeader(header) {
  if (typeof header !== "string" || header.length > HEADER_LIMIT) return null;
  const bytes = decodeBase64(header.trim());
  if (!bytes) return null;
  let parsed;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const alg = String(parsed.alg || "").toLowerCase();
  const kid = String(parsed.kid || "");
  const digest = String(parsed.digest || "").toUpperCase();
  if (alg !== "ecdsa" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(kid)) return null;
  if (!new Set(["SHA1", "SHA256"]).has(digest)) return null;
  const signature = decodeBase64(parsed.signature);
  if (!signature) return null;
  return { alg, kid, digest, signature };
}

function ebayEnvironment(env) {
  return String(env.EBAY_ENVIRONMENT || "production").toLowerCase() === "sandbox" ? "sandbox" : "production";
}
function ebayApiRoot(environment) {
  return environment === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
}
function publicKeyPem(value) {
  if (typeof value !== "string" || !value.includes("BEGIN PUBLIC KEY") || !value.includes("END PUBLIC KEY")) throw new EbayKeyUnavailableError();
  const key = value.trim().replace(/\s+/g, "");
  const body = key.replace("-----BEGINPUBLICKEY-----", "").replace("-----ENDPUBLICKEY-----", "");
  if (!/^[A-Za-z0-9+/=]+$/.test(body)) throw new EbayKeyUnavailableError();
  const pem = `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`;
  try { crypto.createPublicKey(pem); } catch { throw new EbayKeyUnavailableError(); }
  return pem;
}

async function getApplicationToken({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const clientId = String(env.EBAY_CLIENT_ID || "").trim();
  const clientSecret = String(env.EBAY_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) throw new EbayKeyUnavailableError();
  const environment = ebayEnvironment(env);
  const root = ebayApiRoot(environment);
  const cacheKey = `${environment}:${clientId}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > now()) return cached.accessToken;
  try {
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const response = await fetchImpl(`${root}/identity/v1/oauth2/token`, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: `${root}/oauth/api_scope` }).toString(),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("token endpoint failed");
    const data = await response.json();
    if (!data?.access_token || !Number.isFinite(Number(data.expires_in))) throw new Error("invalid token response");
    tokenCache.set(cacheKey, { accessToken: data.access_token, expiresAt: now() + Math.max(0, Number(data.expires_in) * 1000 - TOKEN_SAFETY_MS) });
    return data.access_token;
  } catch { throw new EbayKeyUnavailableError(); }
}

async function fetchEbayPublicKey(keyId, { env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const environment = ebayEnvironment(env);
  const cacheKey = `${environment}:${keyId}`;
  const cached = keyCache.get(cacheKey);
  if (cached && cached.expiresAt > now()) return cached.value;
  if (keyRequests.has(cacheKey)) return keyRequests.get(cacheKey);
  const request = (async () => {
    try {
      const root = ebayApiRoot(environment);
      const accessToken = await getApplicationToken({ env, fetchImpl, now });
      const response = await fetchImpl(`${root}/commerce/notification/v1/public_key/${encodeURIComponent(keyId)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error("public key endpoint failed");
      const data = await response.json();
      if (!data || typeof data.key !== "string") throw new Error("invalid public key response");
      const value = { key: publicKeyPem(data.key), algorithm: String(data.algorithm || "ECDSA").toUpperCase(), digest: String(data.digest || "").toUpperCase() };
      if (value.algorithm !== "ECDSA") throw new Error("unsupported public key algorithm");
      keyCache.set(cacheKey, { value, expiresAt: now() + KEY_CACHE_TTL_MS });
      if (keyCache.size > 100) keyCache.delete(keyCache.keys().next().value);
      return value;
    } catch { throw new EbayKeyUnavailableError(); }
  })();
  keyRequests.set(cacheKey, request);
  try { return await request; }
  finally { keyRequests.delete(cacheKey); }
}

async function verifyEbayNotification(rawBody, signatureHeader, { env = process.env, fetchImpl = fetch, getPublicKey = fetchEbayPublicKey, now = Date.now } = {}) {
  if (!Buffer.isBuffer(rawBody)) return false;
  const signature = parseEbaySignatureHeader(signatureHeader);
  if (!signature) return false;
  const keyResponse = await getPublicKey(signature.kid, { env, fetchImpl, now });
  if (!keyResponse || String(keyResponse.algorithm || "ECDSA").toUpperCase() !== "ECDSA") throw new EbayKeyUnavailableError();
  const digest = signature.digest.toLowerCase();
  if (keyResponse.digest && String(keyResponse.digest).toUpperCase() !== signature.digest) return false;
  try { return crypto.verify(digest, rawBody, publicKeyPem(keyResponse.key), signature.signature); }
  catch { return false; }
}

async function readRawBody(req, maxBytes = DEFAULT_BODY_LIMIT) {
  const declared = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLargeError();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new PayloadTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, size);
}

function endpointUrl(req, routePath, env = process.env, specificUrlName = "") {
  const explicit = specificUrlName ? String(env[specificUrlName] || "").trim() : "";
  if (explicit) {
    const url = new URL(explicit);
    if (url.protocol !== "https:") throw new Error("Configured eBay endpoint URL must use HTTPS.");
    return url.toString();
  }
  const appUrl = String(env.NEXT_PUBLIC_APP_URL || "").trim();
  if (appUrl) {
    const base = new URL(appUrl);
    if (!/^https?:$/.test(base.protocol)) throw new Error("Configured app URL is invalid.");
    return new URL(routePath, `${base.origin}/`).toString();
  }
  const host = String(req.headers?.host || "").trim();
  if (!host || /[\r\n/@]/.test(host)) throw new Error("No fixed eBay endpoint URL is configured.");
  return `https://${host}${routePath}`;
}
function generateChallengeResponse(challengeCode, verificationToken, endpoint) {
  return crypto.createHash("sha256").update(String(challengeCode)).update(String(verificationToken)).update(String(endpoint)).digest("hex");
}
function clearEbayNotificationCaches() { keyCache.clear(); keyRequests.clear(); tokenCache.clear(); }

module.exports = { DEFAULT_BODY_LIMIT, EbayKeyUnavailableError, PayloadTooLargeError, parseEbaySignatureHeader, getApplicationToken, fetchEbayPublicKey, verifyEbayNotification, readRawBody, endpointUrl, generateChallengeResponse, clearEbayNotificationCaches };
