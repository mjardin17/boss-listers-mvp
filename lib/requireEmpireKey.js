const { checkEmpireKey, checkEmpireEditKey, checkBuddyKey, empireJson } = require("./empireContract");

// This guard intentionally returns a small verdict rather than throwing: API
// handlers can map it to JSON without ever interpolating a supplied secret.
function requireEmpireKey(request, env = process.env) {
  return checkEmpireKey(request, env);
}

function requireEmpireEditKey(request, env = process.env) {
  return checkEmpireEditKey(request, env);
}

function requireBuddyKey(request, env = process.env) {
  return checkBuddyKey(request, env);
}

function authFailure(verdict) {
  return empireJson({ ok: false, error: verdict.error }, verdict.status);
}

module.exports = { requireEmpireKey, requireEmpireEditKey, requireBuddyKey, authFailure };
