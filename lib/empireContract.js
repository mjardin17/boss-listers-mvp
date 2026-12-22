const crypto = require("node:crypto");

const EMPIRE_CONTRACT_VERSION = "2026-12-19.1";
const EMPIRE_CONTRACT_FIELDS = Object.freeze([
  "buddy_browser.request.action",
  "buddy_browser.request.task",
  "buddy_browser.response.ok",
  "buddy_browser.response.runId",
  "builders_list.chat.account",
  "builders_list.chat.id",
  "builders_list.chat.name",
  "builders_list.top.chats",
  "builders_list.top.ok",
  "builders_resume.request.action",
  "builders_resume.request.runId",
  "builders_run.chat.id",
  "builders_run.chat.name",
  "builders_run.request.action",
  "builders_run.request.approved",
  "builders_run.request.chatName",
  "builders_run.request.prompt",
  "builders_run.response.builderOk",
  "builders_run.response.chat",
  "builders_run.response.message",
  "builders_run.response.ok",
  "builders_run.response.prompt",
  "builders_run.response.reply",
  "builders_run.response.runId",
  "builders_run.response.sent",
  "builders_run.response.stage",
  "card_brain.lesson.text",
  "card_brain.top.confirmed_lessons",
  "card_brain.top.counts",
  "card_brain.top.ok",
  "decision.request.id",
  "decision.response.applied",
  "decision.response.decision",
  "decision.response.id",
  "decision.response.ok",
  "decision.response.route",
  "decision.response.status",
  "issues.issue.action",
  "issues.issue.deadline",
  "issues.issue.id",
  "issues.issue.label",
  "issues.issue.title",
  "issues.issue.url",
  "issues.top.complete",
  "issues.top.issues",
  "issues.top.notes",
  "issues.top.ok",
  "sales.sale.fee",
  "sales.sale.id",
  "sales.sale.marketplace",
  "sales.sale.price",
  "sales.sale.ship_by",
  "sales.sale.shipped",
  "sales.sale.shipping",
  "sales.sale.sku",
  "sales.sale.sold_at",
  "sales.sale.title",
  "sales.source.count",
  "sales.source.error",
  "sales.source.ok",
  "sales.top.ok",
  "sales.top.sales",
  "sales.top.sources"
]);
const CONTRACT_FIELD_LIST_HASH = crypto.createHash("sha256").update(JSON.stringify(EMPIRE_CONTRACT_FIELDS), "utf8").digest("hex");
const EMPIRE_KEY_OFF_ERROR = "Empire OS access is off: set EMPIRE_SHARED_KEY in Boss Listers";
const EDIT_KEY_OFF_ERROR = "Empire OS edit access is off: set EMPIRE_EDIT_KEY in Boss Listers";
const BUDDY_KEY_OFF_ERROR = "Buddy browser access is off: set EMPIRE_BOSSLISTERS_BUDDY_KEY in Boss Listers";

function header(request, name) {
  if (request?.headers && typeof request.headers.get === "function") return request.headers.get(name) || "";
  const headers = request?.headers || request || {};
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  const value = key ? headers[key] : "";
  return Array.isArray(value) ? String(value[0] || "") : String(value || "");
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
  if (!secureEqual(header(request, headerName), expected)) return { ok: false, status: 401, error: headerName.toLowerCase() === "x-empire-key" ? "Wrong X-Empire-Key" : "Unauthorized" };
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

function getCommitId(env = process.env) {
  const configured = env.BOSSLISTERS_COMMIT_ID || env.VERCEL_GIT_COMMIT_SHA || env.RENDER_GIT_COMMIT || env.SOURCE_VERSION || env.GIT_COMMIT;
  if (typeof configured === "string" && /^[a-f0-9]{7,40}$/i.test(configured)) return configured;
  try {
    const { execFileSync } = require("node:child_process");
    const value = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 500 }).trim();
    return /^[a-f0-9]{7,40}$/i.test(value) ? value : "unknown";
  } catch { return "unknown"; }
}

function contractVersion(env = process.env) {
  return { ok: true, version: EMPIRE_CONTRACT_VERSION, commitId: getCommitId(env), hash: CONTRACT_FIELD_LIST_HASH, fields: [...EMPIRE_CONTRACT_FIELDS] };
}

const lastGoodResponses = new Map();
async function readWithDeadline(key, load, fallback, { timeoutMs = 1300, now = () => Date.now() } = {}) {
  const task = Promise.resolve().then(load).then((data) => {
    const takenAt = new Date(now()).toISOString();
    lastGoodResponses.delete(key);
    lastGoodResponses.set(key, { data: structuredClone(data), takenAt });
    while (lastGoodResponses.size > 100) lastGoodResponses.delete(lastGoodResponses.keys().next().value);
    return { data, timedOut: false };
  }, () => ({ data: null, timedOut: false }));
  let timer;
  const result = await Promise.race([task, new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, timedOut: true }), timeoutMs); })]);
  clearTimeout(timer);
  if (result.data && !result.timedOut) return result.data;
  const saved = lastGoodResponses.get(key);
  const defaultData = typeof fallback === "function" ? fallback() : fallback;
  const base = structuredClone(saved?.data || defaultData);
  const note = result.timedOut ? "Live data exceeded the response deadline; returning the last available snapshot." : "Live data could not be refreshed; returning the last available snapshot.";
  const notes = Array.isArray(base.notes) ? base.notes : [];
  const sources = base.sources && typeof base.sources === "object" && !Array.isArray(base.sources)
    ? Object.fromEntries(Object.entries(base.sources).map(([name, state]) => [name, state && typeof state === "object" ? { ...state, ok: false, error: note } : state]))
    : base.sources;
  return {
    ...base,
    ...(sources ? { sources } : {}),
    complete: false,
    cachedAt: saved?.takenAt || new Date(now()).toISOString(),
    ...(saved ? { stale: true } : {}),
    notes: [...notes.filter((entry) => entry !== note), note],
    responseDeadlineMs: timeoutMs,
  };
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
  return /\b(password|passcode|verification code|one[- ]time code|otp|api[- ]?key|access token|refresh token|secret|credential|buyer\w*|customer\w*|personal data|personal information|email|phone|street address|shipping address)\b/i.test(text)
    || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)
    || /(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/.test(text)
    || /\b\d{1,6}\s+[\w.'-]+\s+(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way)\b/i.test(text);
}

function safeLabel(value, max = 120) {
  const text = String(value || "").replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  if (containsSensitiveText(text)) return "[redacted]";
  return text;
}

const newerEmpireFeatures = require("./empireContractFeatures");

module.exports = {
  ...newerEmpireFeatures,
  EMPIRE_CONTRACT_VERSION,
  EMPIRE_CONTRACT_FIELDS,
  CONTRACT_FIELD_LIST_HASH,
  getCommitId,
  contractVersion,
  readWithDeadline,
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
