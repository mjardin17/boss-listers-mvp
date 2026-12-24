# Voice & Captions Progress (`JOB-VOICE-CAPTIONS`)

Branch: `feat/card-showcase-mode`

## DONE

### Step 1 — Script Writer
- Added `lib/voiceScriptWriter.js` to write short spoken scripts (**15 to 45 seconds**) from one real item (title, condition, price, set/series, grade, photos) or a roundup (2–6 items):
  - Always structured with a **hook line first**, **real item facts** in the middle, and a **plain closing line** at the end, plus 3 distinct truthful `hookVariants` (and `selectHookVariant`).
  - Facts come strictly from the real item fields; never invents prices, rarity, grades, condition, or sales counts.
  - Sold-comps numbers are only included when a real sold source returned them (`hasRealSoldSource`); otherwise no price claim is made unless a real listing price is supplied.
  - Uses the existing free model router (`lib/assistant/providerRouter.ts`) with `freeOnly: true, allowPaid: false` (never paid providers), and validates model output so hallucinated claims or out-of-range lengths fall through / fall back cleanly to the deterministic plain template.
  - Hard-blocks Base Set 2 Charizard 4/130 via `lib/listingGuards.js` on all inputs, roundups, and generated text.
- Extended `lib/videoDraft.js` (`createDraft`) to attach `spokenScript` to drafts without breaking existing draft fields.
- Extended `lib/buddy/tools.ts` and `lib/buddy/server.ts` with the `write_video_script` Buddy tool (mapped to `/api/video-drafts`, keeping `scripts/test-buddy-parity.js` passing and `MAX_MISSING_ACTION_ROUTES` unchanged).
- Added fake-model tests in `tests/voiceScriptWriter.test.js` covering the real `providerRouter.ts` (faked HTTP), template fallback, roundups, hallucination rejection, real-sold-source gating, `videoDraft` + Buddy tool wiring, and Base Set 2 Charizard 4/130 blocking.

## NEXT

- **Step 2 — Free Voice**: local CPU text-to-speech (Kokoro Apache 2.0, with Windows SAPI PowerShell fallback), license check recorded here, voice choice saved in My Styles, fake-speaker tests, and one real render verified for file length and non-silent audio.
- **Step 3 — Captions**: timed captions from script + audio length, burned into Remotion and Python renderers, caption style in My Styles.
- **Step 4 — Mux & Preview**: voiceover + captions checkboxes on Make video screen, muxed into stock commercials and channel videos, Buddy tools, live route check.
- **Step 5 — Channel Routing Check**: confirm card -> Cards channel and diecast -> Diecast channel routing through `lib/channelVideos.js` and video draft display.
