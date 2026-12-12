// pages/api/buddy/chat.ts
// POST { messages:[{role,text}], page } -> { reply, actions[], provider, savedLesson? }
// Read-only: the buddy can look things up but only PROPOSES posts and price
// changes. They run in /api/buddy/confirm when Josh presses Confirm.

import type { NextApiRequest, NextApiResponse } from "next";
import { buddyTurn, type ChatTurn } from "../../../lib/buddy/brain";
import { depsForTenant } from "../../../lib/buddy/server";
import { runTool } from "../../../lib/buddy/tools";
import { forwardLesson, loadLessons, loungeAllowsPaid, looksLikeCorrection, saveLesson } from "../../../lib/buddy/lessons";
import { AiUnavailableError, listLocalModels } from "../../../lib/assistant/providerRouter";
const { probeOllama } = require("../../../lib/localAi");

const { requireSession } = require("../../../lib/requireSession");
export const config = { maxDuration: 180 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;

  const raw = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const history: ChatTurn[] = raw
    .filter((m: any) => m && (m.role === "user" || m.role === "buddy") && typeof m.text === "string")
    .map((m: any) => ({ role: m.role, text: String(m.text).slice(0, 1500) }))
    .slice(-12);
  const lastUser = [...history].reverse().find((m) => m.role === "user");
  if (!lastUser) return res.status(400).json({ ok: false, error: "Say something first." });

  if (req.body?.mode === "morning_money") {
    try {
      const { result } = await runTool("morning_money", {}, depsForTenant(session.tenantId));
      const report: any = result;
      if (report?.error) return res.status(503).json({ ok: false, error: report.error });
      const sales = (report.sales || []).map((x: any) => `• ${x.marketplace || "Order"}: $${Number(x.total || 0).toFixed(2)}${x.at ? ` (${new Date(x.at).toLocaleString("en-US",{timeZone:"UTC"})} UTC)` : ""}`).join("\n") || "• No recorded sales yesterday.";
      const ship = (report.toShip || []).map((x: any) => `• ${x.marketplace || "Order"} ${x.id}: ${(x.items || []).join(", ") || "items not named"}`).join("\n") || "• No unshipped recent orders returned.";
      return res.status(200).json({ ok: true, reply: `Morning money · yesterday (UTC)\nSales: ${report.orders}; recorded revenue $${Number(report.revenue || 0).toFixed(2)}\n${sales}\n\nTo ship (from recent order records):\n${ship}\n\nOne thing to fix: ${report.oneFix || "No actionable issue found in current data."}\n\n${report.dataNote || ""}`, actions: [] });
    } catch { return res.status(503).json({ ok: false, error: "Morning sales/order data could not be read. No estimates were substituted." }); }
  }
  let savedLesson: string | null = null;
  const prior = history.slice(0, history.lastIndexOf(lastUser)).reverse().find((m) => m.role === "buddy");
  if (prior && looksLikeCorrection(lastUser.text)) {
    const { added } = saveLesson({ kind: "avoid", text: `Josh corrected me ("${prior.text.slice(0, 90)}"): ${lastUser.text}` });
    if (added) { savedLesson = added.text; void forwardLesson(added); }
  }

  let requestedModel = typeof req.body?.localModel === "string" ? req.body.localModel.trim().slice(0, 120) : "";
  const preferLocal = req.body?.preferLocal === true;
  try {
    if (preferLocal && !requestedModel) {
      const local = await probeOllama();
      requestedModel = local.reachable ? String(local.textModel || "") : "";
    }
    if (requestedModel) {
      const installed = await listLocalModels();
      if (!installed.includes(requestedModel)) return res.status(400).json({ ok: false, error: "That Ollama model is not installed on this server." });
    }
    const answer = await buddyTurn(
      history,
      { page: String(req.body?.page || "").slice(0, 120), lessons: loadLessons(), allowPaid: await loungeAllowsPaid() },
      depsForTenant(session.tenantId),
      requestedModel ? { localModel: requestedModel } : {},
    );
    return res.status(200).json({ ok: true, ...answer, savedLesson });
  } catch (error: unknown) {
    if (error instanceof AiUnavailableError) {
      return res.status(503).json({ ok: false, error: "No free model answered just now. Try again in a moment." });
    }
    if (requestedModel) return res.status(503).json({ ok: false, error: "The selected local model could not be reached. Check Ollama on the BossListers PC or choose Auto." });
    return res.status(500).json({ ok: false, error: "The buddy hit a problem. Try again." });
  }
}
