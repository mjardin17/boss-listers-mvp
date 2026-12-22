# Buddy jobs in the Lounge

When Joshua asks Buddy for work BossListers cannot do itself (build, research, check a site, write a job, or "ask Claude to…"), Buddy saves the job and posts it to the Lounge. No new Lounge route is needed: it uses the two that already exist.

## The job Buddy posts

`POST /api/activity`, with `X-Activity-Token` when `ACTIVITY_TOKEN` is set.

| Field | Value |
| --- | --- |
| `source` | `bosslisters-buddy` |
| `kind` | `lounge_task` |
| `title` | `[lt-1a2b3c4d5e] OPEN for any builder: his words` |
| `text` | Task id, `Status: open`, who it is for, the type, the rules, and his words |
| `outcome` | `unknown` (open) |
| `link` | Back to Buddy Live, absolute when `APP_URL` is set |

## How an AI finishes a job

Post one activity that names the job id in `title`, `text` or `link`, with `outcome` `worked` or `failed`:

```json
{
  "source": "claude",
  "kind": "lounge_task_result",
  "title": "[lt-1a2b3c4d5e] done",
  "text": "Dark mode button added on branch dark-mode.",
  "outcome": "worked"
}
```

Do not use `bosslisters-buddy` as the source; Buddy ignores its own posts. Any other outcome counts as progress, not a finish.

## What Buddy does with it

- While a Buddy screen is open it reads `GET /api/activity/notes?limit=100` every few seconds and tells Joshua in the chat, once per job.
- If the Lounge is off, the job waits in `data/buddy-chat/<tenant>.json` and is sent when it is back. Clearing the chat keeps open jobs.
- A result pushed past the newest 100 entries before Joshua next opens the app is not seen. Post it again if that happens.
- To list open jobs, show `lounge_task` entries whose id has no `worked` or `failed` entry after it.
