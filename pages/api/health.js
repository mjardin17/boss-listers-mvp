// GET /api/health
// Render's healthCheckPath (render.yaml). Answers 200 while the app can write
// its data directory, 503 when it cannot: the original liveness meaning. The
// body also reports the database and (with a signed-in session only) each store
// connection as ok / needs_reconnect / down. Secrets, tokens and upstream error
// text are never included. See lib/health.js.
//
// Public on purpose: Render and uptime monitors call it without a login. The
// store list is withheld unless the caller is signed in.

const fs = require("fs");
const { resolveSession } = require("../../lib/supabaseAuth");
const { buildHealthReport } = require("../../lib/health");
const { rest } = require("../../lib/supabaseRest");
const { listHealth } = require("../../lib/channels/connectionHealthStore");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  res.setHeader("Cache-Control", "no-store");
  // Check write access to persistent disk
  const dataDir = process.env.DATA_DIR || 'data';
  try {
    await fs.promises.access(dataDir, fs.constants.W_OK);
  } catch {
    // Liveness checks must not initialize or mutate the application data directory.
    return res.status(503).json({ ok: false, error: 'Data directory is not writable or does not exist' });
  }

  const header = (req.headers && req.headers.authorization) || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  let session = null;
  if (token) {
    try {
      session = await resolveSession(process.env, token);
    } catch {
      session = null;
    }
  }

  try {
    const report = await buildHealthReport({ env: process.env, session, rest, listHealth });
    return res.status(report.ok ? 200 : 503).json(report);
  } catch (err) {
    console.error("[api/health]", err.message);
    return res.status(503).json({ ok: false, app: { status: "ok" }, database: { status: "down" } });
  }
}
