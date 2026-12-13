# Buddy's browser and free AI settings

Buddy Live and the phone **AI Command** page share one persistent, screenshot-streamed Playwright Chromium profile at `.buddy-browser-profile/` (gitignored). A successful, explicitly read-only task can be saved as a skill in `.buddy-browser-skills.json` (also gitignored), run again with one tap, or scheduled daily/weekly on the long-running local BossListers server.

## Start locally

1. Configure the existing eBay OAuth variables and the optional free model keys in your local `.env.local` (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`). Never commit that file.
2. Install Chromium once: `npm run buddy:browser:install`.
3. Start BossListers with `npm run dev` and sign in as the platform owner.
4. Open `/buddy-live` or the phone `/command` page, then type a browser task in plain words. Use `/ai-settings` to see which Ollama models are installed/reachable and which free cloud fallback keys are configured. The eBay reconnect flow is still available from **What still needs you → Let Buddy do it**.

When a browser task starts, Ollama is started with `ollama serve` if its executable is installed but its local service is not responding. Buddy asks the existing provider router for local Ollama first, then Gemini, Groq, and OpenRouter's `openrouter/free` route. Other providers stay in the shared router but are held for Buddy browser tasks, and paid providers are explicitly disallowed. OpenRouter model overrides must end in `:free` or be `openrouter/free`.

The browser planner uses `qwen2.5:7b`; screenshot inspection uses `qwen2.5vl:3b`. If those models are absent or fail, the provider router tries eligible free cloud fallbacks and continues only with a valid response. Other installed Ollama models are shown on the settings page.

Buddy stops for login/password/code fields, consent/Agree, payment, and controls that could pay, buy, purchase, or delete, and says **Your turn**. It never programmatically types secrets; the user must explicitly take over before sending manual browser input. Browser task URLs must be public HTTPS. Saved skills contain only the task, site and schedule—not credentials or browser profile data.

Browser, Ollama and cloud-provider tests use mocks. Run `npm test` for the full suite.
