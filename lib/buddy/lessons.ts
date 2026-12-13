// lib/buddy/lessons.ts
// What the buddy has learned from Josh's corrections.
// Lessons live in data/buddy-lessons.json (local, git-ignored) and are also
// sent to Buddy Lounge, which hands them to AI Orchestra's Learning Core as
// "pending" until Josh OKs them there. Buddy Lounge also owns the
// "Allow paid buddies" switch, which the buddy respects.

import fs from "node:fs";
import path from "node:path";

export type Lesson = { kind: "avoid" | "rule" | "playbook" | "note"; text: string; at: string };

const MAX_LESSONS = 60;
const MAX_TEXT = 300;
const LOUNGE_URL = () => (process.env.BUDDY_LOUNGE_URL || "http://127.0.0.1:3300").replace(/\/+$/, "");
const filePath = () => process.env.BUDDY_LESSONS_FILE || path.join(process.cwd(), "data", "buddy-lessons.json");

/** Keeps a lesson plain and short, and drops anything that looks like a key. */
export function cleanLessonText(raw: unknown): string {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/\b(sk|gsk|ghp|hf|nvapi)[-_][A-Za-z0-9_-]{12,}/g, "[key removed]")
    .trim()
    .slice(0, MAX_TEXT);
}

export function loadLessons(): Lesson[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath(), "utf8"));
    return Array.isArray(parsed) ? parsed.filter((l) => l && typeof l.text === "string") : [];
  } catch {
    return [];
  }
}

export function saveLesson(input: { kind?: string; text: unknown }, now = new Date()): { lessons: Lesson[]; added: Lesson | null } {
  const text = cleanLessonText(input.text);
  if (!text) return { lessons: loadLessons(), added: null };
  const kind = (["avoid", "rule", "playbook", "note"].includes(String(input.kind)) ? input.kind : "rule") as Lesson["kind"];
  const current = loadLessons();
  if (current.some((l) => l.text.toLowerCase() === text.toLowerCase())) return { lessons: current, added: null };
  const added: Lesson = { kind, text, at: now.toISOString() };
  const lessons = [...current, added].slice(-MAX_LESSONS);
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  fs.writeFileSync(filePath(), JSON.stringify(lessons, null, 2));
  return { lessons, added };
}

/** Remove one owner-approved/corrected entry from the existing lesson ledger. */
export function deleteLesson(text: unknown): boolean {
  const target = cleanLessonText(text).toLowerCase();
  if (!target) return false;
  const current = loadLessons();
  const next = current.filter((lesson) => lesson.text.toLowerCase() !== target);
  if (next.length === current.length) return false;
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  fs.writeFileSync(filePath(), JSON.stringify(next, null, 2));
  return true;
}

/** Edit a rule in the existing lesson ledger without creating a parallel copy. */
export function updateLesson(oldText: unknown, newText: unknown): Lesson | null {
  const oldValue = cleanLessonText(oldText).toLowerCase();
  const value = cleanLessonText(newText);
  if (!oldValue || !value) return null;
  const lessons = loadLessons();
  const index = lessons.findIndex((lesson) => lesson.text.toLowerCase() === oldValue);
  if (index < 0) return null;
  if (lessons.some((lesson, i) => i !== index && lesson.text.toLowerCase() === value.toLowerCase())) throw new Error("That lesson already exists.");
  lessons[index] = { ...lessons[index], text: value, at: new Date().toISOString() };
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  fs.writeFileSync(filePath(), JSON.stringify(lessons, null, 2));
  return lessons[index];
}

/** The lessons written into the system prompt so the next answer uses them. */
export function lessonsForPrompt(lessons: Lesson[]): string {
  if (!lessons.length) return "";
  return lessons.slice(-25).map((l) => `- (${l.kind}) ${l.text}`).join("\n");
}

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

/** Sends a lesson to Buddy Lounge (-> Learning Core, pending). Never throws; the local copy is the safe one. */
export async function forwardLesson(lesson: Lesson, fetchImpl: FetchLike = globalThis.fetch as FetchLike): Promise<{ sent: boolean; note: string }> {
  try {
    const res = await fetchImpl(`${LOUNGE_URL()}/api/lessons`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lessons: [{ kind: lesson.kind, text: lesson.text, agent: "bosslisters-buddy" }] }),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok ? { sent: true, note: "Also sent to Buddy Lounge for the Learning Core." } : { sent: false, note: "Buddy Lounge did not take it; kept here." };
  } catch {
    return { sent: false, note: "Buddy Lounge is off; kept here." };
  }
}

/** Buddy Lounge's "Allow paid buddies" switch. If the Lounge cannot be reached, paid stays held. */
export async function loungeAllowsPaid(fetchImpl: FetchLike = globalThis.fetch as FetchLike): Promise<boolean> {
  if (/^(1|true|yes)$/i.test(process.env.CHAT_ALLOW_PAID || "")) return true;
  try {
    const res = await fetchImpl(`${LOUNGE_URL()}/api/buddies`, { method: "GET", signal: AbortSignal.timeout(2500) });
    if (!res.ok) return false;
    const json = await res.json();
    return json?.allow_paid === true;
  } catch {
    return false;
  }
}

const CORRECTION = /^\s*(no[,.! ]|nope|wrong|that'?s (wrong|not (right|what))|not (that|what i)|don'?t |do not |stop |never |actually[, ]|i said|i meant|you (forgot|missed|got it wrong))/i;

/** True when a message from Josh reads like a correction of the buddy. */
export function looksLikeCorrection(message: unknown): boolean {
  return CORRECTION.test(String(message || ""));
}
