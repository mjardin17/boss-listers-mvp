const { requireSession } = require("../../../lib/requireSession");
const { getConnectionHealth } = require("../../../lib/connectionKeeper");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const { loadConnectionProof } = require("../../../lib/connectionProof");

  if (req.query.proof === "1") {
    const proof = await loadConnectionProof(session.tenantId, session.userId, { env: process.env });
    return res.status(200).json({ ok: true, checkedAt: new Date().toISOString(), ...proof });
  }

  // Scheduled auto-reconnect: on the owner's hourly check, refresh every
  // platform token before it expires (marketplace connectors and social
  // OAuth with the owner's user id). Health is still the authority — an
  // auto-reconnect problem never breaks this response.
  let autoReconnect = null;
  if (session.tenantId && session.tenantId === process.env.PLATFORM_OWNER_TENANT_ID) {
    try {
      const { refresh } = require("../../../lib/buddy/autoReconnect");
      const db = require("@supabase/supabase-js").createClient(
        process.env.SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY,
      );
      autoReconnect = await refresh(db, session.tenantId, { userId: session.userId, request: fetch });
    } catch {
      autoReconnect = null;
    }
  }

  const [result, proof] = await Promise.all([
    getConnectionHealth(session.tenantId, process.env, session.userId),
    loadConnectionProof(session.tenantId, session.userId, { env: process.env }),
  ]);
  return res.status(200).json({ ok: true, checkedAt: new Date().toISOString(), autoReconnect, ...proof, ...result });
}
