// pages/api/google-visibility.js
// GET → the latest "what shoppers see on Google" results, written by scripts/google-visibility-check.js.
// Auth: owner session. Read-only.
const fs = require("fs");
const path = require("path");
const { requireOwnerSession } = require("../../lib/requireSession");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const file = path.join(process.cwd(), "data", "google-visibility.json");
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return res.status(200).json({ ok: true, ...data });
  } catch {
    return res.status(200).json({ ok: true, updatedAt: null, results: [], summary: null, note: "No Google check has run yet. It runs every 3 hours." });
  }
}
