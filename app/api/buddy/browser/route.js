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
  if (!task || task.length > 400) return empireJson({ ok: false, error: "Task is required and must be at most 400 characters." }, 400);
  const target = process.env.EMPIRE_BUDDY_BROWSER_URL;
  if (!target) return empireJson({ ok: false, error: "Buddy browser is not configured." }, 503);
  try {
    const response = await fetch(target, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.EMPIRE_BOSSLISTERS_BUDDY_KEY}` },
      body: JSON.stringify({ task }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return empireJson({ ok: false, error: "Buddy browser task could not be submitted." }, 502);
    const result = await response.json().catch(() => ({}));
    // Do not echo arbitrary browser output, which may contain buyer PII.
    const taskId = typeof result.task_id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(result.task_id) ? result.task_id : null;
    const status = ["queued", "running", "completed", "failed"].includes(result.status) ? result.status : "submitted";
    return empireJson({ ok: true, task_id: taskId, status }, 202);
  } catch {
    return empireJson({ ok: false, error: "Buddy browser task could not be submitted." }, 502);
  }
}
