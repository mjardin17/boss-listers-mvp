// GET /api/channels/whatnot/orders. Read-only view of this tenant's orders.
// Buyer names, IDs, addresses and other customer fields are intentionally omitted.
const { requireSession } = require("../../../../lib/requireSession");
const { WhatnotConnector } = require("../../../../lib/channels/WhatnotConnector");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit || 25), 10) || 25));
  try {
    const orders = await new WhatnotConnector().importOrders({ tenantId: session.tenantId, maxPages: 1, pageSize: limit });
    return res.status(200).json({ ok: true, orders });
  } catch (error) {
    const status = error.statusCode === 401 || error.statusCode === 403 ? 200 : error.statusCode || 502;
    return res.status(status).json({ ok: false, error: status === 200 ? "Whatnot needs reconnecting. Use Connected Accounts to replace the token." : "Could not read Whatnot orders right now." });
  }
}
