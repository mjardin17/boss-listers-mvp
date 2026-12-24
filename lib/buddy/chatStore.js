"use strict";
// lib/buddy/chatStore.js
// Josh's Buddy conversation, kept on the BossListers PC so it survives closing
// the app, locking the phone and changing pages. One git-ignored JSON file per
// tenant, the same way the intake queue is kept. No database change.
//
// The server writes both sides of each turn, so an answer that lands while the
// phone is asleep is still there when he comes back.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { scrubChat } = require("./chatScrub");

const MAX_MESSAGES = 200;
const MAX_OPEN_CARDS = 60;
const MAX_CLOSED_CARDS = 20;
const MAX_CARD_BYTES = 40_000;
// Longer than the 300 seconds a chat or confirm request may run.
const STALE_MS = 6 * 60 * 1000;
const ID = /^[\w-]{1,80}$/;
const PHOTO_TYPES = new Set(["photo", "stack", "variation", "variation_setup", "variation_review"]);
const CARD_STATES = new Set(["ask", "working", "done", "failed", "cancelled"]);
const OUTCOMES = new Set(["answered", "done", "lounge", "needs_ok", "failed"]);
// Values an action needs exactly as they are. Everything else is scrubbed.
const EXACT_KEYS = /(?:^|_)(?:sku|id|ids|url|urls|image|images|slug|link|tracking_number)$|(?:Id|Ids|Url|Urls|Sku|Skus|Key|Path|Sha256)$|^(?:type|operation|platforms|skus|target|site|decision)$/;

const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;
const empty = () => ({ epoch: newId("chat"), rev: 0, messages: [], cards: [], tasks: [] });

function fileFor(tenantId) {
  const id = String(tenantId || "");
  if (!/^[A-Za-z0-9-]{1,80}$/.test(id)) throw new Error("A valid tenant is required for Buddy chat.");
  const dir = process.env.BUDDY_CHAT_DIR || path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "buddy-chat");
  return path.join(dir, `${id}.json`);
}

function read(tenantId) {
  const file = fileFor(tenantId);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return empty();
    throw error;
  }
  try {
    const saved = JSON.parse(raw);
    if (!saved || !Array.isArray(saved.messages)) throw new Error("not a chat");
    return { ...empty(), ...saved, cards: saved.cards || [], tasks: saved.tasks || [] };
  } catch {
    // Keep the damaged file so it can be looked at; never write over it.
    fs.renameSync(file, `${file}.damaged-${Date.now()}`);
    return empty();
  }
}

function write(tenantId, chat) {
  const file = fileFor(tenantId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const open = chat.cards.filter((card) => ["ask", "working"].includes(card.state)).slice(-MAX_OPEN_CARDS);
  const closed = chat.cards.filter((card) => !["ask", "working"].includes(card.state)).slice(-MAX_CLOSED_CARDS);
  const keep = new Set([...open, ...closed]);
  // "Needs your OK" goes out once every card under that message is settled.
  const waiting = new Set(open.map((card) => card.id));
  const messages = chat.messages.slice(-MAX_MESSAGES).map((message) => {
    if (message.outcome !== "needs_ok" || !message.cardIds || message.cardIds.some((id) => waiting.has(id))) return message;
    const { outcome: _outcome, ...rest } = message;
    return rest;
  });
  const next = { ...chat, rev: chat.rev + 1, messages, cards: chat.cards.filter((card) => keep.has(card)) };
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
  fs.renameSync(temp, file);
  return next;
}

function cleanLinks(links) {
  return (Array.isArray(links) ? links : [])
    .filter((item) => item?.label && typeof item.path === "string" && item.path.startsWith("/") && !item.path.startsWith("//"))
    .slice(0, 12)
    .map((item) => ({ label: String(item.label).slice(0, 60), path: item.path.slice(0, 300) }));
}

function cleanMessage(raw) {
  if (!raw || !["user", "buddy"].includes(raw.role) || !String(raw.text || "").trim()) return null;
  const message = {
    id: ID.test(String(raw.id || "")) ? String(raw.id) : newId("m"),
    role: raw.role,
    text: scrubChat(raw.text),
    at: Number.isFinite(Number(raw.at)) && Number(raw.at) > 0 ? Number(raw.at) : Date.now(),
  };
  if (raw.state === "working") message.state = "working";
  if (raw.tone === "error") message.tone = "error";
  if (OUTCOMES.has(raw.outcome)) message.outcome = raw.outcome;
  if (Array.isArray(raw.cardIds)) message.cardIds = raw.cardIds.map(String).filter((id) => ID.test(id)).slice(0, 60);
  if (raw.offerLounge === true) message.offerLounge = true;
  for (const key of ["note", "data", "provider", "model", "retry", "taskId", "replyTo"]) if (raw[key]) message[key] = scrubChat(raw[key], 1500);
  if (Array.isArray(raw.checked) && raw.checked.length) message.checked = raw.checked.slice(0, 6).map((item) => scrubChat(item, 120));
  const links = cleanLinks(raw.links);
  if (links.length) message.links = links;
  if (raw.builderApproval) {
    const a = raw.builderApproval;
    message.builderApproval = { chatId: String(a.chatId || ""), chatName: scrubChat(a.chatName, 80), prompt: scrubChat(a.prompt, 1500), reason: scrubChat(a.reason, 300), ...(a.state ? { state: String(a.state).slice(0, 20), message: scrubChat(a.message, 1500) } : {}) };
  }
  return message;
}

function cleanValue(value, key = "", depth = 0) {
  if (typeof value === "string") {
    if (value.startsWith("data:")) return undefined;
    return EXACT_KEYS.test(key) ? value.slice(0, 2000) : scrubChat(value);
  }
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (depth > 6 || typeof value !== "object") return undefined;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => cleanValue(item, key, depth + 1)).filter((item) => item !== undefined);
  const out = {};
  for (const [name, item] of Object.entries(value)) {
    if (/base64|chunkResults|analyses|progress/i.test(name)) continue;
    const clean = cleanValue(item, name, depth + 1);
    if (clean !== undefined) out[name] = clean;
  }
  return out;
}

function cleanCard(raw) {
  if (!raw || !ID.test(String(raw.id || "")) || !CARD_STATES.has(raw.state)) return null;
  const type = String(raw.type || raw.action?.type || "");
  if (!type || (!raw.action && !PHOTO_TYPES.has(type))) return null;
  const card = { ...cleanValue(raw), id: String(raw.id), type, state: raw.state, at: Number(raw.at) || Date.now() };
  return JSON.stringify(card).length <= MAX_CARD_BYTES ? card : null;
}

function upsert(list, items) {
  const next = [...list];
  for (const item of items) {
    const index = next.findIndex((old) => old.id === item.id);
    if (index < 0) next.push(item);
    else next[index] = { ...item, at: next[index].at };
  }
  return next;
}

/** Marks work that can no longer finish, so nothing says "Working" for ever. */
function settleStale(chat, now) {
  let changed = false;
  const replies = [];
  const messages = chat.messages.map((message) => {
    if (message.state !== "working" || now - (message.startedAt || message.at) < STALE_MS) return message;
    changed = true;
    replies.push(cleanMessage({ role: "buddy", id: `late-${message.id}`.slice(0, 80), at: now, tone: "error", outcome: "failed", replyTo: message.id, retry: message.text, text: "I stopped before I finished that one, probably because the app restarted. Nothing was posted or changed without a card you confirmed." }));
    const { state: _state, ...rest } = message;
    return rest;
  });
  const cards = chat.cards.map((card) => {
    if (card.state !== "working" || PHOTO_TYPES.has(card.type) || now - (card.startedAt || card.at) < STALE_MS) return card;
    changed = true;
    return { ...card, state: "failed", result: "I did not see this finish. Check the item itself before asking again." };
  });
  return changed ? { ...chat, messages: [...messages, ...replies], cards } : null;
}

const view = (chat) => ({ epoch: chat.epoch, rev: chat.rev, messages: chat.messages, cards: chat.cards, tasks: chat.tasks.slice(-30).map(({ id, who, status }) => ({ id, who, status })) });

function loadChat(tenantId, now = Date.now()) {
  const chat = read(tenantId);
  const settled = settleStale(chat, now);
  if (settled) return view(write(tenantId, settled));
  return view(chat.rev ? chat : write(tenantId, chat));
}

/**
 * Adds or updates what a screen sends up. A screen still holding a cleared
 * conversation has the old epoch; its items are ignored, not brought back.
 */
function saveItems(tenantId, { epoch, messages = [], cards = [] } = {}) {
  const chat = read(tenantId);
  if (epoch && epoch !== chat.epoch) return view(chat);
  const cleanMessages = messages.slice(-MAX_MESSAGES).map(cleanMessage).filter(Boolean)
    // Only the server decides that a question is being worked on, or finished.
    .filter((item) => !chat.messages.some((old) => old.id === item.id && old.role === "user"))
    .map(({ state: _state, ...item }) => item);
  const cleanCards = cards.slice(-MAX_OPEN_CARDS).map(cleanCard).filter(Boolean)
    // A finished card never reopens: that is how something would post twice.
    .filter((item) => { const old = chat.cards.find((card) => card.id === item.id); return !old || PHOTO_TYPES.has(old.type) || old.state === "ask"; })
    .map((item) => { const old = chat.cards.find((card) => card.id === item.id); const { startedAt: _startedAt, ...rest } = item; return old?.startedAt ? { ...rest, startedAt: old.startedAt } : rest; });
  if (!cleanMessages.length && !cleanCards.length) return view(chat);
  return view(write(tenantId, { ...chat, messages: upsert(chat.messages, cleanMessages), cards: upsert(chat.cards, cleanCards) }));
}

/** Saves Josh's message the moment it arrives. */
function beginTurn(tenantId, { id, text, now = Date.now() }) {
  const chat = read(tenantId);
  const message = cleanMessage({ id, role: "user", text, state: "working", at: now });
  message.startedAt = now;
  write(tenantId, { ...chat, messages: upsert(chat.messages, [message]) });
  return { id: message.id, epoch: chat.epoch };
}

/** Saves the answer and its cards. If he cleared the chat meanwhile, it stays cleared. */
function finishTurn(tenantId, { id, reply, actions = [], now = Date.now() }) {
  const chat = read(tenantId);
  const message = cleanMessage({ ...reply, role: "buddy", id: newId("m"), at: now, replyTo: id });
  const cards = actions.map((action) => cleanCard({ id: newId("card"), action, type: action.type, summary: action.summary, state: "ask", at: now })).filter(Boolean);
  if (cards.length) message.cardIds = cards.map((card) => card.id);
  if (!chat.messages.some((item) => item.id === id)) return { message, cards, epoch: chat.epoch, rev: chat.rev };
  const messages = chat.messages.map((item) => {
    if (item.id !== id) return item;
    const { state: _state, startedAt: _startedAt, ...rest } = item;
    return rest;
  });
  const next = write(tenantId, { ...chat, messages: [...messages, message], cards: [...chat.cards, ...cards] });
  return { message, cards, tasks: view(next).tasks, epoch: next.epoch, rev: next.rev };
}

/** Takes a card for running, once. Another screen or a double tap gets told so. */
function claimCard(tenantId, cardId, now = Date.now()) {
  if (!cardId) return { ok: true, known: false };
  const chat = read(tenantId);
  const card = chat.cards.find((item) => item.id === cardId);
  if (!card) return { ok: true, known: false };
  // The phone marks photo work as running before it asks; `startedAt` is what
  // says the PC has already taken it.
  const free = card.state === "ask" || (PHOTO_TYPES.has(card.type) && card.state === "working" && !card.startedAt);
  if (!free) {
    const why = { working: "That card is already running.", done: `That card was already confirmed. ${card.result || ""}`.trim(), cancelled: "That card was cancelled. Ask me again if you still want it.", failed: `That card already ran and did not finish. ${card.result || ""} Ask me again to make a new one.`.replace(/\s+/g, " ") }[card.state];
    return { ok: false, known: true, state: card.state, error: why };
  }
  write(tenantId, { ...chat, cards: chat.cards.map((item) => (item.id === cardId ? { ...item, state: "working", startedAt: now } : item)) });
  return { ok: true, known: true };
}

/** Records how a card ended, on the card and as a line in the chat. */
function finishCard(tenantId, cardId, { ok, result, now = Date.now() }) {
  const chat = read(tenantId);
  const card = chat.cards.find((item) => item.id === cardId);
  if (!card) return null;
  const text = scrubChat(result || (ok ? "Done." : "That did not finish."));
  const what = scrubChat(card.summary || "", 400);
  const message = cleanMessage({ id: `done-${cardId}`.slice(0, 80), role: "buddy", at: now, outcome: ok ? "done" : "failed", ...(ok ? {} : { tone: "error" }), text: ok ? `${text}${what ? `\nWhat you confirmed: ${what}` : ""}` : `Not done. ${text}` });
  const next = write(tenantId, { ...chat, cards: chat.cards.map((item) => (item.id === cardId ? { ...item, state: ok ? "done" : "failed", result: text } : item)), messages: upsert(chat.messages, [message]) });
  return { message, card: next.cards.find((item) => item.id === cardId) || null };
}

/** Empties the conversation and its cards. Work already sent to the Lounge is kept. */
function clearChat(tenantId) {
  const chat = read(tenantId);
  return view(write(tenantId, { ...empty(), rev: chat.rev, tasks: chat.tasks }));
}

module.exports = { MAX_MESSAGES, STALE_MS, PHOTO_TYPES, read, write, newId, cleanMessage, upsert, loadChat, saveItems, beginTurn, finishTurn, claimCard, finishCard, clearChat, view };
