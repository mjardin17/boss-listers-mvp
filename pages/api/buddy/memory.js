const { requireSession } = require("../../../lib/requireSession");
const { createClient } = require("@supabase/supabase-js");
const { ensureOllama } = require("../../../lib/buddy/ollama");
const { cleanText, writeMemory, listMemory, removeMemory, patchMemory, embedText } = require("../../../lib/buddy/memory");
const { saveLesson, loadLessons, deleteLesson, updateLesson } = require("../../../lib/buddy/lessons");
const { listSkills, updateSkillTask } = require("../../../lib/buddy/browserSkills");
const { reviewSkillUpgrades } = require("../../../lib/buddy/skillReview");

function dbClient() { return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }); }
export default async function handler(req, res) {
  if (!["GET", "POST", "DELETE"].includes(req.method)) { res.setHeader("Allow", "GET, POST, DELETE"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  const db = dbClient();
  try {
    if (req.method === "GET") {
      const memories = await listMemory({ tenantId: session.tenantId, db });
      return res.status(200).json({ ok: true, memories: memories.map(({ embedding, ...row }) => row), lessons: loadLessons(), skills: listSkills() });
    }
    if (req.method === "DELETE") {
      const rows = await listMemory({ tenantId: session.tenantId, db, limit: 500 });
      const item = rows.find((row) => row.id === req.body?.id);
      if (!item) return res.status(404).json({ ok: false, error: "Memory item not found." });
      await removeMemory({ tenantId: session.tenantId, id: item.id, db });
      if (item.kind === "rule" && item.metadata?.lessonText) deleteLesson(item.metadata.lessonText);
      return res.status(200).json({ ok: true });
    }
    const action = String(req.body?.action || "");
    if (action === "remember-fact" || action === "remember-rule") {
      await ensureOllama();
      if (action === "remember-fact") {
        const memory = await writeMemory({ tenantId: session.tenantId, kind: "fact", content: req.body.text, metadata: { enteredBy: "owner" }, db });
        return res.status(201).json({ ok: true, memory: (({ embedding, ...row }) => row)(memory) });
      }
      const lesson = saveLesson({ kind: req.body.kind || "rule", text: cleanText(req.body.text) });
      if (!lesson.added) return res.status(409).json({ ok: false, error: "That lesson is already in Buddy's lesson ledger." });
      const memory = await writeMemory({ tenantId: session.tenantId, kind: "rule", content: `${lesson.added.kind}: ${lesson.added.text}`, metadata: { lessonText: lesson.added.text, enteredBy: "owner" }, db });
      return res.status(201).json({ ok: true, memory: (({ embedding, ...row }) => row)(memory), lesson: lesson.added });
    }
    if (action === "edit") {
      const rows = await listMemory({ tenantId: session.tenantId, db, limit: 500 });
      const item = rows.find((row) => row.id === req.body?.id);
      if (!item || !["fact", "rule"].includes(item.kind)) return res.status(404).json({ ok: false, error: "Only a saved fact or lesson can be edited here." });
      await ensureOllama();
      let content = cleanText(req.body.text);
      if (!content) return res.status(400).json({ ok: false, error: "A memory entry cannot be empty." });
      let metadata = item.metadata || {};
      if (item.kind === "rule") {
        const oldText = String(metadata.lessonText || item.content.replace(/^[^:]+:\\s*/, ""));
        const lesson = updateLesson(oldText, content);
        if (!lesson) return res.status(404).json({ ok: false, error: "That lesson is no longer in Buddy's existing lesson ledger." });
        content = `${lesson.kind}: ${lesson.text}`;
        metadata = { ...metadata, lessonText: lesson.text };
      }
      const embedding = await embedText(content);
      const updated = await patchMemory({ tenantId: session.tenantId, id: item.id, patch: { content, metadata, embedding }, db });
      const { embedding: _vector, ...safe } = updated;
      return res.status(200).json({ ok: true, memory: safe });
    }
    if (action === "review-skills") {
      await ensureOllama();
      const result = await reviewSkillUpgrades({ tenantId: session.tenantId, db });
      return res.status(200).json({ ok: true, ...result });
    }
    if (action === "approve-upgrade" || action === "reject-upgrade") {
      const rows = await listMemory({ tenantId: session.tenantId, db, limit: 500 });
      const item = rows.find((row) => row.id === req.body?.id && row.kind === "proposal" && row.metadata?.status === "pending" && row.metadata?.skillId && row.metadata?.proposedTask);
      if (!item) return res.status(404).json({ ok: false, error: "Pending skill upgrade not found." });
      let result = null;
      if (action === "approve-upgrade") result = updateSkillTask({ id: item.metadata.skillId, task: item.metadata.proposedTask });
      const metadata = { ...item.metadata, status: action === "approve-upgrade" ? "approved" : "rejected", decidedAt: new Date().toISOString() };
      await patchMemory({ tenantId: session.tenantId, id: item.id, patch: { metadata }, db });
      return res.status(200).json({ ok: true, status: metadata.status, skill: result });
    }
    return res.status(400).json({ ok: false, error: "Unknown memory action." });
  } catch (error) {
    return res.status(503).json({ ok: false, error: error?.message || "Buddy memory is temporarily unavailable." });
  }
}
