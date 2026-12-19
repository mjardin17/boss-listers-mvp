import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { empireJson, safeErrorStatus, readWithDeadline, getEmpireTenantId } = require("../../../lib/empireContract");
const { listBuilders, createBuilder } = require("../../../lib/empireRoutes");

export const runtime = "nodejs";
function builderError(message, status = "failed") {
  return { ok: false, builderOk: false, stage: status, chat: null, prompt: "", reply: "", message, error: message, sent: false, runId: null };
}
const emptyBuilders = () => ({ ok: false, complete: false, builders: [], chats: [], notes: ["Saved builder data could not be verified."] });

export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson({ ...emptyBuilders(), error: auth.error }, auth.status);
  try {
    const tenantId = getEmpireTenantId();
    return empireJson(await readWithDeadline(`empire-builders:${tenantId}`, listBuilders, emptyBuilders));
  } catch {
    return empireJson({ ...emptyBuilders(), error: "Saved builder data could not be read." }, safeErrorStatus());
  }
}

export async function POST(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return empireJson(builderError(auth.error), auth.status);
  let body;
  try { body = await request.json(); } catch { return empireJson(builderError("Invalid JSON body."), 400); }
  try {
    const result = await createBuilder(body);
    const output = result.status >= 400 ? { ...result.body, error: result.body.error || result.body.message } : result.body;
    return empireJson(output, result.status);
  } catch {
    return empireJson(builderError("Builder request could not be completed."), safeErrorStatus());
  }
}
