// GET/POST/PATCH /api/channels/pinterest/boards — tenant-scoped boards and default selection.
const { requireSession } = require("../../../../lib/requireSession");
const pinterest = require("../../../../lib/pinterestTenant");

export default async function handler(req, res) {
  if (!["GET", "POST", "PATCH"].includes(req.method)) { res.setHeader("Allow", "GET, POST, PATCH"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (["POST", "PATCH"].includes(req.method) && session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can manage Pinterest boards." });
  res.setHeader("Cache-Control", "no-store");
  try {
    const mode = pinterest.pinterestEnvironment().mode;
    if (mode === "trial") {
      const warning = pinterest.trialWarning();
      return res.status(409).json({ ok: false, connected: false, boards: [], error: warning.detail, reasonCode: warning.reasonCode, fixUrl: warning.fixUrl });
    }
    if (req.method === "GET") {
      const data = await pinterest.listPinterestBoards(session.tenantId);
      if (!data.connected) return res.status(409).json({ ok: false, ...data });
      return res.status(200).json({ ok: true, ...data });
    }
    if (req.method === "PATCH") {
      const data = await pinterest.selectPinterestBoard(session.tenantId, req.body?.boardId, { userId: session.userId });
      return res.status(data.ok ? 200 : data.reasonCode === "not_connected" ? 409 : data.reasonCode === "invalid_board" ? 400 : 502).json(data);
    }
    const data = await pinterest.createPinterestBoard(session.tenantId, { name: req.body?.name, description: req.body?.description });
    return res.status(data.ok ? 201 : data.reasonCode === "not_connected" ? 409 : data.reasonCode === "invalid_board" ? 400 : data.reasonCode === "missing_board_write" ? 403 : 502).json(data);
  } catch (error) {
    const failure = pinterest.pinterestFailure(error, "Pinterest boards could not be read. Try again shortly.");
    return res.status(failure.statusCode).json({ ok: false, error: failure.detail, reasonCode: failure.reasonCode, ...(failure.fixUrl ? { fixUrl: failure.fixUrl } : {}) });
  }
}
