// pages/api/empire/messages/[decision].js
// POST send|discard { id, body? } — the outside screen's one-tap Send or
// Discard for a prepared buyer reply, gated by the distinct X-Edit-Key. The
// POST itself is the tap: an edit-key holder sends exactly the words shown and
// approved here, and the send still goes through the standard approval guards.
const { checkEditKey } = require("../../../../lib/readOnlyFeed");
const {
  SEND_CONFIRMATION,
  checkApproveAllowed,
  checkSendAllowed,
} = require("../../../../lib/assistant/approval");
const { addAudit, getDraft, updateDraft } = require("../../../../lib/assistant/store");
const { sendReply } = require("../../../../lib/assistant/outbound");
const { API_SEND_STORES } = require("../../../../lib/assistant/sources/recipients");
const { getEbayAccessToken } = require("../../../../lib/assistant/sources/ebay");
const { STORE_BY_ID } = require("../../../../lib/assistant/stores/registry");
const { sameWords } = require("../../../../lib/assistant/approval");

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const check = checkEditKey(req.headers);
  if (!check.ok) return res.status(check.status).json(check);
  if (process.env.READ_FEED_KEY?.trim() === process.env.EDIT_FEED_KEY?.trim()) return res.status(503).end();
  const action = req.query.decision;
  const id = typeof req.body?.id === "string" ? req.body.id : "";
  if (!["send", "discard"].includes(action) || !id) return res.status(400).end();
  try {
    const draft = await getDraft(id);
    if (!draft) return res.status(404).json({ ok: false, error: "That reply is no longer here." });
    if (action === "discard") {
      const updated = await updateDraft(id, { status: "discarded", sendError: null });
      await addAudit({
        action: "discard-draft",
        source: draft.source,
        detail: "Draft discarded from the outside screen.",
        ok: true,
      });
      return res.json({
        ok: true,
        state: "discarded",
        message: "Thrown away. Nothing was sent.",
        draft: updated,
      });
    }
    if (draft.status === "sent")
      return res.status(409).json({ ok: false, error: "This reply was already sent." });
    if (!API_SEND_STORES.includes(draft.source)) {
      const label = STORE_BY_ID[draft.source]?.label || draft.source;
      return res
        .status(409)
        .json({ ok: false, error: `${label} has no buyer-message API; copy the reply and send it there.` });
    }
    // The words to send: the caller's body only if it matches what was already
    // approved, otherwise the draft's own body. A changed body goes back as a
    // conflict so a screen can never silently alter the words.
    const body = typeof req.body?.body === "string" && req.body.body.trim() ? req.body.body : draft.body;
    if (draft.status === "approved" && draft.approvedBody && !sameWords(draft.approvedBody, body)) {
      return res
        .status(409)
        .json({ ok: false, error: "The words changed since approval. Send the approved words or re-draft." });
    }
    const approveCheck = checkApproveAllowed(draft, body);
    if (!approveCheck.ok) return res.status(409).json({ ok: false, error: approveCheck.reason });
    const approved = await updateDraft(id, {
      status: "approved",
      body,
      approvedBody: body,
      approvedAt: new Date().toISOString(),
      editedByUser: !sameWords(draft.body, body),
      sendError: null,
    });
    const sendCheck = checkSendAllowed(approved, body, SEND_CONFIRMATION);
    if (!sendCheck.ok) return res.status(409).json({ ok: false, error: sendCheck.reason });
    let ebayToken;
    if (approved.source === "ebay") {
      const token = await getEbayAccessToken();
      if (!token.token) {
        await updateDraft(id, { sendError: token.reason });
        return res.status(409).json({ ok: false, error: token.reason });
      }
      ebayToken = token.token;
    }
    const result = await sendReply(approved, body, { ebayToken });
    await addAudit({
      action: "send-draft",
      source: approved.source,
      detail: result.ok ? `Reply sent from the outside screen.` : `Not sent: ${result.detail}`,
      ok: result.ok,
    });
    if (!result.ok) {
      const updated = await updateDraft(id, { sendError: result.detail });
      return res.status(502).json({ ok: false, error: result.detail, draft: updated });
    }
    const updated = await updateDraft(id, {
      status: "sent",
      body,
      sentAt: new Date().toISOString(),
      sendError: null,
    });
    return res.json({ ok: true, state: "sent", message: result.detail, draft: updated });
  } catch (error) {
    return res
      .status(502)
      .json({
        ok: false,
        error: `The send did not go through: ${String(error?.message || error).slice(0, 140)}`,
      });
  }
}
