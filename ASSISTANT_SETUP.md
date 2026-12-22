# Jardins Assistant — setup

The assistant is a page inside Boss Listers: `http://localhost:3001/assistant`.

It reads your real eBay, Whatnot and email accounts, builds your morning list,
keeps track of what you promised, and drafts replies in your own words.

**It never sends, posts or changes anything on its own.** A reply is written,
shown to you, approved by you, and only then sent — and only when you press
the OK button.

## Running it on Windows

1. Install Node.js LTS from <https://nodejs.org> (Node 20 or newer).
2. Double-click `scripts\Start-Jardins-Assistant.cmd`.
   It installs the parts the first time, then starts the app.
   Or run it by hand: `npm install` then `npm run dev`.
3. Open <http://localhost:3001/assistant> and sign in as the owner.

Everything is stored in this app's own local folder (`data\execution`). Nothing
is written to the live database.

## What to put in `.env.local`

Keys go in `.env.local` on the server only. They are never shown in the
assistant, never sent to the browser, and never printed in a log.

```bash
# --- AI: free first, paid only as a backup -------------------------------
# Gemini is tried first. Leave it out and the assistant uses a local model.
GEMINI_API_KEY=
ASSISTANT_GEMINI_MODEL=gemini-2.5-flash

# A local model on this computer (Ollama). Free, and nothing leaves the PC.
OLLAMA_BASE_URL=http://127.0.0.1:11434
ASSISTANT_LOCAL_MODEL=qwen2.5

# Paid fallbacks, only used if the two above cannot answer.
OPENAI_API_KEY=
ASSISTANT_OPENAI_MODEL=gpt-4o-mini
ANTHROPIC_API_KEY=
ASSISTANT_ANTHROPIC_MODEL=claude-sonnet-5-5

# --- eBay: messages, orders, stock ----------------------------------------
EBAY_CLIENT_ID=
EBAY_CLIENT_SECRET=
EBAY_REFRESH_TOKEN=
EBAY_ENVIRONMENT=production
```

### eBay scope note

The assistant reads buyer messages through the **Commerce Message API** and
orders through the **Sell Order API**. The eBay refresh token above must have
these scopes:

```
https://api.ebay.com/oauth/api_scope/sell.inventory
https://api.ebay.com/oauth/api_scope/sell.account
https://api.ebay.com/oauth/api_scope/sell.fulfillment
https://api.ebay.com/oauth/api_scope/sell.order
https://api.ebay.com/oauth/api_scope/commerce.message
```

A refresh token minted before these were added cannot read messages. Mint a
new one with the scopes above and put it in `.env.local`.

## Whatnot

```bash
WHATNOT_API_TOKEN=
```

Whatnot's Seller API has **no buyer-message inbox**, so the assistant cannot
read or send Whatnot chats. It reads Whatnot orders and shipments, and the
page says so plainly. For a Whatnot reply, copy the text and send it in
Whatnot.

## Email

Either a normal password or an app password:

```bash
MAIL_IMAP_HOST=imap.gmail.com
MAIL_IMAP_PORT=993
MAIL_IMAP_SECURE=true
MAIL_USERNAME=you@example.com
MAIL_PASSWORD=your-app-password
MAIL_FOLDER=INBOX
MAIL_DAYS=14
```

or sign-in with OAuth:

```bash
MAIL_IMAP_HOST=imap.gmail.com
MAIL_USERNAME=you@example.com
MAIL_OAUTH_CLIENT_ID=
MAIL_OAUTH_CLIENT_SECRET=
MAIL_OAUTH_REFRESH_TOKEN=
MAIL_OAUTH_PROVIDER=google
```

For sending approved replies by email, add the sending side:

```bash
MAIL_SMTP_HOST=smtp.gmail.com
MAIL_SMTP_PORT=465
MAIL_SMTP_SECURE=true
MAIL_FROM=you@example.com
```

## When an account is not connected

The page says **Not connected** and shows nothing for that account. It never
fills the gap with made-up messages, orders or stock.

| Account | What it gives |
| --- | --- |
| eBay | Buyer messages, orders, what needs posting, low stock |
| Whatnot | Orders and shipments (no buyer messages — the API has none) |
| Email | Recent buyer email |

## How the assistant learns your voice

Every reply you **approve** is kept as a sample. From those samples it works
out how you start, how you end, whether you use emoji, how long you write and
the phrases you keep using. Those habits go into the next draft.

Nothing is learned from a reply you did not approve.

## What it remembers you promised

When you approve a reply, the assistant reads it for promises — a ship day, a
discount, a refund — and puts them in the promise book. The morning list shows
the ones that are due today, due soon, or already late. Mark them done from
the "What I promised" panel.

## The files

| File | What it does |
| --- | --- |
| `lib/assistant/types.ts` | The one place the shapes are written down (Zod) |
| `lib/assistant/providerRouter.ts` | Gemini → local → paid, and the keys |
| `lib/assistant/sources/` | Reads eBay, Whatnot and email |
| `lib/assistant/draftComposer.ts` | Writes the reply |
| `lib/assistant/voiceProfile.ts` | Learns how you write |
| `lib/assistant/promiseTracker.ts` | Reads and reminds about promises |
| `lib/assistant/morningList.ts` | The daily list |
| `lib/assistant/approval.ts` | The OK button rules |
| `lib/assistant/outbound.ts` | The only place that talks to a buyer |
| `lib/assistant/store.ts` | Saves drafts, promises, voice, actions |
| `pages/assistant.js` | The page |
| `pages/api/assistant/` | The routes |
