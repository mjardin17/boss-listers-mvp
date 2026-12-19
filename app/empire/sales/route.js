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
  sources: { ebay: { ok: false, count: 0, error: "Sales data could not be verified." }, otherSites: { ok: false, count: 0, error: "Sales data could not be verified." } },
  needsShipping: [],
  notes: ["Connected sales data could not be verified."],
});

export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson({ ...emptySales(), error: auth.error }, auth.status);
  let days = 30;
  try {
    const requested = new URL(request.url).searchParams.get("days");
    if (requested !== null) {
      days = Number(requested);
      if (!Number.isInteger(days) || days < 1 || days > 90) return empireJson({ ...emptySales(), error: "days must be an integer from 1 to 90" }, 400);
    }
  } catch { return empireJson({ ...emptySales(), error: "Invalid request URL" }, 400); }
  try {
    const tenantId = getEmpireTenantId();
    const result = await readWithDeadline(`empire-sales:${tenantId}:${days}`, () => getSales(process.env, days), emptySales);
    return empireJson(result);
  } catch (error) {
    return empireJson({ ...emptySales(), error: "Connected sales data could not be read." }, safeErrorStatus(error));
  }
}
