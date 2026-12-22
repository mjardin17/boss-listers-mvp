"use strict";

// Reads Josh's plain chat words and works out which builder he means and what
// he wants sent. "send this to Arena" and "ask AI Studio to fix X" both work.
//
// Nothing here runs a model: the wording Josh uses is predictable, so the
// routing stays predictable too. The free model is only used later, to explain
// the builder's answer in plain words.

const { listBuilderChats, aliasesFor } = require("./builderChats");
const { classifyRequest } = require("./builderSafety");

const SEND_WORDS = /\b(send|forward|pass|give|put|share|post|drop)\b/i;
const ASK_WORDS = /\b(ask|tell|have|get|use|let)\b/i;
const OPEN_PHRASE = /\b(open|show|pull\s+up|launch|visit|go\s+to|sign\s+in|log\s+in|login|get\s+(?:me\s+)?to)\b/i;
const SIGN_IN_ONLY = /^(?:for\s+)?(?:sign[- ]?in|log[- ]?in|login|page|screen|tab|chat)(?:\s+(?:page|screen|part|please))?[.!?]*$/i;

function wordBoundaryOk(text, index, length) {
  const before = index > 0 ? text[index - 1] : " ";
  const after = index + length < text.length ? text[index + length] : " ";
  return !/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after);
}

/** Finds the builder Josh named, preferring the longest matching alias. */
function findBuilderInText(value, chats) {
  const lower = value.toLowerCase();
  let best = null;
  for (const chat of chats) {
    for (const alias of aliasesFor(chat)) {
      const index = lower.indexOf(alias);
      if (index < 0) continue;
      if (!wordBoundaryOk(lower, index, alias.length)) continue;
      if (!best || alias.length > best.alias.length) best = { chat, alias, index };
    }
  }
  return best;
}

function stripLead(text) {
  return String(text || "").replace(/^[\s:;,\-–—]+/, "").replace(/^to\s+/i, "").trim();
}

/** Finds all builders Josh named in text, deduplicated by chat id. */
function findBuildersInText(value, chats) {
  const lower = value.toLowerCase();
  const seen = new Set();
  const matches = [];
  for (const chat of chats) {
    let best = null;
    for (const alias of aliasesFor(chat)) {
      const index = lower.indexOf(alias);
      if (index < 0) continue;
      if (!wordBoundaryOk(lower, index, alias.length)) continue;
      if (!best || alias.length > best.alias.length) best = { chat, alias, index };
    }
    if (best && !seen.has(chat.id)) {
      seen.add(chat.id);
      matches.push(best);
    }
  }
  matches.sort((a, b) => a.index - b.index);
  return matches;
}

/**
 * Works out what Josh asked for.
 * Returns null when he did not name a builder, otherwise
 * { action, chat, chats, alias, prompt, promptSource, risk, needsText }.
 */
function parseBuilderCommand(text, { chats, previousText = "" } = {}) {
  const value = String(text || "").trim();
  if (!value) return null;
  const list = Array.isArray(chats) ? chats : listBuilderChats();
  if (!list.length) return null;
  const found = findBuilderInText(value, list);
  if (!found) return null;

  const before = value.slice(0, found.index).trim();
  const after = value.slice(found.index + found.alias.length).trim();
  let prompt = "";
  let promptSource = "message";

  const sendTo = /^(?:(?:please|can you|could you|would you)\s+)?(?:send|forward|pass|give|put|share|post|drop)\b[\s\S]*\bto$/i.test(before);
  const askBuilder = /^(?:(?:please|can you|could you|would you)\s+)?(?:ask|tell|have|get|use|let)\b(?:\s+the)?$/i.test(before);
  const openIntent = OPEN_PHRASE.test(before) || (!before && SIGN_IN_ONLY.test(after));

  if (openIntent) {
    const allMatches = findBuildersInText(value, list);
    return {
      action: "open",
      chat: found.chat,
      chats: allMatches.map((m) => m.chat),
      alias: found.alias,
      prompt: "",
      promptSource: "open",
      risk: { tier: "none" },
      needsText: false,
    };
  }

  if (sendTo) {
    prompt = stripLead(after);
    if (!prompt) {
      prompt = String(previousText || "").trim();
      promptSource = "previous";
    }
  } else if (askBuilder) {
    prompt = stripLead(after);
  } else if (/^:/.test(after)) {
    prompt = stripLead(after);
  } else if (!before) {
    prompt = stripLead(after);
  } else {
    // The builder name is only mentioned in passing. Not a builder request.
    return null;
  }

  const risk = classifyRequest(prompt);
  return {
    action: "run",
    chat: found.chat,
    chats: [found.chat],
    alias: found.alias,
    prompt,
    promptSource,
    risk,
    needsText: !prompt,
  };
}

/** A short "what did you mean" list for Josh. */
function builderNames(chats) {
  return (Array.isArray(chats) ? chats : listBuilderChats()).map((chat) => chat.name).filter(Boolean);
}

module.exports = { parseBuilderCommand, findBuilderInText, builderNames, SEND_WORDS, ASK_WORDS };
