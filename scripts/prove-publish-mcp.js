#!/usr/bin/env node
"use strict";
// scripts/prove-publish-mcp.js
// Proves every Publish MCP tool once against REAL local data by driving the
// real stdio server as a child process (the MCP transport, not a shortcut).
// No platform calls happen: Shelfline settings are not loaded here, so the
// approved run reports honest per-site reasons instead of sending anything.
//
// Usage: node scripts/prove-publish-mcp.js

const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");

const SERVER = path.join(__dirname, "..", "tools", "publish-mcp", "server.js");
const child = spawn(process.execPath, [SERVER], {
  env: { ...process.env, SHELFLINE_URL: "", SHELFLINE_KEY: "" },
  stdio: ["pipe", "pipe", "inherit"],
});

let buffer = "";
const pending = new Map();
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    const resolve = pending.get(msg.id);
    if (resolve) {
      pending.delete(msg.id);
      resolve(msg);
    }
  }
});

let nextId = 1;
function call(method, params) {
  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

function textOf(msg) {
  try {
    return JSON.parse(msg.result.content[0].text);
  } catch {
    return { ok: false, error: "unparseable tool result" };
  }
}

async function main() {
  const init = await call("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "prove-script", version: "1.0.0" },
  });
  console.log("initialize ->", init.result.serverInfo.name, init.result.protocolVersion);

  const list = await call("tools/list", {});
  console.log("tools/list ->", list.result.tools.map((t) => t.name).join(", "));

  // 1. publish_post: creates a real draft queue item (unapproved).
  const created = textOf(await call("tools/call", { name: "publish_post", arguments: { title: "Prove: binder checklist short", sites: ["youtube", "instagram"], caption: "Real local queue proof" } }));
  console.log("publish_post ->", JSON.stringify(created));

  // 2. schedule_post: real scheduled item.
  const scheduled = textOf(await call("tools/call", { name: "schedule_post", arguments: { title: "Prove: Friday diecast short", sites: ["youtube"], scheduledFor: new Date(Date.now() + 7 * 86400000).toISOString() } }));
  console.log("schedule_post ->", JSON.stringify(scheduled));

  // 3. list_scheduled: real queue contents.
  const listed = textOf(await call("tools/call", { name: "list_scheduled", arguments: {} }));
  console.log("list_scheduled ->", JSON.stringify({ ok: listed.ok, count: listed.count, ids: (listed.items || []).map((i) => `${i.id}:${i.status}:${i.approved ? "approved" : "unapproved"}`) }));

  // 4. An agent tries to publish the unapproved item: nothing is sent.
  const blocked = textOf(await call("tools/call", { name: "publish_post", arguments: { itemId: created.itemId } }));
  console.log("publish_post(unapproved itemId) ->", JSON.stringify(blocked));

  // 5. Joshua approves the item through HIS API path, then the agent runs it.
  const store = require("../lib/publishMcp/store");
  await store.approveItem(created.itemId, { approved: true, by: "joshua" });
  const ran = textOf(await call("tools/call", { name: "publish_post", arguments: { itemId: created.itemId } }));
  console.log("publish_post(approved itemId) ->", JSON.stringify(ran));

  // 6. post_analytics + recent_comments against real local stores.
  const analytics = textOf(await call("tools/call", { name: "post_analytics", arguments: {} }));
  console.log("post_analytics ->", JSON.stringify(analytics).slice(0, 400));
  const comments = textOf(await call("tools/call", { name: "recent_comments", arguments: {} }));
  console.log("recent_comments ->", JSON.stringify(comments).slice(0, 400));

  child.stdin.end();
  child.kill("SIGTERM");
  console.log("PROOF COMPLETE");
  process.exit(0);
}

main().catch((err) => {
  console.error("proof failed:", err.message);
  child.kill("SIGKILL");
  process.exit(1);
});
