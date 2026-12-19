import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { empireJson, contractVersion } = require("../../../lib/empireContract");
export const runtime = "nodejs";
export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson({ ...contractVersion(), ok: false, error: auth.error }, auth.status);
  return empireJson(contractVersion());
}
