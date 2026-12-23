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
  if (!["GET", "POST", "PATCH"].includes(req.method)) { res.setHeader("Allow", "GET, POST, PATCH"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (["POST", "PATCH"].includes(req.method) && session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can manage Pinterest boards." });
  try {
    const credentials = await pinterest.refreshPinterestCredentialsIfNeeded(session.tenantId);
    if (!credentials?.accessToken) return res.status(409).json({ ok: false, error: "Connect Pinterest before managing boards." });
    const environment = pinterest.pinterestEnvironment();
    const base = environment.apiBase;
    const headers = { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" };
    if (req.method === "GET") {
      const data = await pinterestRequest(`${base}/boards?page_size=100`, { headers });
      const boards = (data.items || data.data || []).map((board) => ({ id: String(board.id), name: board.name, description: board.description || "", privacy: board.privacy || "PUBLIC" }));
      return res.status(200).json({ ok: true, boards, selectedBoardId: credentials.selectedBoardId || null, bookmark: data.bookmark || null });
    }
    if (req.method === "PATCH") {
      const boardId = typeof req.body?.boardId === "string" ? req.body.boardId.trim() : "";
      if (!boardId) return res.status(400).json({ ok: false, error: "Choose a Pinterest board first." });
      const listed = await pinterestRequest(`${base}/boards/${encodeURIComponent(boardId)}`, { headers });
      if (!listed.id || String(listed.id) !== boardId) return res.status(400).json({ ok: false, error: "That board could not be verified for this account." });
      const updated = { ...credentials, selectedBoardId: boardId, selectedBoardName: listed.name || null };
      await pinterest.storePinterestCredentials(session.tenantId, credentials.connectedBy || session.userId, updated);
      return res.status(200).json({ ok: true, selectedBoardId: boardId, boardName: listed.name || null });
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
