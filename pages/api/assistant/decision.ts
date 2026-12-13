// pages/api/assistant/decision.ts
// POST { action, draftId, body, confirmation } → the owner's OK button.
//
//   action "approve"  — the owner is happy with the words. The assistant
//                       learns the way they write and notes any promise.
//   action "send"     — the owner pressed OK. This is the only thing that
//                       ever reaches a buyer, and it needs the confirmation
//                       word, an approved draft, and the same approved words.
//   action "discard"  — throw the draft away. Nothing was sent.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import {
  APPROVE_CONFIRMATION,
  SEND_CONFIRMATION,
  checkApproveAllowed,
  checkSendAllowed,
  sameWords,
} from "../../../lib/assistant/approval";
import {
  addAudit,
  addVoiceSample,
  getDraft,
  loadPromises,
  makeId,
  savePromise,
  saveVoiceProfile,
  updateDraft,
} from "../../../lib/assistant/store";
import { learnVoiceProfile } from "../../../lib/assistant/voiceProfile";
import { extractPromises } from "../../../lib/assistant/promiseTracker";
import { getEbayAccessToken } from "../../../lib/assistant/sources/ebay";
import { sendReply } from "../../../lib/assistant/outbound";
import { API_SEND_STORES } from "../../../lib/assistant/sources/recipients";
import { STORE_BY_ID } from "../../../lib/assistant/stores/registry";

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return fail(res, 405, "Method not allowed");
  }
  const session = await requireOwner(req, res);
  if (!session) return;

  const body = req.body || {};
  const action = trimmed(body.action);
  const draftId = trimmed(body.draftId);
  const text = typeof body.body === "string" ? body.body : "";
  const confirmation = trimmed(body.confirmation);

  if (!action) return fail(res, 400, "Say what should happen.");
  if (!draftId) return fail(res, 400, "Choose the reply.");

  try {
    const draft = await getDraft(draftId);
    if (!draft) return fail(res, 404, "That reply is no longer here.");

    if (action === "discard") {
      const updated = await updateDraft(draftId, { status: "discarded", sendError: null });
      await addAudit({
        action: "discard-draft",
        source: draft.source,
        detail: `Draft thrown away for ${draft.to || "the buyer"}.`,
        ok: true,
      });
      return ok(res, { draft: updated, message: "Thrown away. Nothing was sent." });
    }

    // Saving edited words keeps the reply a draft: it still needs Approve and
    // then the OK to send. Nothing leaves the app here.
    if (action === "save") {
      if (!text.trim()) return fail(res, 400, "There is nothing to save.");
      const updated = await updateDraft(draftId, {
        status: "draft",
        body: text,
        editedByUser: !sameWords(text, draft.body),
        approvedBody: null,
        approvedAt: null,
        sendError: null,
      });
      return ok(res, { draft: updated, message: "Saved. Approve it, then press OK to send." });
    }

    if (action === "approve") {
      if (confirmation !== APPROVE_CONFIRMATION) {
        return fail(res, 400, "Approving needs the OK button.");
      }
      const check = checkApproveAllowed(draft, text);
      if (!check.ok) return fail(res, 409, check.reason);

      const updated = await updateDraft(draftId, {
        status: "approved",
        body: text,
        approvedBody: text,
        approvedAt: new Date().toISOString(),
        editedByUser: text.trim() !== draft.body.trim(),
        sendError: null,
      });

      // Learn the way the owner writes from the words they approved.
      const samples = await addVoiceSample(text);
      const profile = learnVoiceProfile(samples);
      await saveVoiceProfile(profile);

      // Note anything they promised in this reply.
      const now = new Date();
      const existing = await loadPromises();
      const found = extractPromises(text, now);
      const created = [];
      for (const promise of found) {
        const duplicate = existing.find(
          (row) => row.source === draft.source && row.description === promise.description,
        );
        if (duplicate) continue;
        const record = await savePromise({
          id: makeId("promise"),
          source: draft.source,
          buyer: draft.to || "",
          kind: promise.kind,
          description: promise.description,
          dueDate: promise.dueDate,
          amount: promise.amount,
          status: "open",
          sourceMessageId: draft.messageId,
          draftId: draft.id,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        });
        created.push(record);
      }

      await addAudit({
        action: "approve-draft",
        source: draft.source,
        detail: `Reply approved for ${draft.to || "the buyer"}; ${created.length} promise(s) noted.`,
        ok: true,
      });

      return ok(res, {
        draft: updated,
        voice: profile,
        promises: created,
        message: "Approved. It is not sent until you press OK to send.",
      });
    }

    if (action === "send") {
      const check = checkSendAllowed(draft, text, confirmation);
      if (!check.ok) return fail(res, 409, check.reason);

      // A store with no send API cannot be sent to from here. The page
      // shows "Copy reply" and "Open on site" for those.
      if (!API_SEND_STORES.includes(draft.source)) {
        const label = STORE_BY_ID[draft.source]?.label || draft.source;
        await addAudit({
          action: "send-draft",
          source: draft.source,
          detail: `Not sent: ${label} has no buyer-message API.`,
          ok: false,
        });
        return fail(
          res,
          409,
          `${label} has no buyer-message API, so the reply cannot be sent from here. Copy the text and send it on ${label}.`,
        );
      }

      let ebayToken: string | undefined;
      if (draft.source === "ebay") {
        const token = await getEbayAccessToken();
        if (!token.token) {
          await addAudit({
            action: "send-draft",
            source: draft.source,
            detail: `Not sent: ${token.reason}`,
            ok: false,
          });
          return fail(res, 409, token.reason);
        }
        ebayToken = token.token;
      }

      const result = await sendReply(draft, text, { ebayToken });
      await addAudit({
        action: "send-draft",
        source: draft.source,
        detail: result.ok ? `Reply sent to ${draft.to || "the buyer"}.` : `Not sent: ${result.detail}`,
        ok: result.ok,
      });

      if (!result.ok) {
        const updated = await updateDraft(draftId, { sendError: result.detail });
        return res.status(502).json({ ok: false, error: result.detail, draft: updated });
      }

      const updated = await updateDraft(draftId, {
        status: "sent",
        body: text,
        sentAt: new Date().toISOString(),
        sendError: null,
      });
      return ok(res, { draft: updated, message: result.detail });
    }

    return fail(res, 400, "That is not something the assistant knows how to do.");
  } catch (error: any) {
    return fail(res, 500, `That did not work: ${String(error?.message || error).slice(0, 180)}`);
  }
}
