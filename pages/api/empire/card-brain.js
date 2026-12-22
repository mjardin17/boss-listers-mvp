import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// GET /empire/card-brain (rewritten from /empire/card-brain in next.config.js).
// Read-only report of confirmed Card Brain lessons for Empire OS:
// counts and plain lessons ONLY — no photos and no private prices.
// Protected by X-Empire-Key (same contract as all other /empire/* routes).

const { loadEnvConfig } = require("@next/env");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { getEmpireTenantId } = require("../../../lib/empireContract");
const { getCardBrain } = require("../../../lib/empireRoutes");

const emptyCardBrain = () => ({ ok: false, complete: false, counts: { total: 0, confirmed: 0, needs_review: 0 }, confirmed_lessons: [], cards: [], notes: ["Card Brain saved data could not be verified."] });

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ...emptyCardBrain(), error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;
  loadEnvConfig(process.cwd());
  try {
    const tenantId = getEmpireTenantId(process.env);
    if (!tenantId) return res.status(503).json({ ...emptyCardBrain(), error: "PLATFORM_OWNER_TENANT_ID is not set" });
    const body = await getCardBrain(process.env);
    res.setHeader("Cache-Control", "no-store");
    return res.status(body.complete ? 200 : 503).json(body);
  } catch {
    return res.status(503).json({ ...emptyCardBrain(), error: "Card Brain saved data could not be read." });
  }
}
