// GET /api/shelfline/settings — return whether Shelfline is configured (URL/key never returned)
// PUT /api/shelfline/settings — save Shelfline URL and key (never shown after saving)
import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { readStoredSettings, writeStoredSettings, isConfigured, loadStoredSettingsIntoEnv } = require("../../../lib/shelflineClient");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "PUT") {
    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    if (req.method === "GET") {
      const stored = await readStoredSettings();
      const env = { ...process.env, _shelflineStored: stored };
      loadStoredSettingsIntoEnv(env);
      return res.status(200).json({
        ok: true,
        configured: isConfigured(env),
        hasUrl: Boolean(stored.url || process.env.SHELFLINE_URL),
        hasKey: Boolean(stored.key || process.env.SHELFLINE_KEY),
        // Never return the actual URL or key values.
      });
    }

    const body = req.body || {};
    const { url, key } = body;
    if (url !== undefined && typeof url !== "string") {
      return res.status(400).json({ ok: false, error: "url must be a string." });
    }
    if (key !== undefined && typeof key !== "string") {
      return res.status(400).json({ ok: false, error: "key must be a string." });
    }
    await writeStoredSettings({ url: url || "", key: key || "" });
    // Reload into process.env so the Shelfline client picks it up immediately.
    loadStoredSettingsIntoEnv(process.env);
    return res.status(200).json({ ok: true, configured: isConfigured(process.env) });
  } catch (error) {
    console.error("[shelfline/settings]", error.message);
    return res.status(500).json({ ok: false, error: "Shelfline settings operation failed." });
  }
}
