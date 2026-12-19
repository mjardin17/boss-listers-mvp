const { requireEmpireKey, authFailure } = require("../../../lib/requireEmpireKey");
const { empireJson, safeErrorStatus } = require("../../../lib/empireContract");
const { getIssues } = require("../../../lib/empireRoutes");

export const runtime = "nodejs";
export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return authFailure(auth);
  try { return empireJson(await getIssues()); }
  catch (error) { return empireJson({ ok: false, error: "Connected issue data could not be read.", issues: [], sources: [{ status: "unavailable", note: "The connected issue store could not be queried." }] }, safeErrorStatus(error)); }
}
