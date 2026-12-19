const { requireEmpireKey, authFailure } = require("../../../../lib/requireEmpireKey");
const { empireJson } = require("../../../../lib/empireContract");
const { getCardBrain } = require("../../../../lib/empireRoutes");
export const runtime = "nodejs";
export async function GET(request) {
  const auth = requireEmpireKey(request);
  if (!auth.ok) return authFailure(auth);
  try { return empireJson(await getCardBrain()); }
  catch { return empireJson({ ok: false, error: "Card Brain saved data could not be read.", cards: [] }, 503); }
}
