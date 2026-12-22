"use strict";

// Josh's saved list of AI builder chats: the name he calls it, the chat URL,
// and the account he signs in with. It uses Buddy's existing local JSON
// persistence pattern; the browser profile and browser controller are shared
// with Buddy's other skills.
//
// Nothing secret is kept here: no password, no one-time code, no token.
// Josh signs in himself in Buddy's saved browser profile; Buddy never types
// those.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { assertPublicHttpsUrl } = require("./browser");

const CHATS_FILE = path.join(process.cwd(), ".buddy-builder-chats.json");
const MAX_NAME = 60;
const MAX_ACCOUNT = 60;
const MAX_URL = 500;

// The two builders Josh named. Josh can rename them, point them at a
// specific chat URL, and say which account each one uses.
const DEFAULT_CHATS = [
  { id: "default-arena", name: "Arena", url: "https://arena.ai/", account: "", aliases: ["arena", "arena ai", "arena.ai"], builtIn: true },
  { id: "default-ai-studio", name: "AI Studio", url: "https://aistudio.google.com/", account: "", aliases: ["ai studio", "aistudio", "google ai studio", "google studio", "google studios"], builtIn: true },
];

function isValidChat(chat) {
  return Boolean(chat && typeof chat.id === "string" && chat.id && typeof chat.name === "string" && chat.name.trim() && typeof chat.url === "string" && chat.url.trim());
}

function readStore(file = CHATS_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return { exists: true, chats: Array.isArray(parsed.chats) ? parsed.chats.filter(isValidChat) : [] };
  } catch {
    return { exists: false, chats: [] };
  }
}

function writeStore(chats, file = CHATS_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ chats }, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function cleanName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  if (!name) throw new Error("Give this builder chat a name.");
  return name;
}

function cleanAccount(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_ACCOUNT);
}

function cleanUrl(value) {
  const url = assertPublicHttpsUrl(String(value || "").trim());
  if (url.length > MAX_URL) throw new Error("That builder URL is too long.");
  return url;
}

/** The host a builder chat lives on. A builder tab never leaves its host. */
function chatHost(chat) {
  try { return new URL(String(chat?.url || "")).host.toLowerCase(); } catch { return ""; }
}

/** Every word Josh might use for this builder, so "send this to Arena" works. */
function aliasesFor(chat) {
  const found = new Set();
  const name = String(chat?.name || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (name) found.add(name);
  for (const alias of Array.isArray(chat?.aliases) ? chat.aliases : []) {
    const value = String(alias || "").toLowerCase().trim();
    if (value) found.add(value);
  }
  const host = chatHost(chat);
  if (host) {
    const label = host.split(".")[0];
    if (label && label !== "www" && label.length > 2) found.add(label);
  }
  return [...found].filter(Boolean).sort((a, b) => b.length - a.length);
}

/** Josh's saved builder chats. The built-ins show until he saves his own list. */
function listBuilderChats({ file = CHATS_FILE } = {}) {
  const store = readStore(file);
  if (!store.exists) return DEFAULT_CHATS.map((chat) => ({ ...chat, aliases: [...chat.aliases], createdAt: null, updatedAt: null }));
  return store.chats.map((chat) => ({ ...chat, aliases: Array.isArray(chat.aliases) ? chat.aliases : [], account: String(chat.account || "") }));
}

/** One saved builder chat by id, name or alias. */
function findBuilderChat({ id, name, chats, file = CHATS_FILE } = {}) {
  const list = Array.isArray(chats) ? chats : listBuilderChats({ file });
  const wanted = String(id || name || "").trim().toLowerCase();
  if (!wanted) return null;
  return list.find((chat) => String(chat.id).toLowerCase() === wanted)
    || list.find((chat) => String(chat.name || "").toLowerCase() === wanted)
    || list.find((chat) => aliasesFor(chat).includes(wanted))
    || null;
}

/** Saves a new builder chat or edits one Josh already has. */
function saveBuilderChat({ id, name, url, account, file = CHATS_FILE, now = () => new Date().toISOString() } = {}) {
  const clean = { name: cleanName(name), url: cleanUrl(url), account: cleanAccount(account) };
  const store = readStore(file);
  const chats = store.exists ? store.chats : DEFAULT_CHATS.map((chat) => ({ ...chat, createdAt: null, updatedAt: null }));
  const existing = id ? chats.find((chat) => String(chat.id) === String(id)) : null;
  if (existing) {
    existing.name = clean.name;
    existing.url = clean.url;
    existing.account = clean.account;
    existing.updatedAt = now();
    writeStore(chats, file);
    return existing;
  }
  const chat = { id: crypto.randomUUID(), ...clean, aliases: [], createdAt: now(), updatedAt: now() };
  chats.push(chat);
  writeStore(chats, file);
  return chat;
}

/** Removes one builder chat from Josh's saved list. */
function deleteBuilderChat({ id, file = CHATS_FILE } = {}) {
  const store = readStore(file);
  const chats = store.exists ? store.chats : DEFAULT_CHATS.map((chat) => ({ ...chat, createdAt: null, updatedAt: null }));
  const next = chats.filter((chat) => String(chat.id) !== String(id || ""));
  if (next.length === chats.length) return false;
  writeStore(next, file);
  return true;
}

module.exports = { CHATS_FILE, DEFAULT_CHATS, listBuilderChats, findBuilderChat, saveBuilderChat, deleteBuilderChat, chatHost, aliasesFor, cleanName, cleanUrl, cleanAccount };
