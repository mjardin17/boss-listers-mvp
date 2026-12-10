// pages/api/dropship/find.js
// Report-only product search. Does not save, list, or order anything.

const { requireOwnerSession } = require("../../../lib/requireSession");
const { findDropshipProducts } = require("../../../lib/dropship/finder");
const { rememberFinds } = require("../../../lib/dropship/recent");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const query = req.body && (req.body.query || req.body.q);
  try {
    const report = await findDropshipProducts({ query, env: process.env, pauseMs: 400 });
    if (!report.ok) return res.status(400).json(report);
    rememberFinds(report.results);
    return res.status(200).json(report);
  } catch (err) {
    console.error("[dropship/find]", err.message);
    return res.status(502).json({ ok: false, error: "The finder could not finish that search" });
  }
}
