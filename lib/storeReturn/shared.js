const crypto = require("node:crypto");
const { assertListable } = require("../listingGuards");
const { rest } = require("../supabaseRest");
const { encryptToken, decryptToken } = require("../tokenManager");

function normalizedEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  if (value.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error("A valid buyer email is required.");
  return value;
}
function secret(env = process.env) {
  const value = env.STORE_RETURN_HASH_SECRET || env.SECRET_KEY;
  if (!value) throw new Error("Set STORE_RETURN_HASH_SECRET or SECRET_KEY on the server.");
  return value;
}
function digest(value, env = process.env) {
  return crypto.createHmac("sha256", secret(env)).update(String(value)).digest("hex");
}
function randomToken(bytes = 18) { return crypto.randomBytes(bytes).toString("base64url"); }
function newCoupon() { return `JARD-${crypto.randomBytes(10).toString("hex").toUpperCase()}`; }
function tenantId(env = process.env) {
  const id = env.STORE_RETURN_TENANT_ID || env.PLATFORM_OWNER_TENANT_ID;
  if (!id) throw new Error("Set STORE_RETURN_TENANT_ID (or PLATFORM_OWNER_TENANT_ID) for the Jardins Outpost workspace.");
  return id;
}
function storeOrigin(env = process.env) {
  const raw = env.JARDINS_OUTPOST_STORE_URL || "https://jardinsoutpost.pages.dev";
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("JARDINS_OUTPOST_STORE_URL must be HTTPS.");
  return url.origin;
}
function signupUrlBase(env = process.env) {
  const app = env.STORE_RETURN_SIGNUP_URL || `${env.APP_URL || env.NEXT_PUBLIC_BASE_URL || "https://nextjs-boilerplate-massgains1731-3174s-projects.vercel.app"}/store-signup`;
  const url = new URL(app);
  if (url.protocol !== "https:") throw new Error("STORE_RETURN_SIGNUP_URL must be HTTPS.");
  return url.toString();
}
function isCharizard(item = {}) {
  try { assertListable(item); return false; } catch (e) { if (e.statusCode === 403) return true; throw e; }
}
function validateItem(item = {}) { assertListable(item); }
async function db(method, path, body = null, headers = null, env = process.env) {
  return rest(env, method, path, body, headers);
}
async function rpc(name, args, env = process.env) {
  const result = await db("POST", `/rpc/${encodeURIComponent(name)}`, args, null, env);
  return Array.isArray(result) ? result[0] : result;
}
function encryptJson(value, env = process.env) { return encryptToken(JSON.stringify(value), secret(env)); }
function decryptJson(value, env = process.env) { return JSON.parse(decryptToken(value, secret(env))); }
function escapeHtml(input = "") {
  return String(input).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}
function asArray(value) { return Array.isArray(value) ? value : []; }

module.exports = { normalizedEmail, digest, randomToken, newCoupon, tenantId, storeOrigin, signupUrlBase, isCharizard, validateItem, db, rpc, encryptJson, decryptJson, escapeHtml, asArray };
