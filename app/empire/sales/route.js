import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { empireJson, safeErrorStatus, readWithDeadline } = require("../../../lib/empireContract");
const { getEmpireTenantId } = require("../../../lib/empireContract");
const { getSales } = require("../../../lib/empireRoutes");

export const runtime = "nodejs";
const emptySales = () => ({
  ok: false,
  complete: false,
  sales: [],
  sources: { ebay: { ok: false, complete: false }, otherSites: { ok: false, complete: false } },
  needsShipping: [],
  notes: ["Connected sales data could not be verified."],
});

export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson({ ...emptySales(), error: auth.error }, auth.status);
  try {
    const tenantId = getEmpireTenantId();
    const result = await readWithDeadline(`empire-sales:${tenantId}`, getSales, emptySales);
    return empireJson(result);
  } catch (error) {
    return empireJson({ ...emptySales(), error: "Connected sales data could not be read." }, safeErrorStatus(error));
  }
}
