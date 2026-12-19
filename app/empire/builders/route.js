const { requireEmpireKey, requireEmpireEditKey, authFailure } = require("../../../lib/requireEmpireKey");
const { empireJson, safeErrorStatus } = require("../../../lib/empireContract");
const { listBuilders, createBuilder } = require("../../../lib/empireRoutes");

export const runtime = "nodejs";
export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return authFailure(auth);
  try { return empireJson(await listBuilders()); }
  catch (error) { return empireJson({ ok: false, error: "Saved builder data could not be read.", builders: [], chats: [], notes: ["Buddy saved chats or builder records are not available."] }, safeErrorStatus(error)); }
}
export async function POST(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return authFailure(auth);
  const edit = requireEmpireEditKey(request);
  if (!edit.ok) return authFailure(edit);
  let body;
  try { body = await request.json(); } catch { return empireJson({ ok: false, error: "Invalid JSON body." }, 400); }
  try {
    const result = await createBuilder(body);
    return empireJson(result.body, result.status);
  } catch { return empireJson({ ok: false, error: "Builder request could not be saved." }, safeErrorStatus()); }
}
