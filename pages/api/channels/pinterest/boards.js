// GET/POST /api/channels/pinterest/boards — list or create boards for this tenant.
const { requireSession } = require("../../../../lib/requireSession");
const pinterest = require("../../../../lib/pinterestTenant");

async function pinterestRequest(url, options, fetchImpl = fetch) {
  const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(15_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error?.message || `Pinterest API returned HTTP ${response.status}.`);
  return data;
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (req.method === "POST" && session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can create a Pinterest board." });
  try {
    const credentials = await pinterest.refreshPinterestCredentialsIfNeeded(session.tenantId);
    if (!credentials?.accessToken) return res.status(409).json({ ok: false, error: "Connect Pinterest before managing boards." });
    const environment = pinterest.pinterestEnvironment();
    const base = environment.apiBase;
    const headers = { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" };
    if (req.method === "GET") {
      const data = await pinterestRequest(`${base}/boards?page_size=100`, { headers });
      const boards = (data.items || data.data || []).map((board) => ({ id: String(board.id), name: board.name, description: board.description || "", privacy: board.privacy || "PUBLIC" }));
      return res.status(200).json({ ok: true, boards, bookmark: data.bookmark || null });
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!name || name.length > 50) return res.status(400).json({ ok: false, error: "Board name must be 1–50 characters." });
    const description = typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 500) : "";
    const board = await pinterestRequest(`${base}/boards`, { method: "POST", headers, body: JSON.stringify({ name, description, privacy: "PUBLIC" }) });
    return res.status(201).json({ ok: true, board: { id: String(board.id), name: board.name, description: board.description || "", privacy: board.privacy || "PUBLIC" } });
  } catch (error) {
    console.error("[pinterest/boards]", error.message);
    return res.status(502).json({ ok: false, error: error.message || "Pinterest board request failed." });
  }
}
