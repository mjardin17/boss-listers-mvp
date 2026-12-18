const { safeEqual } = require("../../../lib/storeReturn/apiKey");
const { runDropOfTheDay } = require("../../../lib/storeReturn/dropOfTheDay");
export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const expected = process.env.STORE_RETURN_CRON_SECRET;
  if (!expected) return res.status(503).json({ ok: false, error: "Store Return cron is not configured." });
  if (!safeEqual(req.headers["x-cron-secret"], expected)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try { return res.status(200).json({ ok: true, ...await runDropOfTheDay() }); }
  catch (error) { console.error("[store-return/cron]", error.message); return res.status(500).json({ ok: false, error: "Morning Store Return pass failed." }); }
}
