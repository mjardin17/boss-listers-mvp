const { requireEmpireKey, requireEmpireEditKey } = require("../../../../lib/requireEmpireKey");
const { empireJson } = require("../../../../lib/empireContract");
const { decide } = require("../../../../lib/empireRoutes");
export const runtime = "nodejs";
export async function POST(request) {
  const shared = requireEmpireKey(request); if (!shared.ok) return empireJson({ ok: false, error: shared.error, applied: false }, shared.status);
  const edit = requireEmpireEditKey(request); if (!edit.ok) return empireJson({ ok: false, error: edit.error, applied: false }, edit.status);
  let body; try { body = await request.json(); } catch { return empireJson({ ok: false, error: "Invalid JSON body", applied: false }, 400); }
  const id = body.id ?? body.decision_id;
  if (typeof id !== "string" || id.length > 80 || !id) return empireJson({ ok: false, error: "Decision id must be a string of at most 80 characters", applied: false }, 400);
  try { const result = await decide("repricing", "approve", id); return empireJson(result.body, result.status); }
  catch { return empireJson({ ok: false, error: "Decision could not be recorded", applied: false }, 502); }
}
