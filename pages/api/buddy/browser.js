import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireOwnerSession } = require("../../../lib/requireSession");
const { checkBuddyKey } = require("../../../lib/empireContract");
export const config = { maxDuration: 180 };

let localBrowser = null;
function ensureLocalBrowser() {
  if (localBrowser) return localBrowser;
  const browser = require("../../../lib/buddy/browser");
  const agent = require("../../../lib/buddy/browserAgent.ts");
  const skills = require("../../../lib/buddy/browserSkills");
  localBrowser = { ...browser, ...agent, ...skills };
  skills.startScheduler({
    runSkill: (skill) => {
      const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
      if (!tenantId) throw new Error("Scheduled Buddy skills need the owner tenant configured.");
      return agent.startBrowserTask(skill.task, { forcedStartUrl: skill.startUrl, tenantId, skillId: skill.id, source: "scheduled-skill" });
    },
    isBusy: () => ["opening", "running", "paused", "callback"].includes(browser.browser.snapshot().stage) || ["opening", "running", "paused", "callback"].includes(agent.activeBrowserTask()?.stage),
  });
  return localBrowser;
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  // Empire's separate Buddy credential can submit a bounded task without
  // creating an owner browser session. Keep the response minimal and never
  // reflect arbitrary browser output.
  if (req.method === "POST" && checkBuddyKey(req).ok) {
    const action = req.body?.action;
    const task = typeof req.body?.task === "string" ? req.body.task.trim() : "";
    if (action !== "run-task" || !task || task.length > 400) {
      return res.status(400).json({ ok: false, error: "Action must be run-task and task must be at most 400 characters." });
    }
    const target = process.env.EMPIRE_BUDDY_BROWSER_URL;
    if (!target) return res.status(503).json({ ok: false, error: "Buddy browser is not configured." });
    try {
      const response = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.EMPIRE_BOSSLISTERS_BUDDY_KEY}` },
        body: JSON.stringify({ action: "run-task", task }),
        signal: AbortSignal.timeout(1300),
      });
      if (!response.ok) return res.status(502).json({ ok: false, error: "Buddy browser task could not be submitted." });
      const result = await response.json().catch(() => ({}));
      const candidate = result.runId || result.run_id || result.task_id;
      const runId = typeof candidate === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(candidate) ? candidate : null;
      if (!runId) return res.status(502).json({ ok: false, error: "Buddy browser did not confirm a run identifier." });
      return res.status(response.status === 201 ? 201 : 200).json({ ok: true, runId });
    } catch {
      return res.status(502).json({ ok: false, error: "Buddy browser task could not be submitted." });
    }
  }

  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const { browser, buildEbayAuthorizeUrl, finishEbayReconnect, startBrowserTask, resumeBrowserTask, lastSuccessfulBrowserTask, activeBrowserTask, listSkills, saveSkill, updateSchedule } = ensureLocalBrowser();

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
