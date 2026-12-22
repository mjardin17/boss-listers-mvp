// pages/api/buddy/read.ts
// GET ?tool=inventory_summary|inventory_search|sales_recent&query=&days=
// Read-only window into Josh's data for Buddy Lounge (server to server, empire key).
// It cannot post or change anything; those only happen through confirm cards.

import type { NextApiRequest, NextApiResponse } from "next";
import { runTool } from "../../../lib/buddy/tools";
import { depsForTenant } from "../../../lib/buddy/server";

const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const READ_TOOLS = ["inventory_summary", "inventory_search", "sales_recent", "lounge_activity"];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;
  const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
  const tool = String(req.query.tool || "");
  if (!tenantId) return res.status(503).json({ ok: false, error: "Owner tenant is not set." });
  if (!READ_TOOLS.includes(tool)) return res.status(400).json({ ok: false, error: `tool must be one of ${READ_TOOLS.join(", ")}` });
  try {
    const { result } = await runTool(tool, { query: req.query.query, days: req.query.days, limit: req.query.limit }, depsForTenant(tenantId));
    return res.status(200).json({ ok: true, tool, result });
  } catch {
    return res.status(500).json({ ok: false, error: "Could not read that." });
  }
}
