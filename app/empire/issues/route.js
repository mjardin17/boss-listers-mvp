import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { empireJson, safeErrorStatus, readWithDeadline, getEmpireTenantId } = require("../../../lib/empireContract");
const { getIssues } = require("../../../lib/empireRoutes");

export const runtime = "nodejs";
const emptyIssues = () => ({ ok: false, complete: false, issues: [], sources: [], notes: ["Connected issue data could not be verified."] });

export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson({ ...emptyIssues(), error: auth.error }, auth.status);
  try {
    const tenantId = getEmpireTenantId();
    const result = await readWithDeadline(`empire-issues:${tenantId}`, getIssues, emptyIssues);
    return empireJson(result);
  } catch (error) {
    return empireJson({ ...emptyIssues(), error: "Connected issue data could not be read." }, safeErrorStatus(error));
  }
}
