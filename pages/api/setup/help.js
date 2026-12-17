// POST /api/setup/help  body: { question: string, stepId?: string }
// Help chat for the Setup Guide. Free model only, and it refuses any question
// that contains a password, token or key (see lib/setupGuide/helpChat.js).
// Works without a model key: the answer then comes from the fixed FAQ.

const { z } = require("zod");
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { answerHelp } = require("../../../lib/setupGuide/service");
const { requestSchema } = require("../../../lib/setupGuide/helpChat");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "setup-help", { max: 20 })) return;

  const body = z.object({ question: z.unknown(), stepId: z.unknown().optional() }).safeParse(req.body || {});
  const parsed = body.success ? requestSchema.safeParse({ question: body.data.question, stepId: body.data.stepId }) : null;
  if (!parsed || !parsed.success) {
    const message = parsed && parsed.error ? parsed.error.issues[0].message : "Send a question as text.";
    return res.status(400).json({ ok: false, error: message });
  }
  try {
    const result = await answerHelp(session, { question: parsed.data.question, stepId: parsed.data.stepId || null });
    const status = result.source === "refused" || result.source === "invalid" ? 400 : 200;
    return res.status(status).json({ ok: result.ok, ...result });
  } catch (err) {
    console.error("[api/setup/help]", err.message);
    return res.status(500).json({ ok: false, error: "The help chat couldn't answer right now. The steps on this page still apply." });
  }
}
