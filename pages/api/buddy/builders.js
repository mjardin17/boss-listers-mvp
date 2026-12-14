// pages/api/buddy/builders.js
// Josh's saved AI builder chats and the runs Buddy sends for him.
//
// The list (name, URL, account) is saved the same way the saved browser
// skills are saved, in one local file. The runs happen inside Buddy's existing
// browser, in one tab per builder, in the saved profile Josh signed into.
//
// Buddy never types a password or a code, and never clicks a control that
// spends money or upgrades a plan.

const { requireOwnerSession } = require("../../../lib/requireSession");
const { browser } = require("../../../lib/buddy/browser");
const { listBuilderChats, saveBuilderChat, deleteBuilderChat, findBuilderChat } = require("../../../lib/buddy/builderChats");
const { runBuilderPrompt, resumeBuilderRun, listBuilderRuns } = require("../../../lib/buddy/builderRunner");

export const config = { maxDuration: 300 };

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;

  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      chats: listBuilderChats(),
      tabs: browser.listBuilderTabs(),
      runs: listBuilderRuns(),
    });
  }

  const { action } = req.body || {};
  try {
    if (action === "save-chat") {
      const id = String(req.body.id || "");
      const chat = saveBuilderChat({
        id,
        name: req.body.name,
        url: req.body.url,
        account: req.body.account,
      });
      if (id) await browser.closeBuilderTab(id).catch(() => {});
      return res.status(200).json({ ok: true, chat, chats: listBuilderChats(), tabs: browser.listBuilderTabs() });
    }
    if (action === "delete-chat") {
      const removed = deleteBuilderChat({ id: req.body.id });
      if (!removed) return res.status(404).json({ ok: false, error: "That builder chat is not saved." });
      await browser.closeBuilderTab(req.body.id).catch(() => {});
      return res.status(200).json({ ok: true, chats: listBuilderChats(), tabs: browser.listBuilderTabs() });
    }
    if (action === "close-tab") {
      await browser.closeBuilderTab(req.body.id).catch(() => {});
      return res.status(200).json({ ok: true, tabs: browser.listBuilderTabs() });
    }
    if (action === "open-tab") {
      const chat = findBuilderChat({ id: req.body.chatId });
      if (!chat) return res.status(404).json({ ok: false, error: "That builder chat is not saved." });
      const tab = await browser.openBuilderTab({ id: chat.id, url: chat.url, label: chat.name });
      const view = await browser.readBuilderTab(chat.id);
      return res.status(200).json({ ok: true, chat, tab, view, chats: listBuilderChats(), tabs: browser.listBuilderTabs() });
    }
    if (action === "read-tab") {
      const view = await browser.readBuilderTab(String(req.body.chatId || ""));
      return res.status(200).json({ ok: true, view, tabs: browser.listBuilderTabs() });
    }
    if (action === "human-click") {
      const view = await browser.builderClick(String(req.body.chatId || ""), req.body || {});
      return res.status(200).json({ ok: true, view, tabs: browser.listBuilderTabs() });
    }
    if (action === "human-type") {
      const view = await browser.builderType(String(req.body.chatId || ""), String(req.body.text || ""));
      return res.status(200).json({ ok: true, view, tabs: browser.listBuilderTabs() });
    }
    if (action === "run") {
      const chat = findBuilderChat({ id: req.body.chatId, name: req.body.chatName });
      if (!chat) return res.status(404).json({ ok: false, error: "That builder chat is not saved." });
      const result = await runBuilderPrompt({
        chat,
        prompt: String(req.body.prompt || ""),
        approved: req.body.approved === true,
        tenantId: session.tenantId,
        source: "buddy-builders",
      });
      return res.status(200).json({ ...result, ok: true, builderOk: result.ok, chats: listBuilderChats(), tabs: browser.listBuilderTabs() });
    }
    if (action === "resume") {
      const result = await resumeBuilderRun(String(req.body.runId || ""), { tenantId: session.tenantId, source: "buddy-builders" });
      return res.status(200).json({ ...result, ok: true, builderOk: result.ok, chats: listBuilderChats(), tabs: browser.listBuilderTabs() });
    }
    return res.status(400).json({ ok: false, error: "Unknown builder action." });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error.message || "That builder action did not complete." });
  }
}
