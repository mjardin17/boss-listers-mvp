// lib/empireBuilders.js
// Lets Empire OS (the Workspace chat) use Buddy's builder runner, server to
// server. Nothing new runs here: the saved builder chats and runBuilderPrompt
// are Buddy's own (lib/buddy/builderChats.js, lib/buddy/builderRunner.ts).
// This file only checks the request and shapes the answer.
//
//   GET  /empire/builders            Josh's saved builder chats (name, account)
//   POST /empire/builders {action:"run", chatName|chatId, prompt, approved}
//   POST /empire/builders {action:"resume", runId}
//
// Auth is the Empire key (X-Empire-Key), checked by the page before this runs.
// Buddy's rules still hold: no passwords or codes typed, money/upgrade/merge/
// delete prompts wait for Josh's yes, free AI only for the summary.

const MAX_PROMPT = 2000;

function defaultDeps() {
  const { listBuilderChats, findBuilderChat } = require("./buddy/builderChats");
  const { runBuilderPrompt, resumeBuilderRun } = require("./buddy/builderRunner");
  const { ownerTenantId } = require("./empireContract");
  return { listBuilderChats, findBuilderChat, runBuilderPrompt, resumeBuilderRun, ownerTenantId };
}

/** The chat list Empire may see: no account e-mails or secrets are stored there anyway. */
function publicChats(chats) {
  return (chats || []).map((chat) => ({ id: String(chat.id || ""), name: String(chat.name || ""), account: String(chat.account || ""), url: String(chat.url || "") }));
}

/** Plain result shape Empire reads. Never includes the browser log's page text beyond the reply. */
function shapeRun(result) {
  const r = result || {};
  return {
    ok: true,
    builderOk: r.ok === true,
    stage: String(r.stage || ""),
    chat: r.chat ? { id: String(r.chat.id || ""), name: String(r.chat.name || "") } : null,
    prompt: String(r.prompt || ""),
    reply: String(r.reply || "").slice(0, 3000),
    summary: String(r.summary || "").slice(0, 1200),
    message: String(r.message || "").slice(0, 2000),
    sent: r.sent === true,
    runId: String(r.runId || ""),
    provider: String(r.provider || ""),
    error: String(r.error || ""),
  };
}

/**
 * One Empire builder request. Returns { status, body }.
 * @param {{ method: string, body?: any, deps?: any }} input
 */
async function handleEmpireBuilders({ method, body, deps } = {}) {
  const d = deps && deps.listBuilderChats ? deps : { ...defaultDeps(), ...(deps || {}) };
  if (method === "GET") {
    return { status: 200, body: { ok: true, chats: publicChats(d.listBuilderChats()) } };
  }
  if (method !== "POST") return { status: 405, body: { ok: false, error: "Method not allowed" } };
  const b = body && typeof body === "object" ? body : {};
  const tenantId = d.ownerTenantId();
  if (b.action === "resume") {
    const runId = String(b.runId || "").slice(0, 80);
    if (!runId) return { status: 400, body: { ok: false, error: "Which run? Send runId." } };
    try {
      return { status: 200, body: shapeRun(await d.resumeBuilderRun(runId, { tenantId, source: "empire-workspace" })) };
    } catch (error) {
      return { status: 404, body: { ok: false, error: String(error?.message || "That builder run is no longer available.").slice(0, 200) } };
    }
  }
  if (b.action !== "run") return { status: 400, body: { ok: false, error: "Unknown builder action." } };
  const prompt = String(b.prompt || "").trim();
  if (!prompt) return { status: 400, body: { ok: false, error: "Tell the builder what to do first." } };
  if (prompt.length > MAX_PROMPT) return { status: 400, body: { ok: false, error: "That message is too long for one builder prompt." } };
  const chat = d.findBuilderChat({ id: b.chatId ? String(b.chatId) : undefined, name: b.chatName ? String(b.chatName) : undefined });
  if (!chat) return { status: 404, body: { ok: false, error: "That builder chat is not saved. Add it on Buddy Live first.", chats: publicChats(d.listBuilderChats()) } };
  const result = await d.runBuilderPrompt({ chat, prompt, approved: b.approved === true, tenantId, source: "empire-workspace" });
  return { status: 200, body: shapeRun(result) };
}

module.exports = { handleEmpireBuilders, publicChats, shapeRun, MAX_PROMPT };
