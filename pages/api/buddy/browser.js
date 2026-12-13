const { requireOwnerSession } = require("../../../lib/requireSession");
const { browser, buildEbayAuthorizeUrl, finishEbayReconnect } = require("../../../lib/buddy/browser");
const { startBrowserTask, resumeBrowserTask, lastSuccessfulBrowserTask, activeBrowserTask } = require("../../../lib/buddy/browserAgent");
const { listSkills, saveSkill, updateSchedule, startScheduler } = require("../../../lib/buddy/browserSkills");

export const config = { maxDuration: 180 };

// The in-process scheduler is for the local BossListers server, where the saved
// browser profile and Ollama daemon live together. It never runs on a request
// that is already waiting for a user at a safety gate.
startScheduler({
  runSkill: (skill) => {
    const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
    if (!tenantId) throw new Error("Scheduled Buddy skills need the owner tenant configured.");
    return startBrowserTask(skill.task, { forcedStartUrl: skill.startUrl, tenantId, skillId: skill.id, source: "scheduled-skill" });
  },
  isBusy: () => ["opening", "running", "paused", "callback"].includes(browser.snapshot().stage) || ["opening", "running", "paused", "callback"].includes(activeBrowserTask()?.stage),
});

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;

  if (req.method === "GET") return res.status(200).json({ ok: true, ...(await browser.getSnapshot()), skills: listSkills() });

  const { action } = req.body || {};
  try {
    if (action === "start") {
      const state = String(req.body.state || "");
      const url = buildEbayAuthorizeUrl({ state });
      const result = await browser.start({ task: "reconnect-ebay", state, url });
      return res.status(200).json({ ok: true, ...result, skills: listSkills() });
    }
    if (action === "run-task") {
      const result = await startBrowserTask(req.body.task, { tenantId: session.tenantId });
      return res.status(200).json({ ok: true, ...result, skills: listSkills() });
    }
    if (action === "run-skill") {
      const skill = listSkills().find((item) => item.id === req.body.skillId);
      if (!skill) throw new Error("Saved skill not found.");
      const result = await startBrowserTask(skill.task, { forcedStartUrl: skill.startUrl, tenantId: session.tenantId, skillId: skill.id, source: "saved-skill" });
      return res.status(200).json({ ok: true, ...result, skills: listSkills() });
    }
    if (action === "save-skill") {
      const current = browser.snapshot();
      if (current.stage !== "done" || !current.task || current.task === "Reconnect eBay") throw new Error("Finish a successful browser task before saving a skill.");
      const skill = saveSkill({ completed: lastSuccessfulBrowserTask(), title: req.body.title, schedule: req.body.schedule || "off" });
      return res.status(200).json({ ok: true, skill, ...current, skills: listSkills() });
    }
    if (action === "schedule-skill") {
      const skill = updateSchedule({ id: req.body.skillId, schedule: req.body.schedule });
      return res.status(200).json({ ok: true, skill, ...browser.snapshot(), skills: listSkills() });
    }
    if (action === "click") return res.status(200).json({ ok: true, ...(await browser.click(req.body)), skills: listSkills() });
    if (action === "type") return res.status(200).json({ ok: true, ...(await browser.type(req.body.text)), skills: listSkills() });
    if (action === "takeover") return res.status(200).json({ ok: true, ...(await browser.setMode("human")), skills: listSkills() });
    if (action === "giveback") {
      await browser.setMode("buddy");
      const result = await resumeBrowserTask();
      return res.status(200).json({ ok: true, ...result, skills: listSkills() });
    }
    if (action === "cancel") {
      await browser.stop();
      return res.status(200).json({ ok: true, active: false, stage: "idle", message: "Buddy's browser is closed.", skills: listSkills() });
    }
    if (action === "complete") {
      const { EbayConnector } = require("../../../lib/channels/apiConnectors");
      const { createClient } = require("@supabase/supabase-js");
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { result, check } = await finishEbayReconnect({
        browser,
        state: req.body.state,
        tenantId: session.tenantId,
        probe: (tenantId) => new EbayConnector().testTenantConnection(tenantId),
        persist: async (row) => {
          const { error } = await db.from("connection_keeper_status").upsert(row, { onConflict: "id" });
          if (error) throw new Error("eBay passed its live check, but the reconnect reminder could not be cleared.");
        },
      });
      return res.status(200).json({ ok: true, ...result, live: { status: check.status, detail: "Your eBay account passed the live check." }, skills: listSkills() });
    }
    return res.status(400).json({ ok: false, error: "Unknown browser action." });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error.message || "Buddy's browser action did not complete." });
  }
}
