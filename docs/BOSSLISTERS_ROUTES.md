# BossListers routes for Empire OS: the exact contract

This is the contract that BossListers must serve for Empire OS to read sales, problems, and builder chats, and to send
owner decisions. It is written to hand to the BossListers builder. Empire OS calls these routes from
`backend/app/empire/bosslisters_client.py`; if a route below changes, both sides change together.

Status key: **in 52dfe66** means the route exists on BossListers `main` at commit `52dfe6627ca92cfd19ff5ad87cf54b8db6dd13b2`
(2026-12-10). **Missing** means it is not on that commit or on the branch `arena/7327cc04-boss-listers-mvp` (tip `5db637a`).
Empire OS treats a missing route as "not available yet" and says so; it never fakes data.

> **Status (2026-12-19).** The shapes below are the target. BossListers is changing its routes to send every field named
> here. `GET /empire/contract-version` (section 1b) lets Empire OS see whether the two sides still agree, and the health
> page shows one warning card naming the fields that differ, and only when the two hashes differ. A field a live answer
> leaves out is shown as "not reported" on its card and logged to the Recorder; it does not by itself raise the warning.
> The "Missing" tags in the table of section 6 and the headings below predate that change.

## 1. Authentication (shared key)

One secret links the two apps. Empire OS creates it when BossListers is installed.

| Side | Name | Value |
|---|---|---|
| BossListers (server) | `EMPIRE_SHARED_KEY` | Created by the Empire OS installer and passed to BossListers when it starts. |
| Empire OS (client) | `EMPIRE_BOSSLISTERS_KEY` | The same value, written to `config/.env` by the installer. |

Rules that apply to every `/empire/*` route below:

- Empire OS sends the key in the header **`X-Empire-Key: <key>`**. No query string or body carries it.
- Key not configured on BossListers (`EMPIRE_SHARED_KEY` empty): **503** `{"ok": false, "error": "Empire OS access is off: set EMPIRE_SHARED_KEY in Boss Listers"}`.
- Header missing or wrong: **401** `{"ok": false, "error": "..."}`. The key is compared in constant time.
- The key is never echoed in a response, a log line, or an error message.
- Existing guard: `lib/empireContract.js` `checkEmpireKey()` and `lib/requireEmpireKey.js` (both in 52dfe66).

Basic Auth does not get in the way. BossListers' optional page gate (`APP_BASIC_AUTH_ENABLED=1`, `APP_BASIC_AUTH_USER`,
`APP_BASIC_AUTH_PASS`) covers pages only: its `middleware.js` matcher excludes `/api/` and `/empire/`. Checked on 52dfe66
with the gate on: `/listings` (a page) answers 401 without credentials; `/empire/health` answers 200 without credentials;
`/empire/platforms` answers 401 without the key and 200 with the right key, whatever the Basic password. The installer does not set the gate.
Keep it that way: any future change must leave `/empire/*` and `/api/*` outside the page gate.

Decision routes use a second header, **`X-Edit-Key`**, with its own secret. BossListers names it `EMPIRE_EDIT_KEY`
(proposed name; if BossListers picks another, tell the Empire OS side). Empire OS sends it from
`EMPIRE_BOSSLISTERS_EDIT_KEY`. A missing or wrong edit key is **401**; an unset edit key on BossListers is **503**.

Shared JSON rules: UTF-8, `Content-Type: application/json` for bodies, timestamps in ISO 8601 with a timezone
(`2026-12-18T14:03:00Z`). Money is a plain number in US dollars (`12.50`), never a string with a symbol.
Responses never include buyer names, emails, addresses, or phone numbers.

### 1b. Contract version: `GET /empire/contract-version`

Read only, with `X-Empire-Key` (401 or 503 as in section 1). Answers:

```json
{
  "ok": true,
  "hash": "sha256 hex of the field list, computed as described below",
  "fields": ["card_brain.lesson.text", "card_brain.top.counts", "sales.sale.sold_at"]
}
```

- `fields` is the sorted list of every field this contract names, written `route.section.field`. The sections are
  `top` (the top-level keys), `source`, `sale`, `issue`, `chat`, `request`, `response`, `lesson`. The full list is the
  `FIELDS` table in `backend/app/empire/bosslisters_contract.py`; a test keeps that table equal to the examples in this doc.
- `hash` is the SHA-256 hex digest, in UTF-8, of the compact JSON array of that sorted list:
  `json.dumps(sorted_fields, separators=(",", ":"))`. Empire OS computes the same value and compares.
- A `404` means the route is not there yet: Empire OS shows no warning and says the check is not available.
- A different hash: Empire OS shows the warning card "BossListers and Empire OS disagree on the route shapes" and names the
  fields that differ (from `fields` when BossListers sends it, and from any field a live answer left out).

## 2. Sales: `GET /empire/sales`  (**Missing**: not in 52dfe66)

Recent sales across the selling sites, and what still needs shipping. Read-only.

Request: `GET /empire/sales` with `X-Empire-Key`. Optional query: `?days=30` (1 to 90, default 30).

Response `200`:

```json
{
  "ok": true,
  "sources": {
    "ebay":  {"ok": true, "count": 12, "error": null},
    "etsy":  {"ok": false, "count": 0, "error": "not connected"}
  },
  "sales": [
    {
      "id": "ord_8f21",
      "sku": "BL-000123",
      "title": "Vintage oak bookshelf, 3 shelves",
      "marketplace": "ebay",
      "price": 84.00,
      "fee": 11.20,
      "shipping": 9.50,
      "sold_at": "2026-12-16T18:42:00Z",
      "ship_by": "2026-12-19T00:00:00Z",
      "shipped": false
    }
  ]
}
```

Field rules. The names in the first position are the ones to send. Empire OS also accepts the alternative names in brackets.

- `sources`: an object keyed by site name (required). `sources` must be present even when there are no sales.
- `sales`: a list (required, may be empty). Each sale needs `sold_at` and either `id` or `sku` so Empire can
  de-duplicate it on the next pull. A sale with neither is counted as undated and skipped.
- `title` (`item`, `name`), `marketplace` (`source`, `channel`, `site`), `price` (`amount`, `salePrice`, `total`),
  `fee` (`fees`, `platformFee`), `shipping` (`shippingCost`), `sold_at` (`soldAt`, `date`, `createdAt`).
- **Never** include buyer fields. Empire OS does not read them, and BossListers must not send them.

Errors: `401`/`503` as in section 1. A site that fails goes in `sources` with `ok: false`; the rest still answer `200`.

## 3. Problems: `GET /empire/issues`  (**Missing**: not in 52dfe66)

Open problems Josh can still fix in time: eBay cases, item-not-received requests, returns, unpaid invoices.
Read-only. Nothing on this route answers a case, refunds a buyer, or sends a message.

Request: `GET /empire/issues` with `X-Empire-Key`. Same key as `/empire/sales`.

Response `200`:

```json
{
  "ok": true,
  "complete": true,
  "notes": [],
  "issues": [
    {
      "id": "case_44107",
      "label": "ebay_inr",
      "title": "Item not received: Vintage oak bookshelf",
      "deadline": "2026-12-20",
      "action": "Reply with the tracking number",
      "url": "https://www.ebay.com/..."
    }
  ]
}
```

Field rules:

- `ok` (required). `ok: false` means BossListers could not read its sources; Empire OS shows the `notes` and does not
  treat it as "no problems".
- `complete` (required). `false` means one source failed, so an empty `issues` list does **not** mean "nothing open".
  Empire OS says so to Josh.
- `issues` (required list). Each item: `id` (required, stable), `label` (short kind, e.g. `ebay_inr`, `ebay_return`,
  `invoice`), `title` (required), `deadline` (a plain date `YYYY-MM-DD` meaning the last day in Pacific time, or a full ISO time; an explicit `null` means
  "no deadline", and an absent `deadline` key is shown as "deadline not reported"), `action` (plain words), `url`
  (an https link to the page where Josh acts).
- `notes`: plain sentences for Josh (strings only).

Errors: `401`/`503` as in section 1. An unknown shape is a bug on BossListers; Empire OS reports it as unreadable.

## 4. Builders

Buddy's saved builder chats (Arena, AI Studio, and any chat Josh added), and one prompt sent to one of them.

### 4a. List: `GET /empire/builders`  (**Missing**: not in 52dfe66)

Request: `GET /empire/builders` with `X-Empire-Key`. Read-only.

Response `200`:

```json
{
  "ok": true,
  "chats": [
    {"id": "chat_arena_01", "name": "Arena builder", "account": "josh@example.com"}
  ]
}
```

Rules: `chats` (required list). Each chat needs `name` (required, the chat's display name) and `id` (stable). `account`
is a label for which signed-in account the chat uses. It is never a password, a token, or a cookie. Empire OS drops
any chat without a `name`.

### 4b. Send one prompt: `POST /empire/builders`  (**Missing**: not in 52dfe66)

Request body (JSON). Two actions:

Send a new prompt:

```json
{"action": "run", "chatName": "Arena builder", "prompt": "Add a size chart to the bookshelf listing.", "approved": false}
```

Read the answer of a run that was already sent (it is never sent twice):

```json
{"action": "resume", "runId": "eb_3f9a1c2d4e"}
```

Rules:

- `chatName` is a saved chat's name, alias, or id. `prompt` is at most 2000 characters.
- `approved` is `true` only when Josh tapped "Yes, send it" on a prompt that BossListers held. Without that, any prompt
  about spending, upgrading, merging, or deleting is **held**: BossListers answers `stage: "needs_approval"` and sends nothing.
- BossListers must never type a password or a code, and never click Upgrade.
- A run that is sent gets a `runId`. A `resume` returns the same run's answer; it never sends the prompt again.

Response `200`:

```json
{
  "ok": true,
  "builderOk": true,
  "stage": "done",
  "chat": {"id": "chat_arena_01", "name": "Arena builder"},
  "prompt": "Add a size chart to the bookshelf listing.",
  "reply": "Here is the size chart...",
  "message": "Arena builder answered: ...",
  "sent": true,
  "runId": "eb_3f9a1c2d4e"
}
```

`stage` is one of: `done` (answer read), `needs_approval` (held, nothing sent), `needs_josh` (Josh must sign in
to that chat himself; nothing sent), `no_box` (the message box was not found), `timeout` (sent, no answer yet; use
`resume` later), `failed` (could not reach or read the chat). `sent` is `true` only when the prompt really went out.
Errors: `401`/`503` as in section 1; an unknown chat is `404` with `{"ok": false, "error": "no saved chat named ..."}`.

## 5. Decisions: `POST /empire/{shipping|repricing|ads}/{approve|decline}`  (**Missing**: not in 52dfe66)

Josh's decision on one stored proposal. The only verbs are `approve` and `decline`.

Request: `POST /empire/shipping/approve` (or `decline`, or `/empire/repricing/...`, `/empire/ads/...`), with
`X-Edit-Key` (section 1) and body:

```json
{"id": "prop_77a0"}
```

Response `200`:

```json
{"ok": true, "route": "shipping", "id": "prop_77a0", "decision": "approve", "status": "approved", "applied": false}
```

Rules:

- Empire OS sends a decision **only** when its own switch `EMPIRE_LIVE=1` is set **and** Josh tapped Approve or
  Decline on that exact item. The same edit key guards BossListers' side.
- `applied` says whether the change reached the selling site now. A decision BossListers has stored but not applied
  is `applied: false` with `status: "approved"`; Empire OS shows it honestly as stored, not done.
- An unknown `id` is `404`. A decision already made is `409` with the current `status`.
- `id` is a string of at most 80 characters.

## 5b. Buddy browser task: `POST /api/buddy/browser`  (**Missing**: not in 52dfe66, answers 404)

Campaign Builder's only route that acts on a selling site (list, price, offer, reply, end a listing). Buddy's browser does
one plain-words task. It is the same switch as an approval: Empire OS sends it only when its own `EMPIRE_LIVE=1` is set
and Josh approved that exact piece.

Auth: Empire OS sends its Buddy key (`EMPIRE_BOSSLISTERS_BUDDY_KEY`, separate from the shared key) as
`Authorization: Bearer <key>` and as the cookie `bosslisters_session=<key>`. Empire OS sends both. BossListers must check the key from one of them and answer `401` for a wrong or missing key. Neither is ever logged.

Request:

```json
{"action": "run-task", "task": "On ebay, create and publish one listing with exactly this text. ..."}
```

- `task`: plain words, at most 400 characters. Empire OS refuses a longer task rather than cutting it.

Response `200` (or `201`):

```json
{"ok": true, "runId": "r1"}
```

Rules:

- Empire OS treats `200` or `201` as sent to the site. Any other answer is recorded honestly; a `404` means the route is
  missing, nothing was done, and the piece waits (it is not marked as unknown).
- Any answer that is not clear (timeout, dropped connection, `5xx` after the request left) is `unknown`, and Empire OS
  never sends that task again by itself. Josh checks the site first.
- The response never contains a buyer name, email, address, or phone. Errors never echo the key.

## 6a. Card brain: `GET /api/empire/card-brain`

Read only, with `X-Empire-Key`. Answers the counts BossListers keeps and the lessons it has confirmed:

```json
{
  "ok": true,
  "counts": {"cardsKnown": 3, "scansToday": 12},
  "confirmed_lessons": [
    {"text": "Check the set symbol before you price a card."}
  ]
}
```

Rules: `counts` holds numbers only. `confirmed_lessons` holds only lessons Josh has confirmed, each with `text`.

## 6. Bridge routes already on 52dfe66 (for reference; Empire OS uses these today)

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/empire/health` | GET | none | Is it up. Returns `healthy` or `degraded` with a `details.problems` list. |
| `/empire/listings` | GET | `X-Empire-Key` | Stock summary and pages (`?limit=` 1 to 100, `?offset=`). |
| `/empire/platforms` | GET | `X-Empire-Key` | Which selling sites have credentials. Names only. |
| `/empire/stock/add` | POST | `X-Empire-Key` | Add one UNLISTED draft. `dryRun: true` only checks it. Nothing posts to a site. |
| `/empire/books/draft` | POST | `X-Empire-Key` | An approved book as an unlisted draft. |
| `/api/empire/card-brain` | GET | `X-Empire-Key` | Counts and confirmed lessons. **Missing** on 52dfe66. |

## 7. Acceptance checks for the BossListers builder

1. With `EMPIRE_SHARED_KEY` unset, every route in sections 2 to 5 answers `503`.
2. With the key set: the right `X-Empire-Key` gets `200`; a wrong or missing key gets `401`.
3. `/empire/health` still answers with no key.
4. `/empire/sales` and `/empire/issues` return the exact shapes above, including `sources`, `ok`, and `complete`.
5. A sale or problem response contains no buyer name, email, address, or phone.
6. A decision with no edit key is `401` and changes nothing; with the edit key it changes only the item named.
7. Nothing in any response, log line, or error message contains either secret.

