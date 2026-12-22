// pages/api/research/sellability.js
// POST { title, brand? } -> can / can't sell check (owner session). Research only: nothing is posted or listed.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { checkSellability } = require("../../../lib/research/sellability");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const title = req.body && req.body.title;
  const brand = req.body && req.body.brand;
  if (!String(title || "").trim() && !String(brand || "").trim()) return res.status(400).json({ ok: false, error: "Type a product or brand to check" });
  try {
    const check = await checkSellability({ title, brand });
    if (!check.ok) return res.status(400).json(check);
    return res.status(200).json({ ok: true, check });
  } catch (err) {
    console.error("[research/sellability]", err.message);
    return res.status(502).json({ ok: false, error: "The sell check could not finish" });
  }
}
