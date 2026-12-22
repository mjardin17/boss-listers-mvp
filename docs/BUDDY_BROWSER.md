# Buddy's browser and free AI settings

Buddy Live and the phone **AI Command** page share one persistent, screenshot-streamed Playwright Chromium profile at `.buddy-browser-profile/` (gitignored). A successful, explicitly read-only task can be saved as a skill in `.buddy-browser-skills.json` (also gitignored), run again with one tap, or scheduled daily/weekly on the long-running local BossListers server.

## Start locally

1. Configure the existing eBay OAuth variables and the optional free model keys in your local `.env.local` (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`). Never commit that file.
2. Install Chromium once: `npm run buddy:browser:install`.
3. Start BossListers with `npm run dev` and sign in as the platform owner.
4. Open `/buddy-live` or the phone `/command` page, then type a browser task in plain words. Use `/ai-settings` to see which Ollama models are installed/reachable and which free cloud fallback keys are configured. The eBay reconnect flow is still available from **What still needs you → Let Buddy do it**.

When a browser task starts, Ollama is started with `ollama serve` if its executable is installed but its local service is not responding. Buddy asks the existing provider router for local Ollama first, then the eligible free Gemini, Groq, OpenRouter, Mistral, GitHub Models, NVIDIA and HuggingFace providers. Paid providers are explicitly disallowed. OpenRouter model overrides must end in `:free` or be `openrouter/free`.

The browser planner uses `qwen2.5:7b`; screenshot inspection uses `qwen2.5vl:3b`. If those models are absent or fail, the provider router tries eligible free cloud fallbacks and continues only with a valid response. Other installed Ollama models are shown on the settings page.

Buddy also routes builder requests from the normal Buddy chat. Say something like **“ask AI Studio to fix the mobile layout”** or send a prompt first, then say **“send this to Arena.”** Buddy opens the saved chat in a dedicated tab in the same persistent browser profile, sends the prompt, waits for the reply, and explains it in plain words. Open **AI builder chats** on `/buddy-live` to edit each saved chat's name, URL and account, or add another. To sign in, open the builder there and sign in yourself; Buddy does not type passwords or codes. Each builder keeps its own tab and normal Buddy browser tasks use a different tab.

Builder chat explanations use the shared provider router: local Ollama first, then configured eligible free cloud providers. Paid providers are held. Buddy asks before prompts about spending, upgrades, merges or deletes; it never clicks Upgrade. It also pauses before password/code fields, consent, payment and other restricted controls. Browser task URLs must be public HTTPS. Saved chats store only a name, URL and account label; they do not store credentials or browser profile data.

Browser, Ollama and cloud-provider tests use mocks. Run `npm test` for the full suite.
