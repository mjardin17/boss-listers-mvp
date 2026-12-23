#!/usr/bin/env node
"use strict";
// tools/publish-mcp/server.js
// Publish MCP server (stdio, JSON-RPC 2.0) — same pattern as the Empire Data
// MCP: a local stdio process an MCP client (Buddy Lounge, Claude Desktop, …)
// launches. It exposes the publish tools; it can never approve anything.
//
// Run: node tools/publish-mcp/server.js
// Env: DATA_DIR (queue + logs), SHELFLINE_URL / SHELFLINE_KEY (YouTube hand-off).

const { TOOLS, runTool, toolResult } = require("../../lib/publishMcp/tools");

const SERVER_INFO = { name: "bosslisters-publish-mcp", version: "1.0.0" };
const PROTOCOL_VERSION = "2024-11-05";

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function reply(id, result) {
  writeMessage({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handle(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;

  // Notifications have no id and expect no reply.
  if (id === undefined || id === null) {
    if (method === "notifications/initialized" || method === "notifications/cancelled") return;
    return;
  }

  switch (method) {
    case "initialize":
      reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;
    case "ping":
      reply(id, {});
      return;
    case "tools/list":
      reply(id, { tools: TOOLS });
      return;
    case "tools/call": {
      const name = String((params && params.name) || "");
      const args = (params && params.arguments) || {};
      try {
        const result = await runTool(name, args);
        const payload = toolResult(result);
        if (result && result.ok === false) payload.isError = true;
        reply(id, payload);
      } catch (err) {
        reply(id, {
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: String(err.message || err) }) }],
          isError: true,
        });
      }
      return;
    }
    default:
      replyError(id, -32601, `Method not found: ${String(method).slice(0, 60)}`);
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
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
      replyError(null, -32700, "Parse error: line is not JSON");
      continue;
    }
    void handle(msg);
  }
});
process.stdin.on("end", () => process.exit(0));

// Keep alive; stderr is for logs, never protocol traffic.
process.stderr.write(`[${SERVER_INFO.name}] ready on stdio\n`);
