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
- Committed locally (`7fd9622`) after `npm test` exited 0 (2185/2185 Node + 13/13 Python) and `npm run typecheck` passed.

### Step 2 — Free Local Voice
- Extended `scripts/voice_music_factory.py` (reusing existing Kokoro TTS) with `synthesize_script_wav()` and a CLI (`--text-file`, `--voice`, `--speed`, `--out`, `--offline`, `--json`), passing `repo_id="hexgrad/Kokoro-82M"` and peak-normalizing output to `-2.0 dBFS` (24 kHz, 16-bit mono PCM WAV).
- Added `lib/freeVoice.js`:
  - **Preferred engine**: Kokoro TTS (CPU-only, offline cache when present, zero paid calls).
  - **Fallback engine**: Windows built-in SAPI speech engine via PowerShell (`System.Speech.Synthesis.SpeechSynthesizer` with COM `SAPI.SpVoice` fallback), reading script text safely from a UTF-8 temp file.
  - **Audio verification (`inspectWavFile`)**: pure-Node RIFF/WAVE header + PCM amplitude inspector that checks exact file size, duration, sample rate, RMS, and peak amplitude; rejects 0-byte or silent WAVs and falls back automatically.
  - Optional `.mp3` conversion via local `ffmpeg` when an `.mp3` output path is requested.
  - Hard-blocks Base Set 2 Charizard 4/130 via `lib/listingGuards.js`.
- Saved voice choice in **My Styles** (3 local voices):
  - `michael` (`Michael (Warm)` -> Kokoro `am_michael`, SAPI Male/David) — default
  - `bella` (`Bella (Clear)` -> Kokoro `af_bella`, SAPI Female/Zira)
  - `adam` (`Adam (Deep)` -> Kokoro `am_adam`, SAPI Male/Mark)
  - Extended `lib/stockCommercials.js` (`VOICES`, `VOICE_IDS`, `DEFAULT_VOICE_ID`, `normalizeVoiceId`, `voiceForStyle`, `normalizeStyle`, `READY_STYLES`) while preserving full backwards compatibility for existing saved styles without a `voice` field.
  - Extended `components/StockCommercialChoice.js` with a plain **Voice** picker in My Styles so Joshua picks and saves a voice per style.
  - Extended `lib/buddy/tools.ts` and `lib/buddy/server.ts`: exposed `voices` in `stock_commercial_options`, added `voice` support to `stock_commercial_styles`, and added `generate_voiceover` Buddy tool (mapped to `/api/video-drafts`, keeping `scripts/test-buddy-parity.js` passing and `MAX_MISSING_ACTION_ROUTES` unchanged).
- **License check (verified on disk)**:
  - `kokoro` `0.9.4` (`kokoro-0.9.4.dist-info/licenses/LICENSE`): **Apache License 2.0** (free, commercial use permitted).
  - `misaki` `0.9.4` (`misaki-0.9.4.dist-info/licenses/LICENSE`): **Apache License 2.0**.
  - `hexgrad/Kokoro-82M` weights (cached locally under `~/.cache/huggingface/hub/models--hexgrad--Kokoro-82M/`): **Apache License 2.0**.
  - `soundfile` `0.14.0`: **BSD-3-Clause**; `numpy` `2.5.5`: **BSD-3-Clause**.
  - Fallback: Windows built-in SAPI (`System.Speech` / `SAPI.SpVoice`), built into Windows OS at zero extra cost.
- **Fake-speaker tests**: added `tests/freeVoice.test.js` covering voice catalogue & validation, My Styles persistence, Kokoro primary path, Windows SAPI fallback on error and on silent WAV, optional MP3 conversion, SAPI script safety, Base Set 2 Charizard 4/130 block, and Buddy tools.
- **Real render proof (CPU-only, offline Kokoro `am_michael` from a real Step 1 spoken script)**:
  - Input script: 69 words (estimated 27.6s)
  - Output WAV: **1,380,044 bytes**, **28.75s**, 24,000 Hz, 1 channel, 16-bit PCM (690,000 samples)
  - Non-silent audio check: `rms = 0.06287`, `peak = 0.79434`, `nonSilent = true`, `fallbackUsed = false`

### Step 3 — Timed Burned-In Captions
- Added `lib/captions.js`:
  - Splits spoken scripts into short, phone-readable 1–2 line caption cues (`splitCaptionChunks`, `wrapCaptionLines`) respecting sentence/clause boundaries and balanced line wraps.
  - Builds strictly monotonic, non-overlapping timed cues (`buildTimedCaptions`) aligned to the real voiceover WAV duration (or optional local STT segments), plus standard `.srt` export (`formatSrt`, `writeSrtFile`).
  - License note: `bosslisters-script-align` is 100% first-party CPU code with zero paid APIs or third-party model weights required.
  - Hard-blocks Base Set 2 Charizard 4/130 via `lib/listingGuards.js`.
- Saved **caption style (size, position, colour)** in **My Styles**:
  - Extended `lib/stockCommercials.js` with `CAPTION_SIZES` (`medium`, `big`, `extra`), `CAPTION_POSITIONS` (`lower`, `middle`, `top`), `CAPTION_COLORS` (`white`, `yellow`, `cyan`), `DEFAULT_CAPTION_STYLE`, `normalizeCaptionStyle`, and `captionStyleForStyle` (backwards-compatible for legacy styles without `captionStyle`).
  - Added caption style pickers in `components/StockCommercialChoice.js` and exposed/persisted them in Buddy `stock_commercial_options` and `stock_commercial_styles`.
- Burned phone-readable captions into BOTH video paths + SVG preview:
  - Remotion: added `CaptionsOverlay` (`data-layer="captions"`) to `video/StockCommercialComposition.tsx` and wired `captions` in `scripts/render-stock-commercial.mjs`.
  - Python: added `draw_captions` (high-contrast rounded pill + bold stroked text) to `scripts/render_stock_background.py`.
  - Live SVG preview: added `captionsSvg` in `lib/stockCommercialPlacement.js`.
- Added `tests/captions.test.js` (covering chunking, monotonic audio-length timings, STT segment timings, SRT export, My Styles persistence, Base Set 2 Charizard block, SVG preview, Python frame pixel burn-in verification, and Buddy tools).
- Verified with `npm run typecheck` (0 errors) and `npm test` (2199/2199 Node + 13/13 Python passing).

## NEXT

- **Step 4 — Mux & Preview**: mux voiceover + captions into stock commercials and channel videos; add Voiceover and Captions checkboxes on the Make video screen (default on for channel videos); add Buddy tools for both; load `/stock`, `/video-drafts`, `/command` and prove one real render.
- **Step 5 — Channel Routing Check**: confirm a card item routes to Cards and a die-cast item routes to Diecast through `lib/channelVideos.js` (without hard-coding renamed channel names) and confirm the video draft displays the chosen channel.
