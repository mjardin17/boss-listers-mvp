import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { empireJson } = require("../../../lib/empireContract");
export const runtime = "nodejs";
export async function GET() {
  return empireJson({ ok: true, status: "healthy", details: { problems: [] } });
}
