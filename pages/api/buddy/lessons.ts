// pages/api/buddy/lessons.ts
// POST { text, kind? } -> teach the buddy something on purpose.
// GET -> what it has learned.

import type { NextApiRequest, NextApiResponse } from "next";
import { forwardLesson, loadLessons, saveLesson } from "../../../lib/buddy/lessons";

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireSession(req, res);
  if (!session) return;
  if (req.method === "GET") return res.status(200).json({ ok: true, lessons: loadLessons() });
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const { added } = saveLesson({ kind: req.body?.kind, text: req.body?.text });
  if (!added) return res.status(400).json({ ok: false, error: "Write the lesson first (or I already know it)." });
  const forwarded = await forwardLesson(added);
  return res.status(200).json({ ok: true, lesson: added, note: forwarded.note });
}
