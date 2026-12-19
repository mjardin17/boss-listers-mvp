import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireBuddyKey, authFailure } = require("../../../../lib/requireEmpireKey");
const { empireJson } = require("../../../../lib/empireContract");
export const runtime = "nodejs";

export async function POST(request) {
  const auth = requireBuddyKey(request);
  if (!auth.ok) return authFailure(auth);
  let body;
  try { body = await request.json(); } catch { return empireJson({ ok: false, error: "Invalid JSON body." }, 400); }
  const task = typeof body.task === "string" ? body.task.trim() : "";
  if (body.action !== "run-task" || !task || task.length > 400) return empireJson({ ok: false, error: "Action must be run-task and task must be at most 400 characters." }, 400);
  const target = process.env.EMPIRE_BUDDY_BROWSER_URL;
  if (!target) return empireJson({ ok: false, error: "Buddy browser is not configured." }, 503);
  try {
    const response = await fetch(target, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.EMPIRE_BOSSLISTERS_BUDDY_KEY}` },
      body: JSON.stringify({ action: "run-task", task }),
      signal: AbortSignal.timeout(1300),
    });
    if (!response.ok) return empireJson({ ok: false, error: "Buddy browser task could not be submitted." }, 502);
    const result = await response.json().catch(() => ({}));
    // Do not echo arbitrary browser output, which may contain buyer PII.
    const candidateRunId = result.runId || result.run_id || result.task_id;
    const runId = typeof candidateRunId === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(candidateRunId) ? candidateRunId : null;
    if (!runId) return empireJson({ ok: false, error: "Buddy browser did not confirm a run identifier." }, 502);
    return empireJson({ ok: true, runId }, response.status === 201 ? 201 : 200);
  } catch {
    return empireJson({ ok: false, error: "Buddy browser task could not be submitted." }, 502);
  }
}
