const crypto = require("node:crypto");

const EMPIRE_KEY_OFF_ERROR = "Empire OS access is off: set EMPIRE_SHARED_KEY in Boss Listers";
const EDIT_KEY_OFF_ERROR = "Empire OS edit access is off: set EMPIRE_EDIT_KEY in Boss Listers";
const BUDDY_KEY_OFF_ERROR = "Buddy browser access is off: set EMPIRE_BOSSLISTERS_BUDDY_KEY in Boss Listers";

function header(request, name) {
  if (request?.headers && typeof request.headers.get === "function") return request.headers.get(name) || "";
  const headers = request?.headers || {};
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key ? String(headers[key] || "") : "";
}

function secureEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const leftDigest = crypto.createHash("sha256").update(left, "utf8").digest();
  const rightDigest = crypto.createHash("sha256").update(right, "utf8").digest();
  return crypto.timingSafeEqual(leftDigest, rightDigest);
}

function checkNamedKey(request, { env = process.env, envName, headerName, unsetError }) {
  const expected = String(env?.[envName] || "");
  if (!expected) return { ok: false, status: 503, error: unsetError };
  if (!secureEqual(header(request, headerName), expected)) return { ok: false, status: 401, error: "Unauthorized" };
  return { ok: true, status: 200 };
}

function checkEmpireKey(request, env = process.env) {
  return checkNamedKey(request, { env, envName: "EMPIRE_SHARED_KEY", headerName: "x-empire-key", unsetError: EMPIRE_KEY_OFF_ERROR });
}

function checkEmpireEditKey(request, env = process.env) {
  return checkNamedKey(request, { env, envName: "EMPIRE_EDIT_KEY", headerName: "x-edit-key", unsetError: EDIT_KEY_OFF_ERROR });
}

function checkBuddyKey(request, env = process.env) {
  const expected = String(env?.EMPIRE_BOSSLISTERS_BUDDY_KEY || "");
  if (!expected) return { ok: false, status: 503, error: BUDDY_KEY_OFF_ERROR };
  const auth = header(request, "authorization");
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1] || "";
  const cookieHeader = header(request, "cookie");
  const cookie = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith("bosslisters_session="))?.slice("bosslisters_session=".length) || "";
  if (!secureEqual(bearer, expected) && !secureEqual(cookie, expected)) return { ok: false, status: 401, error: "Unauthorized" };
  return { ok: true, status: 200 };
}

function empireJson(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}

function safeErrorStatus(error) {
  const status = Number(error?.statusCode);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 502;
}

function getEmpireTenantId(env = process.env) {
  const tenantId = env.EMPIRE_TENANT_ID || env.PLATFORM_OWNER_TENANT_ID || "";
  if (!tenantId) {
    const error = new Error("Empire tenant is not configured.");
    error.statusCode = 503;
    throw error;
  }
  return tenantId;
}

function containsSensitiveText(value) {
  const text = String(value || "");
  return /\b(password|passcode|verification code|one[- ]time code|otp|api[- ]?key|access token|refresh token|secret|credential|buyer|customer|personal data|personal information|email|phone|street address|shipping address)\b/i.test(text)
    || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)
    || /(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/.test(text)
    || /\b\d{1,6}\s+[\w.'-]+\s+(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way)\b/i.test(text);
}

function safeLabel(value, max = 120) {
  const text = String(value || "").replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  if (containsSensitiveText(text)) return "[redacted]";
  return text;
}

module.exports = {
  EMPIRE_KEY_OFF_ERROR,
  EDIT_KEY_OFF_ERROR,
  BUDDY_KEY_OFF_ERROR,
  checkEmpireKey,
  checkEmpireEditKey,
  checkBuddyKey,
  empireJson,
  safeErrorStatus,
  getEmpireTenantId,
  containsSensitiveText,
  safeLabel,
};
