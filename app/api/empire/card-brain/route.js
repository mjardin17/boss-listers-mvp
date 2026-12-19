import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireEmpireKey } = require("../../../../lib/requireEmpireKey");
const { empireJson, readWithDeadline, getEmpireTenantId } = require("../../../../lib/empireContract");
const { getCardBrain } = require("../../../../lib/empireRoutes");
export const runtime = "nodejs";
const emptyCardBrain = () => ({ ok: false, complete: false, counts: { total: 0, confirmed: 0, needs_review: 0 }, confirmed_lessons: [], cards: [], notes: ["Card Brain saved data could not be verified."] });
export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson({ ...emptyCardBrain(), error: auth.error }, auth.status);
  try {
    const tenantId = getEmpireTenantId();
    return empireJson(await readWithDeadline(`empire-card-brain:${tenantId}`, getCardBrain, emptyCardBrain));
  } catch {
    return empireJson({ ...emptyCardBrain(), error: "Card Brain saved data could not be read." }, 503);
  }
}
