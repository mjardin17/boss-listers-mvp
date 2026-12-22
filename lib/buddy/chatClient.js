// lib/buddy/chatClient.js
// One Buddy conversation, shared by every chat screen (the bubble, Command and
// Buddy Live). The BossListers PC holds the real copy; the phone keeps a cache so
// the chat shows at once, and sends up anything it could not save earlier.
import { useSyncExternalStore } from "react";
import { authedFetch, getSession } from "../clientAuth";
import { previousPage } from "./pageTrail";
import { scrubChat } from "./chatScrub";

const CACHE_KEY = "boss_buddy_chat_v2";
const IDLE_MS = 12000;
const WAITING_MS = 2500;
const PHOTO_TYPES = ["photo", "stack", "variation", "variation_setup", "variation_review"];

const blank = { messages: [], cards: [], tasks: [], epoch: null, rev: 0, ready: false, trouble: "" };
let state = blank;
let owner = null;
let started = false;
let timer = null;
let syncing = null;
const dirtyMessages = new Set();
const dirtyCards = new Set();
const inFlight = new Set(); // message and card ids this screen is waiting on
const listeners = new Set();

const newId = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function publish(next) {
  state = { ...state, ...next };
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      owner, epoch: state.epoch,
      messages: state.messages.slice(-200).map((m) => ({ ...m, text: scrubChat(m.text) })),
      cards: state.cards.filter((c) => !PHOTO_TYPES.includes(c.type)).slice(-60),
      unsaved: [[...dirtyMessages], [...dirtyCards]],
    }));
  } catch {}
  listeners.forEach((listener) => listener());
}

/** Applies a React-style update, and notes which items the PC has not seen yet. */
function change(key, dirty, prefix, update, save = true) {
  const before = state[key];
  const list = typeof update === "function" ? update(before) : update;
  const known = new Map(before.map((item) => [item.id, item]));
  const seen = new Set();
  const next = [];
  for (const raw of list) {
    const item = raw.id ? raw : { ...raw, id: newId(prefix), at: Date.now() };
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (save && known.get(item.id) !== item) dirty.add(item.id);
    next.push(item);
  }
  publish({ [key]: next });
  if (save && dirty.size) queueSync();
}
export const setMessages = (update) => change("messages", dirtyMessages, "m", update);
export const setCards = (update) => change("cards", dirtyCards, "c", update);

let syncTimer = null;
function queueSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => sync(), 400);
}

/** Lays the PC's copy over the phone's, keeping what the PC has not saved yet. */
function adopt(server) {
  if (!server?.ok || server.unchanged) { if (state.trouble || !state.ready) publish({ trouble: "", ready: true }); return; }
  const cleared = state.epoch && server.epoch !== state.epoch;
  if (cleared) { dirtyMessages.clear(); dirtyCards.clear(); }
  const mine = cleared ? [] : state.messages;
  const serverIds = new Set(server.messages.map((m) => m.id));
  const local = new Map(mine.map((m) => [m.id, m]));
  // It did arrive after all, so take back "I never got that".
  for (const id of [...dirtyMessages]) if (id.startsWith("lost-") && serverIds.has(id.slice(5))) { dirtyMessages.delete(id); dirtyMessages.delete(id.slice(5)); local.delete(id); }
  const messages = server.messages.map((m) => (dirtyMessages.has(m.id) ? local.get(m.id) || m : m));
  for (const m of mine) {
    if (serverIds.has(m.id)) continue;
    if (inFlight.has(m.id) || dirtyMessages.has(m.id)) messages.push(m);
    else if (m.state === "working") {
      // Sent as the phone went to sleep, and it never arrived.
      messages.push({ ...m, state: undefined }, undelivered(m.id, m.text));
      dirtyMessages.add(m.id); dirtyMessages.add(`lost-${m.id}`);
    }
  }
  const mineCards = new Map((cleared ? [] : state.cards).map((c) => [c.id, c]));
  const cards = server.cards.map((c) => {
    const own = mineCards.get(c.id);
    if (own && (dirtyCards.has(c.id) || (inFlight.has(c.id) && c.state === "ask"))) return own;
    // Photo work in progress lives only on this phone; keep those parts.
    return own ? { ...own, ...c } : c;
  });
  const serverCards = new Set(server.cards.map((c) => c.id));
  for (const c of mineCards.values()) if (!serverCards.has(c.id) && (dirtyCards.has(c.id) || inFlight.has(c.id) || (PHOTO_TYPES.includes(c.type) && c.state !== "cancelled"))) cards.push(c);
  publish({ messages, cards, tasks: server.tasks || [], epoch: server.epoch, rev: server.rev, ready: true, trouble: "" });
}

const undelivered = (id, text) => ({ id: `lost-${id}`, at: Date.now(), role: "buddy", tone: "error", outcome: "failed", retry: text, text: "I could not reach the BossListers PC, so I never got that message. Nothing was done." });

async function call(url, options) {
  const response = await authedFetch(url, options);
  const json = await response.json().catch(() => ({ ok: false, error: `BossListers answered with an error (${response.status}).` }));
  return json;
}

export async function refresh(full = false) {
  if (!getSession()?.accessToken) return;
  try {
    const json = await call(full ? "/api/buddy/history" : `/api/buddy/history?rev=${encodeURIComponent(`${state.epoch}:${state.rev}`)}`);
    if (json.ok) { adopt(json); if (dirtyMessages.size || dirtyCards.size) await sync(); }
    else publish({ trouble: json.error || "The saved chat could not be loaded.", ready: true });
  } catch {
    publish({ trouble: "I can't reach the BossListers PC. Showing the chat saved on this phone.", ready: true });
  }
}

async function sync() {
  if (syncing) { await syncing; if (!dirtyMessages.size && !dirtyCards.size) return; }
  const messages = state.messages.filter((m) => dirtyMessages.has(m.id));
  const cards = state.cards.filter((c) => dirtyCards.has(c.id));
  if (!messages.length && !cards.length) { dirtyMessages.clear(); dirtyCards.clear(); return; }
  syncing = (async () => {
    try {
      const json = await call("/api/buddy/history", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ epoch: state.epoch, messages, cards: cards.map(({ chunkResults: _c, analyses: _a, progress: _p, ...card }) => card) }) });
      if (!json.ok) { publish({ trouble: json.error || "This chat is not being saved on the PC." }); return; }
      // Anything edited again while this was on its way stays marked as unsaved.
      for (const m of messages) if (state.messages.includes(m)) dirtyMessages.delete(m.id);
      for (const c of cards) if (state.cards.includes(c)) dirtyCards.delete(c.id);
      adopt(json);
    } catch {
      publish({ trouble: "I can't reach the BossListers PC. This chat is saved on this phone for now." });
    }
  })();
  await syncing;
  syncing = null;
}

function schedule() {
  clearTimeout(timer);
  const waiting = state.messages.some((m) => m.state === "working") || state.cards.some((c) => c.action && c.state === "working");
  timer = setTimeout(async () => {
    if (document.visibilityState === "visible") await refresh();
    schedule();
  }, waiting ? WAITING_MS : IDLE_MS);
}

/** Starts, or restarts for a different sign-in. Safe to call from every screen. */
export function startChat() {
  const session = getSession();
  if (!session?.accessToken) return;
  const who = session.email || "signed-in";
  if (started && owner === who) return;
  owner = who;
  dirtyMessages.clear(); dirtyCards.clear(); inFlight.clear();
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch {}
  if (saved?.owner === who) {
    for (const id of saved.unsaved?.[0] || []) dirtyMessages.add(id);
    for (const id of saved.unsaved?.[1] || []) dirtyCards.add(id);
    publish({ ...blank, messages: saved.messages || [], cards: saved.cards || [], epoch: saved.epoch || null });
  } else publish({ ...blank });
  try { sessionStorage.removeItem("boss_buddy_chat"); } catch {}
  refresh().then(() => {
    // Photos are too big to keep, so photo work cannot carry on after a restart.
    if (state.cards.some((c) => PHOTO_TYPES.includes(c.type) && c.state === "working"))
      setCards((list) => list.map((c) => (PHOTO_TYPES.includes(c.type) && c.state === "working" ? { ...c, state: "failed", phase: "preparing", result: "This stopped when the app closed. Send the photos again." } : c)));
  });
  if (!started) {
    started = true;
    const wake = () => { if (document.visibilityState === "visible") refresh().then(schedule); };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("online", wake);
  }
  schedule();
}

/** Sends one message. Returns the server's answer, or null when it is not back yet. */
export async function sendMessage(text, { page, localModel } = {}) {
  const id = newId("m");
  const history = [...state.messages, { role: "user", text }].slice(-12).map((m) => ({ role: m.role, text: m.text }));
  inFlight.add(id);
  change("messages", dirtyMessages, "m", (list) => [...list, { id, at: Date.now(), role: "user", text, state: "working" }], false);
  schedule();
  try {
    const json = await call("/api/buddy/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messageId: id, messages: history, page, previousPage: previousPage(page), localModel }) });
    const reply = json.message || { id: newId("m"), at: Date.now(), role: "buddy", tone: "error", outcome: "failed", retry: text, text: json.error || "Something went wrong and I have no answer. Nothing was changed." };
    if (!json.message) { dirtyMessages.add(id); dirtyMessages.add(reply.id); }
    publish({
      ...(json.tasks ? { tasks: json.tasks } : {}),
      messages: [...state.messages.map((m) => (m.id === id ? { ...m, state: undefined } : m)).filter((m) => m.id !== reply.id), reply],
      cards: [...state.cards.filter((c) => !(json.cards || []).some((n) => n.id === c.id)), ...(json.cards || [])],
    });
    if (!json.message) queueSync();
    return json;
  } catch {
    // The phone slept or lost the network. The PC may still be working on it.
    inFlight.delete(id);
    await refresh(true);
    if (state.trouble && state.messages.some((m) => m.id === id && m.state === "working")) {
      dirtyMessages.add(id); dirtyMessages.add(`lost-${id}`);
      publish({ messages: [...state.messages.map((m) => (m.id === id ? { ...m, state: undefined } : m)), undelivered(id, text)] });
    }
    return null;
  } finally {
    inFlight.delete(id);
    schedule();
  }
}

/** Runs a card Josh pressed Confirm on. The PC decides, so it can only run once. */
export async function confirmCard(card, extra = {}) {
  if (inFlight.has(card.id)) return null;
  inFlight.add(card.id);
  try {
    if (dirtyCards.has(card.id)) await sync();
    change("cards", dirtyCards, "c", (list) => list.map((c) => (c.id === card.id ? { ...c, state: "working" } : c)), false);
    const json = await call("/api/buddy/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: card.action, cardId: card.id, ...extra }) });
    change("cards", dirtyCards, "c", (list) => list.map((c) => (c.id === card.id ? { ...c, state: json.ok ? "done" : "failed", result: json.message || json.error } : c)), false);
    inFlight.delete(card.id);
    await refresh();
    return json;
  } catch {
    // Not known whether it ran. The PC's copy of the card settles it.
    inFlight.delete(card.id);
    await refresh(true);
    return null;
  } finally {
    inFlight.delete(card.id);
    schedule();
  }
}

/** Empties the conversation everywhere. Returns an error to show, or "". */
export async function clearChat() {
  try {
    const json = await call("/api/buddy/history", { method: "DELETE" });
    if (!json.ok) return json.error || "The chat could not be cleared.";
    dirtyMessages.clear(); dirtyCards.clear();
    publish({ messages: [], cards: [], epoch: json.epoch, rev: json.rev, trouble: "" });
    return "";
  } catch {
    return "I can't reach the BossListers PC, so the chat was not cleared.";
  }
}

/** Cards still worth showing: a finished one is already a line in the chat. */
function shownCards(chat) {
  const told = new Set(chat.messages.map((m) => m.id));
  return chat.cards.filter((c) => c.state !== "cancelled" && !(c.action && ["done", "failed"].includes(c.state) && told.has(`done-${c.id}`)));
}

export function useBuddyChat() {
  const chat = useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => state, () => blank);
  return { ...chat, shown: shownCards(chat), working: chat.messages.some((m) => m.state === "working") };
}
