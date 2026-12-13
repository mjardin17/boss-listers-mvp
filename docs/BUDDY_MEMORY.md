# Buddy memory and learning

Buddy now uses Ollama only for ordinary Buddy answers, browser-task planning, screenshot analysis and skill reviews. Cloud providers are held for these Buddy flows. Its private Supabase memories are tenant-scoped; the embedding vector is generated on the BossListers host by Ollama's `nomic-embed-text` model. If that model is missing, the local Ollama API pulls it automatically. No memory text or embedding is sent to a cloud AI provider.

## Enable it

1. Apply the additive migration `supabase/migrations/202612130001_buddy_memory.sql` to the linked Supabase database. It adds one private `buddy_memory` table and a trigger that records paid orders without buyer or address fields. It does not alter existing tables beyond adding the trigger.
2. Make sure Ollama is installed and reachable by BossListers (`OLLAMA_BASE_URL`, default `http://127.0.0.1:11434`). Buddy starts Ollama when it is installed but stopped. Install a local chat model such as `qwen2.5:7b`; the `nomic-embed-text` embedding model is downloaded on first use if missing.
3. Open `/buddy-memory` from Buddy Live or the phone Command page. Add or edit facts and preferences, teach rules in the existing Buddy lessons ledger, review run histories, and delete anything Buddy should forget.

Each normal answer and browser task first searches the tenant's existing Supabase memory with a local embedding. Completed/failed Buddy requests, browser tasks, saved-skill runs, and confirmed price changes add outcome records. Paid orders add sale records through the database trigger. Failure lessons are added to the existing `lib/buddy/lessons.ts` ledger and used on future runs; this does not create a second lesson system.

The existing Morning Run checks the skill history weekly. Buddy can suggest a replacement task only when run history supports it. Suggestions appear on `/buddy-memory` and do not change a saved skill until Josh taps **Approve**. Rejected suggestions are retained as decisions, not applied.

The Memory page refuses passwords, verification codes, card details, and secret keys. Buyer email/phone fields are scrubbed from entries. The eBay reconnect scope now includes finance and negotiation, post-order reads retry once with a fresh tenant token after HTTP 401, and the callback page processes the actual URL on custom/Tailscale origins instead of waiting indefinitely on router hydration.

Run the mocked tests with `npm test`; memory, Ollama, browser, cloud-provider and eBay calls are mocked in tests.
