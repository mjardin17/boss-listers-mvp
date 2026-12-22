"use strict";
// lib/buddy/loungeTasks.js
// Jobs Josh hands to the other AIs. Each is saved with his chat first, then posted
// to the Buddy Lounge as `lounge_task`. If the Lounge is off the job waits here and
// goes out when it is back. An AI finishes one by posting any activity that names
// the job id with outcome worked or failed; Buddy then tells Josh in the chat.
// The full contract is in docs/BUDDY_LOUNGE_TASKS.md.
const crypto = require("node:crypto");
const store = require("./chatStore");
const { scrubChat } = require("./chatScrub");
const { postLoungeActivity, readLoungeActivity } = require("./loungeActivity");
const { checkBlockedItem } = require("../blockedItems");
const { buddyLiveHref } = require("../readOnlyFeed");

const SOURCE = "bosslisters-buddy";
const MAX_FINISHED = 50;
const RULES = "Nothing may be bought, posted, listed, priced, merged or deleted without Joshua's OK.";
// Shared by every copy of this module in the server, so two polls cannot send twice.
const busy = (globalThis.__buddyLoungeBusy ||= new Set());

const taskLink = (id, env) => `${buddyLiveHref(env)}?task=${id}`;

function saveTask(tenantId, task) {
  const chat = store.read(tenantId);
  const tasks = store.upsert(chat.tasks, [task]);
  const finished = tasks.filter((item) => item.finishedAt).slice(-MAX_FINISHED);
  store.write(tenantId, { ...chat, tasks: tasks.filter((item) => !item.finishedAt || finished.includes(item)) });
  return task;
}

function say(tenantId, message, task) {
  const chat = store.read(tenantId);
  store.write(tenantId, { ...chat, ...(task ? { tasks: store.upsert(chat.tasks, [task]) } : {}), messages: store.upsert(chat.messages, [store.cleanMessage({ role: "buddy", ...message })]) });
}

async function deliver(tenantId, task, options = {}) {
  const env = options.env || process.env;
  const owner = String(env.PLATFORM_OWNER_TENANT_ID || "").toLowerCase() === String(tenantId).toLowerCase();
  const result = await postLoungeActivity({
    source: SOURCE,
    kind: "lounge_task",
    title: `[${task.id}] OPEN for ${task.who}: ${task.words}`,
    text: [
      `Task: ${task.id}`, "Status: open", `For: ${task.who}`, `Type: ${task.kind}`,
      `From: ${owner ? "Joshua" : "another BossListers account, so check with Joshua before acting"}`,
      `Rules: ${RULES}`,
      `When finished: POST /api/activity with outcome worked or failed, ${task.id} in the title, and a short result in text.`,
      `His words: ${task.words}`,
    ].join("\n"),
    outcome: "unknown",
    at: task.createdAt,
    link: taskLink(task.id, env),
    maxText: 2400,
  }, options);
  if (!result.ok) return { sent: false, status: result.status || 0 };
  return { sent: true, task: saveTask(tenantId, { ...task, status: "open", sentAt: new Date().toISOString(), activityId: result.id ?? null }) };
}

const short = (text, max = 140) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Saves the job, tries to send it, and returns the chat answer either way. */
async function sendToLounge(tenantId, { who, words, kind = "job" }, options = {}) {
  const clean = scrubChat(words, 1500);
  if (!clean) return { reply: "What should I send? Tell me the job in one message.", actions: [], outcome: "answered" };
  if (checkBlockedItem(clean).blocked) return { reply: "That is the Base Set 2 Charizard 4/130, which stays off limits. I did not send it.", actions: [], outcome: "failed" };
  const task = saveTask(tenantId, { id: `lt-${crypto.randomBytes(5).toString("hex")}`, who: scrubChat(who || "any AI", 60), kind, words: clean, status: "saved", createdAt: new Date().toISOString() });
  busy.add(task.id);
  let result;
  try { result = await deliver(tenantId, task, options); } finally { busy.delete(task.id); }
  const base = { actions: [], outcome: "lounge", taskId: task.id };
  if (result.sent) return { ...base, reply: `Sent to the Lounge for ${task.who}: "${short(clean)}"\nI will tell you here when it comes back.` };
  return {
    ...base,
    reply: result.status
      ? `The Lounge is running but would not take this job (code ${result.status}). ${[401, 403].includes(result.status) ? "Its ACTIVITY_TOKEN does not match the one here. " : ""}I saved it and will keep trying: "${short(clean)}"`
      : `The Lounge is off right now, so nobody has this job yet. I saved it and will send it as soon as the Lounge is back: "${short(clean)}"`,
  };
}

/** The activity that finishes a task: names its id, says worked or failed, and is not ours. */
function findResult(task, activity) {
  return activity.find((entry) => {
    if (!entry || entry.source === SOURCE || entry.kind === "lounge_task") return false;
    if (!["worked", "failed"].includes(entry.outcome)) return false;
    return `${entry.title || ""} ${entry.text || ""} ${entry.link || ""}`.includes(task.id);
  });
}

/** Sends jobs that were waiting and collects finished ones. Safe to call often. */
async function checkTasks(tenantId, options = {}) {
  const key = `check:${tenantId}`;
  if (busy.has(key)) return;
  const tasks = store.read(tenantId).tasks;
  if (!tasks.some((task) => ["saved", "open"].includes(task.status))) return;
  busy.add(key);
  try {
    for (const task of tasks.filter((item) => item.status === "saved" && !busy.has(item.id))) {
      const result = await deliver(tenantId, task, options);
      if (!result.sent) break; // Still off. Try again on the next look.
      say(tenantId, { id: `sent-${task.id}`, at: Date.now(), outcome: "lounge", taskId: task.id, text: `The Lounge is back, so I sent the job you gave me earlier for ${task.who}: "${short(task.words)}"` });
    }
    if (!tasks.some((task) => task.status === "open")) return;
    const lounge = await readLoungeActivity({ limit: 100 }, options);
    if (!lounge.available) return;
    for (const task of store.read(tenantId).tasks.filter((item) => item.status === "open")) {
      const found = findResult(task, lounge.activity);
      if (!found) continue;
      const ok = found.outcome === "worked";
      const by = scrubChat(found.source || "The Lounge", 60);
      const result = scrubChat(String(found.text || found.title || "").split(task.id).join("").replace(/\[\s*\]/g, "").trim(), 1200) || "It gave no details.";
      say(
        tenantId,
        { id: `end-${task.id}`, at: Date.now(), outcome: ok ? "done" : "failed", ...(ok ? {} : { tone: "error", retry: task.words, offerLounge: true }), taskId: task.id, text: `${by} ${ok ? "finished" : "could not finish"} the job you sent: "${short(task.words, 100)}"\n${ok ? "Result" : "What happened"}: ${result}` },
        { ...task, status: ok ? "done" : "failed", result, by, finishedAt: new Date().toISOString() },
      );
    }
  } finally {
    busy.delete(key);
  }
}

/** Puts one chat request and how it ended on the Lounge timeline. Never waits, never throws. */
function reportTurn({ question, reply, outcome, data }, options = {}) {
  const words = { answered: "Answered", done: "Done", needs_ok: "Waiting for his OK", failed: "Not done" };
  if (!words[outcome]) return Promise.resolve({ ok: false, skipped: true }); // A Lounge job is already on the timeline.
  return postLoungeActivity({
    source: SOURCE,
    kind: "buddy_chat",
    title: `Asked Buddy: ${scrubChat(question, 140)}`,
    text: `${words[outcome]}: ${scrubChat([reply, data].filter(Boolean).join("\n"), 580)}`,
    outcome: outcome === "failed" ? "failed" : outcome === "needs_ok" ? "unknown" : "worked",
    link: buddyLiveHref(options.env || process.env),
  }, options).catch(() => ({ ok: false, skipped: true }));
}

module.exports = { SOURCE, sendToLounge, checkTasks, reportTurn, findResult };
