const { empireJson } = require("../../../../lib/empireContract");
const { handleUndoRequest } = require("../../../../lib/empireRoutes");
export const runtime = "nodejs";
export async function POST(request) {
  const result = await handleUndoRequest(request);
  return empireJson(result.body, result.status);
}
