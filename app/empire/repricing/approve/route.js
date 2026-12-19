const { empireJson } = require("../../../../lib/empireContract");
const { handleDecisionRequest } = require("../../../../lib/empireRoutes");
export const runtime = "nodejs";
export async function POST(request) {
  const result = await handleDecisionRequest(request, "repricing", "approve");
  return empireJson(result.body, result.status);
}
