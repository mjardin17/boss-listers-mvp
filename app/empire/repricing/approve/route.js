import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { empireJson } = require("../../../../lib/empireContract");
const { handleDecisionRequest } = require("../../../../lib/empireRoutes");
export const runtime = "nodejs";
export async function POST(request) {
  const result = await handleDecisionRequest(request, "repricing", "approve");
  return empireJson(result.body, result.status);
}
