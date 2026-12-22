// Shared auth adapter for both App Router (verdict returned) and Pages API
// handlers (response written, boolean returned). Never echoes supplied keys.
const { checkEmpireKey, checkEmpireEditKey, checkBuddyKey, empireJson } = require("./empireContract");

function isResponseLike(value) {
  return Boolean(value && typeof value.status === "function" && typeof value.json === "function");
}

function authorize(request, second, checker) {
  const res = isResponseLike(second) ? second : null;
  const env = res ? process.env : (second || process.env);
  const verdict = checker(request, env);
  if (!res) return verdict;
  if (!verdict.ok) {
    res.status(verdict.status).json({ ok: false, error: verdict.error });
    return false;
  }
  return true;
}

function requireEmpireKey(request, envOrResponse = process.env) {
  return authorize(request, envOrResponse, checkEmpireKey);
}
function requireEmpireEditKey(request, envOrResponse = process.env) {
  return authorize(request, envOrResponse, checkEmpireEditKey);
}
function requireBuddyKey(request, envOrResponse = process.env) {
  return authorize(request, envOrResponse, checkBuddyKey);
}
function authFailure(verdict) {
  return empireJson({ ok: false, error: verdict.error }, verdict.status);
}

module.exports = { requireEmpireKey, requireEmpireEditKey, requireBuddyKey, authFailure };
