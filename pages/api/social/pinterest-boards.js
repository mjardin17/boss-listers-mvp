// GET /api/social/pinterest-boards
// Lists the connected Pinterest account's boards so a Pin can be given a real board id.
// Missing app keys or no connection is a normal empty state, not an error page.

const { requireOwnerSession } = require("../../../lib/requireSession");
const { getConnectedAccount } = require("../../../lib/socialAccount");
const { listPinterestBoards } = require("../../../lib/social/extraPlatforms");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;

  const configured = Boolean(process.env.PINTEREST_CLIENT_ID && process.env.PINTEREST_CLIENT_SECRET);
  if (!configured) {
    return res.status(200).json({ ok: true, configured: false, connected: false, boards: [], note: "Pinterest is not configured (set PINTEREST_CLIENT_ID and PINTEREST_CLIENT_SECRET)" });
  }
  let account = null;
  try {
    account = await getConnectedAccount(session.userId, "pinterest");
  } catch (err) {
    console.warn("[api/social/pinterest-boards]", err.message);
  }
  if (!account) {
    return res.status(200).json({ ok: true, configured: true, connected: false, boards: [], note: "Connect Pinterest first" });
  }
  try {
    const boards = await listPinterestBoards(account.accessToken);
    return res.status(200).json({ ok: true, configured: true, connected: true, boards });
  } catch (err) {
    return res.status(200).json({ ok: false, configured: true, connected: true, boards: [], error: err.message });
  }
}
