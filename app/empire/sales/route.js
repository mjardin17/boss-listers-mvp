const { requireEmpireKey, authFailure } = require("../../../lib/requireEmpireKey");
const { empireJson, safeErrorStatus } = require("../../../lib/empireContract");
const { getSales } = require("../../../lib/empireRoutes");

export const runtime = "nodejs";
export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return authFailure(auth);
  try { return empireJson(await getSales()); }
  catch (error) { return empireJson({ ok: false, error: "Connected sales data could not be read.", sales: [], sources: [{ status: "unavailable", note: "The connected sales store could not be queried." }] }, safeErrorStatus(error)); }
}
