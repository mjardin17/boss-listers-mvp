// pages/api/buddy/chat.ts
// POST { messages:[{role,text}], page } -> { reply, actions[], provider, savedLesson? }
// Read-only: the buddy can look things up but only PROPOSES posts and price
// changes. They run in /api/buddy/confirm when Josh presses Confirm.

import type { NextApiRequest, NextApiResponse } from "next";
import { buddyTurn, type ChatTurn } from "../../../lib/buddy/brain";
import { depsForTenant } from "../../../lib/buddy/server";
import { runTool } from "../../../lib/buddy/tools";
import { loadLessons, looksLikeCorrection, saveLesson } from "../../../lib/buddy/lessons";
import { AiUnavailableError, listLocalModels } from "../../../lib/assistant/providerRouter";
const { findRelevantMemory, memoryPrompt, recordOutcome, persistLesson, recordFailureRule } = require("../../../lib/buddy/memory");
const { ensureOllama } = require("../../../lib/buddy/ollama");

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

  let relevantMemory: any[] = [];
  try {
    await ensureOllama();
    relevantMemory = await findRelevantMemory(lastUser.text, { tenantId: session.tenantId });
  } catch {
    return res.status(503).json({ ok: false, error: "Buddy memory is unavailable. Check local Ollama and apply the additive Buddy memory migration." });
  }

  if (req.body?.mode === "morning_money") {
    try {
      const { result } = await runTool("morning_money", {}, depsForTenant(session.tenantId));
      const report: any = result;
      if (report?.error) return res.status(503).json({ ok: false, error: report.error });
      const sales = (report.sales || []).map((x: any) => `• ${x.marketplace || "Order"}: $${Number(x.total || 0).toFixed(2)}${x.at ? ` (${new Date(x.at).toLocaleString("en-US",{timeZone:"UTC"})} UTC)` : ""}`).join("\n") || "• No recorded sales yesterday.";
      const ship = (report.toShip || []).map((x: any) => `• ${x.marketplace || "Order"} ${x.id}: ${(x.items || []).join(", ") || "items not named"}`).join("\n") || "• No unshipped recent orders returned.";
      const reply = `Morning money · yesterday (UTC)\nSales: ${report.orders}; recorded revenue $${Number(report.revenue || 0).toFixed(2)}\n${sales}\n\nTo ship (from recent order records):\n${ship}\n\nOne thing to fix: ${report.oneFix || "No actionable issue found in current data."}\n\n${report.dataNote || ""}`;
      await recordOutcome({ tenantId: session.tenantId, task: "Morning money report", result: reply, source: "morning-money" }).catch(() => {});
      return res.status(200).json({ ok: true, reply, actions: [], memoryCount: relevantMemory.length });
    } catch { return res.status(503).json({ ok: false, error: "Morning sales/order data could not be read. No estimates were substituted." }); }
  }
  let savedLesson: string | null = null;
  const prior = history.slice(0, history.lastIndexOf(lastUser)).reverse().find((m) => m.role === "buddy");
  if (prior && looksLikeCorrection(lastUser.text)) {
    const { added } = saveLesson({ kind: "avoid", text: `Josh corrected me ("${prior.text.slice(0, 90)}"): ${lastUser.text}` });
    if (added) { savedLesson = added.text; await persistLesson({ tenantId: session.tenantId, lesson: added }).catch(() => {}); }
  }

  let requestedModel = typeof req.body?.localModel === "string" ? req.body.localModel.trim().slice(0, 120) : "";
  try {
    await ensureOllama();
    const installed = await listLocalModels();
    if (requestedModel && !installed.includes(requestedModel)) return res.status(400).json({ ok: false, error: "That Ollama model is not installed on this server." });
    const localModel = requestedModel || installed.find((name) => /^qwen2\.5:7b(?::latest)?$/i.test(name)) || installed.find((name) => !/(embed|vision|\bvl\b)/i.test(name));
    if (!localModel) return res.status(503).json({ ok: false, error: "Install a local Ollama chat model before asking Buddy. No cloud AI will be used." });
    const answer = await buddyTurn(
      history,
      { page: String(req.body?.page || "").slice(0, 120), lessons: loadLessons(), memories: memoryPrompt(relevantMemory), allowPaid: false },
      depsForTenant(session.tenantId),
      { localModel, freeOnly: true, allowPaid: false, hold: (provider) => provider === "local" ? null : "Buddy uses local AI only" },
    );
    await recordOutcome({ tenantId: session.tenantId, task: lastUser.text, result: answer.reply, source: "buddy-answer" }).catch(() => {});
    return res.status(200).json({ ok: true, ...answer, provider: "local", savedLesson, memoryCount: relevantMemory.length });
  } catch (error: unknown) {
    if (error instanceof AiUnavailableError) {
      await recordOutcome({ tenantId: session.tenantId, task: lastUser.text, result: "No local model answered this task.", status: "failed", source: "buddy-answer" }).catch(() => {});
      await recordFailureRule({ tenantId: session.tenantId, task: lastUser.text, result: "No local Ollama model answered this turn." }).catch(() => {});
      return res.status(503).json({ ok: false, error: "No local model answered just now. Check Ollama and try again." });
    }
    await recordOutcome({ tenantId: session.tenantId, task: lastUser.text, result: "Buddy could not complete this request because the local model failed.", status: "failed", source: "buddy-answer" }).catch(() => {});
    await recordFailureRule({ tenantId: session.tenantId, task: lastUser.text, result: "The local model failed; check Ollama and the selected model before repeating." }).catch(() => {});
    if (requestedModel) return res.status(503).json({ ok: false, error: "The selected local model could not be reached. Check Ollama on the BossListers PC or choose another installed local model." });
    return res.status(500).json({ ok: false, error: "Buddy could not finish using local AI. Try again after checking Ollama." });
  }
}
