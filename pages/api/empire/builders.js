// GET/POST /empire/builders: Empire OS's Workspace chat sends a prompt to one of
// Josh's saved builder chats (Arena, AI Studio, ...) through Buddy's builder
// runner and reads the answer back. Needs X-Empire-Key. Logic: lib/empireBuilders.js
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { handleEmpireBuilders } = require("../../../lib/empireBuilders");
import { runBuilderPrompt, resumeBuilderRun } from "../../../lib/buddy/builderRunner";

export const config = { maxDuration: 300 };

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;
  try {
    const out = await handleEmpireBuilders({ method: req.method, body: req.body, deps: { runBuilderPrompt, resumeBuilderRun } });
    return res.status(out.status).json(out.body);
  } catch (error) {
    console.error("[empire/builders]", error.message);
    return res.status(502).json({ ok: false, error: "The builder run did not complete." });
  }
}
