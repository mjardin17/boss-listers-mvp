# Publish MCP (BossListers)

A local stdio MCP server that gives AI agents a safe way to hand posts to
Joshua's publish queue — and to read his real video stats and comments.

**The one rule: an agent can never publish anything.** `publish_post` and
`scheduled_post` only ever create queue items that start unapproved. An item
runs only when Joshua set the approval flag on that exact item, from his own
Creator page. Agents have no tool that can set that flag — by design.

## Run it

```bash
node tools/publish-mcp/server.js
```

The server speaks newline-delimited JSON-RPC 2.0 on stdin/stdout (the MCP
stdio transport). Nothing is downloaded; there are no paid services.

Example MCP client config (Claude Desktop / any MCP host):

```json
{
  "mcpServers": {
    "bosslisters-publish": {
      "command": "node",
      "args": ["/path/to/boss-listers-mvp/tools/publish-mcp/server.js"],
      "env": { "DATA_DIR": "/path/to/boss-listers-mvp/data" }
    }
  }
}
```

## Tools

| Tool | What it does | Publishes? |
| --- | --- | --- |
| `publish_post` | Creates a queue **draft** (title, sites, caption, optional draftId/channelId). With `itemId`, runs an item **only if Joshua already approved it**. | Only that approved item. |
| `schedule_post` | Creates an unapproved **scheduled** item (`scheduledFor` ISO time). | Only if Joshua approves the item before the time. |
| `list_scheduled` | Lists the queue with each item's approval state. | No. |
| `post_analytics` | Reads the local analytics list (see below). | No. |
| `recent_comments` | Reads the keyword funnel comment log (Joshua's own posts). | No. |

## What "running an approved item" actually does

- **youtube** — hands the approved item to Shelfline (`postDraft`). Shelfline
  holds the real YouTube connection and publishes only after its own review.
- **instagram / facebook / tiktok / pinterest** — recorded as *ready for that
  poster flow*. Those flows keep their own live gate (`PUBLISH_LIVE` confirm
  with saved tokens), so this server never bypasses them.
- **outpost-card-vault** — reported as "does not exist yet".

Missing settings (no Shelfline URL/key, no tokens) come back as plain reasons
in the per-site results. Nothing is invented.

## Buddy Lounge

Every tool call posts an activity event to the Buddy Lounge
(`BUDDY_LOUNGE_URL`/`LOUNGE_URL`, default `http://127.0.0.1:3300`). If the
Lounge is offline the call still succeeds — the event is skipped, never
queued as fake.

## Data

- Queue: `DATA_DIR/publishMcpQueue.json` (gitignored).
- Analytics: `DATA_DIR/creatorAnalytics.json` (written by the read-back).
- Comments/replies: `DATA_DIR/keywordFunnel.json` (written by the funnel).

## Joshua's side

Approve / unapprove / run queue items from the Creator page
(`/creator`), backed by `POST /api/creator-publish-queue` (owner session
only). The approval flag lives on the item (`approved`, `approval.by`,
`approval.at`) and is the only switch that lets an item run.
