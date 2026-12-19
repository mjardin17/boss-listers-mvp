import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireEmpireKey, requireEmpireEditKey } = require("../../../lib/requireEmpireKey");
const { empireJson, safeErrorStatus, readWithDeadline, getEmpireTenantId } = require("../../../lib/empireContract");
const { listBuilders, createBuilder } = require("../../../lib/empireRoutes");

export const runtime = "nodejs";
function builderError(message) { return { stage: "failed", reply: "", message, sent: false, runId: null }; }
const emptyBuilders = () => ({ ok: false, complete: false, builders: [], chats: [], notes: ["Saved builder data could not be verified."] });

export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson({ ...emptyBuilders(), error: auth.error }, auth.status);
  try {
    const tenantId = getEmpireTenantId();
    return empireJson(await readWithDeadline(`empire-builders:${tenantId}`, listBuilders, emptyBuilders));
  } catch (error) {
    return empireJson({ ...emptyBuilders(), error: "Saved builder data could not be read." }, safeErrorStatus(error));
  }
}

export async function POST(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson(builderError(auth.error), auth.status);
  const edit = requireEmpireEditKey(request);
  if (!edit.ok) return empireJson(builderError(edit.error), edit.status);
  let body;
  try { body = await request.json(); } catch { return empireJson(builderError("Invalid JSON body."), 400); }
  try {
    const result = await createBuilder(body);
    return empireJson(result.body, result.status);
  } catch { return empireJson(builderError("Builder request could not be completed."), safeErrorStatus()); }
}
