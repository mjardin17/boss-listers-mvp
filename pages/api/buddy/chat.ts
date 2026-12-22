// pages/api/buddy/chat.ts
// POST { messages:[{role,text}], page } -> { reply, actions[], provider, savedLesson? }
// Read-only: the buddy can look things up but only PROPOSES posts and price
// changes. They run in /api/buddy/confirm when Josh presses Confirm.

import type { NextApiRequest, NextApiResponse } from "next";
import { buddyTurn, navigationTurn, type ChatTurn } from "../../../lib/buddy/brain";
import { depsForTenant } from "../../../lib/buddy/server";
import { runTool } from "../../../lib/buddy/tools";
import { loadLessons, looksLikeCorrection, saveLesson } from "../../../lib/buddy/lessons";
import { AiUnavailableError, listLocalModels } from "../../../lib/assistant/providerRouter";
const { findRelevantMemory, memoryPrompt, recordOutcome, persistLesson, recordFailureRule } = require("../../../lib/buddy/memory");
const { ensureOllama } = require("../../../lib/buddy/ollama");
const { parseBuilderCommand } = require("../../../lib/buddy/builderIntent");
import { runBuilderPrompt } from "../../../lib/buddy/builderRunner";
const { browser } = require("../../../lib/buddy/browser");

const { requireSession } = require("../../../lib/requireSession");
export const config = { maxDuration: 300 };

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

  // "take me home" is answered before anything slow: no memory lookup, no model.
  // "go to Arena" names a saved builder, not a page, so that is left for below.
  const place = { page: String(req.body?.page || "").slice(0, 120), previousPage: String(req.body?.previousPage || "").slice(0, 120) };
  const moved = navigationTurn(lastUser.text, place);
  if (moved && !moved.rest && !(moved.links && parseBuilderCommand(lastUser.text))) return res.status(200).json({ ok: true, ...moved });

  const lastIndex = history.lastIndexOf(lastUser);
  const previousUser = history.slice(0, lastIndex).reverse().find((turn) => turn.role === "user");
  const builderCommand = parseBuilderCommand(lastUser.text, { previousText: previousUser?.text || "" });
  if (builderCommand) {
    const ownerTenantId = String(process.env.PLATFORM_OWNER_TENANT_ID || "").trim();
    if (!ownerTenantId || String(session.tenantId).toLowerCase() !== ownerTenantId.toLowerCase()) {
      return res.status(403).json({ ok: false, error: "Josh's saved builder chats are only available to the BossListers owner account." });
    }
    if (builderCommand.action === "open") {
      const targets = Array.isArray(builderCommand.chats) && builderCommand.chats.length ? builderCommand.chats : [builderCommand.chat];
      const opened = [];
      for (const chat of targets) {
        await browser.openBuilderTab({ id: chat.id, url: chat.url, label: chat.name });
        opened.push(chat.name);
      }
      return res.status(200).json({
        ok: true,
        reply: `Opened ${opened.join(" and ")} in Buddy's saved browser profile. Use "Open for sign-in" under AI builder chats on /buddy-live to view and sign in if the page asks.`,
        actions: [],
        workflow: "builder-chat",
        links: [{ label: "Open Buddy Live", path: "/buddy-live" }],
      });
    }
    if (builderCommand.needsText) {
      return res.status(200).json({ ok: true, reply: `What would you like me to send to ${builderCommand.chat.name}? Tell me the prompt, then say “send this to ${builderCommand.chat.name}.”`, actions: [], workflow: "builder-chat" });
    }
    if (builderCommand.risk.tier !== "none") {
      return res.status(200).json({
        ok: true,
        reply: `${builderCommand.risk.reason} I have not sent this. Check the exact prompt below; Buddy will never click Upgrade.`,
        actions: [],
        workflow: "builder-chat",
        builderApproval: {
          chatId: builderCommand.chat.id,
          chatName: builderCommand.chat.name,
          prompt: builderCommand.prompt,
          reason: builderCommand.risk.reason,
        },
      });
    }
    const result = await runBuilderPrompt({ chat: builderCommand.chat, prompt: builderCommand.prompt, tenantId: session.tenantId, source: "buddy-chat" });
    return res.status(200).json({ ...result, ok: true, builderOk: result.ok, reply: result.message || result.error, builder: result, actions: [], workflow: "builder-chat", provider: result.provider || "" });
  }

  let relevantMemory: any[] = [];
  try { await ensureOllama(); } catch { /* Free cloud providers can take over when local Ollama is offline. */ }
  try { relevantMemory = await findRelevantMemory(lastUser.text, { tenantId: session.tenantId }); } catch { relevantMemory = []; }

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

  const requestedModel = typeof req.body?.localModel === "string" ? req.body.localModel.trim().slice(0, 120) : "";
  try {
    let localModel: string | undefined;
    try {
      const installed = await listLocalModels();
      if (requestedModel && !installed.includes(requestedModel)) return res.status(400).json({ ok: false, error: "That Ollama model is not installed on this server." });
      localModel = requestedModel || installed.find((name) => /^qwen2\.5:7b(?::latest)?$/i.test(name)) || installed.find((name) => !/(embed|vision|\bvl\b)/i.test(name));
    } catch {
      // Let the shared provider router try local Ollama, then every eligible free cloud provider.
    }
    const answer = await buddyTurn(
      history,
      { ...place, lessons: loadLessons(), memories: memoryPrompt(relevantMemory), allowPaid: false },
      depsForTenant(session.tenantId),
      { ...(localModel ? { localModel } : {}), freeOnly: true, allowPaid: false, hold: (provider) => provider === "local" ? null : undefined },
    );
    await recordOutcome({ tenantId: session.tenantId, task: lastUser.text, result: answer.reply, source: "buddy-answer" }).catch(() => {});
    return res.status(200).json({ ok: true, ...answer, savedLesson, memoryCount: relevantMemory.length });
  } catch (error: unknown) {
    if (error instanceof AiUnavailableError) {
      await recordOutcome({ tenantId: session.tenantId, task: lastUser.text, result: "No local or free cloud model answered this task.", status: "failed", source: "buddy-answer" }).catch(() => {});
      await recordFailureRule({ tenantId: session.tenantId, task: lastUser.text, result: "No local Ollama or eligible free cloud model answered this turn." }).catch(() => {});
      return res.status(503).json({ ok: false, error: "No free AI model answered just now. Check Ollama or connect an eligible free provider and try again." });
    }
    await recordOutcome({ tenantId: session.tenantId, task: lastUser.text, result: "Buddy could not complete this request using the free AI chain.", status: "failed", source: "buddy-answer" }).catch(() => {});
    await recordFailureRule({ tenantId: session.tenantId, task: lastUser.text, result: "The free AI chain failed; check Ollama and eligible free-provider settings before repeating." }).catch(() => {});
    if (requestedModel) return res.status(503).json({ ok: false, error: "The selected local model could not be reached. Check Ollama on the BossListers PC or choose another installed local model." });
    return res.status(500).json({ ok: false, error: "Buddy could not finish using the free AI chain. Try again after checking Ollama and free provider settings." });
  }
}
