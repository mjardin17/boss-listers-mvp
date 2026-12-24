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

### Step 4 — Mux & Preview + Make Video Controls & Buddy Tools
- Added `lib/videoMux.js`:
  - Muxes local voiceover WAV/MP3 into rendered MP4s (`muxAudioIntoMp4`) via local `ffmpeg` (`-c:v copy -c:a aac -b:a 128k`).
  - Inspects rendered MP4s (`inspectRenderedMp4`) via `ffprobe` (with automatic `ffmpeg -i` fallback) + decoded PCM WAV amplitude check (`inspectWavFile`) to verify H.264 video stream, AAC audio stream, and non-silent audio.
  - Prepares draft voiceover + audio-aligned timed captions + `.srt` sidecar (`prepareDraftVoiceAndCaptions`) for both stock commercials and channel videos.
- Extended both render paths for voiceover + burned-in captions:
  - `scripts/render_stock_background.py`: added `--audio` flag (`encode_mp4` / `render_commercial`) to mux AAC audio alongside H.264 video with burned-in captions.
  - `video/StockCommercialComposition.tsx`: added Remotion `<Audio>` support (`audioStaticPath` / `audioSrc`) alongside `CaptionsOverlay`.
  - `scripts/render-stock-commercial.mjs`: renders BOTH stock commercials and channel video drafts with automatic voiceover synthesis, duration alignment so speech is never clipped, burned-in captions, and audio muxing — while keeping drafts waiting for Approve in `/video-drafts` (nothing posts).
- Added two plain checkboxes on the Make video screen (`components/StockCommercialChoice.js`):
  - **Voiceover** (default ON) and **Captions** (default ON) visible for both "Just this item" (channel videos) and "Stock commercial", wired through `pages/stock.js`, `app/card-brain/page.tsx`, `pages/api/video-drafts/index.js`, and `lib/videoDraft.js`.
  - Live SVG preview reflects the Captions checkbox and chosen caption style.
  - `/video-drafts` (`app/video-drafts/page.tsx`) displays Voiceover and Captions badges on each draft card while keeping the Approve gate intact.
- Added / extended Buddy tools (`lib/buddy/tools.ts`, `lib/buddy/server.ts`):
  - Added `generate_captions` Buddy tool (paired with `generate_voiceover`, mapped to `/api/video-drafts`; `scripts/test-buddy-parity.js` passes and `MAX_MISSING_ACTION_ROUTES` is untouched).
  - Extended `make_video_draft` with `voiceoverEnabled`, `captionsEnabled`, `voice`, and `captionStyle`, and added `set_voice_captions` action to `video_draft_manage`.
- Added `tests/videoMuxAndControls.test.js` and verified with `npm run typecheck` (0 errors) and `npm test` (2203/2203 Node + 13/13 Python passing).

### Step 5 — Channel Routing Check
- Fixed real routing gaps without hard-coding renamed channel names (defaults remain `"Cards"` and `"Diecast"` in `lib/channelVideos.js`):
  - Added `resolveChannelForItems(items)` in `lib/channelVideos.js` so card items route via the saved Cards channel record and die-cast items route via the saved Diecast channel record — automatically carrying whatever names Joshua saves in settings (e.g., Outpost Card Vault / Outpost Diecast).
  - Updated `lib/videoDraft.js` (`createDraft` + null-safe `buildScript`) and `pages/api/video-drafts/index.js` to resolve default channels through `lib/channelVideos.js` instead of hard-coding `"Cards"` / `"Diecast"` strings.
  - Fixed `pages/stock.js` (which previously hard-coded `{ name: "Cards" }` for every item, even die-cast cars!) and `app/card-brain/page.tsx` so both route through `lib/channelVideos.js` server-side.
  - Updated Buddy `make_video_draft` (`lib/buddy/tools.ts`) to resolve channels through `listVideoChannels` + `getVideoCategoryMapping` by `group` and `niche`.
  - Updated `/video-drafts` (`app/video-drafts/page.tsx`) to clearly show `Channel: <chosen channel>` on every draft card.
- Added `tests/channelRoutingCheck.test.js` verifying default routing, renamed-channel routing ("Outpost Card Vault" / "Outpost Diecast" via settings, never hard-coded in source), title-only die-cast detection, unmapped "other" items, Buddy `make_video_draft`, and UI channel display.
- Verified with `npm run typecheck` (0 errors) and `npm test` (2205/2205 Node + 13/13 Python passing).

### Step 6 — Real End-to-End Stock Commercial Render Proof (Voiceover + Burned-In Captions)
- Created a real `stock-commercial` draft (`6d9f1481-bd55-41c6-8522-f757d156e86c`) via `lib/videoDraft.js` (`createDraft`) from real stock item `card-oddish-lost-origin-001` in `data/card-vault.json` (`Pokemon Oddish Sword & Shield - Lost Origin #001/196`, Near Mint, `$1.19`, real photo `/uploads/1788198862494-70707600-2813-47da-9b72-4251a81957cb.jpg`, background `cards-holo-sweep-1`, routed to channel `Cards`).
- Rendered via `node scripts/render-stock-commercial.mjs 6d9f1481-bd55-41c6-8522-f757d156e86c` (Remotion failed on frame 0 in this environment with FFmpeg exit `3221225477` and fell back cleanly to `scripts/render_stock_background.py`).
- **Voiceover (Kokoro TTS, local CPU, Apache-2.0)**:
  - Voice: `michael` (`Michael (Warm)` -> Kokoro `am_michael`, speed `1`, `fallbackUsed = false`)
  - Spoken script: 74 words (estimated 29.6s)
  - Output WAV (`data/videoDrafts/6d9f1481-bd55-41c6-8522-f757d156e86c.voice.wav`): **1,450,844 bytes**, **30.225s**, 24,000 Hz, 1 channel, 16-bit PCM (725,400 samples), `rms = 0.06719`, `peak = 0.79434`, `nonSilent = true`
- **Burned-in captions + SRT sidecar**:
  - Timing source: `audio-length` (aligned to `30.225s`), **13 cues**, style `big` / `lower` / `white` (`fontSize = 64`, `yCenter = 1320`)
  - Sidecar SRT (`data/videoDrafts/6d9f1481-bd55-41c6-8522-f757d156e86c.srt`): **836 bytes**
  - Visual frame check (extracted via `ffmpeg` at `t=5.0s` and `t=15.0s`): real card photo centered in the holo-sweep frame with high-contrast dark-pill burned-in captions clearly visible (`"Origin #001/196."` at `5.0s` matching cue #2 `4.813s–6.417s`; `"listed at $1.19."` at `15.0s` matching cue #6 `14.015s–15.535s`) and title + `$1.19` price pill below with zero overlap.
- **Rendered MP4 inspection (`lib/videoMux.js` `inspectRenderedMp4`)**:
  - File: `data/videoDrafts/6d9f1481-bd55-41c6-8522-f757d156e86c.mp4` (**5,730,974 bytes** / ~5,597 KB, `formatDurationSeconds = 30.225`)
  - Video stream: `hasVideo = true`, codec `h264`, **1080x1920**, `24/1` fps, duration `30.208333s`
  - Audio stream: `hasAudio = true`, codec `aac`, **48,000 Hz**, **2 channels** (stereo), duration `30.225s`
  - Decoded MP4 audio amplitude check: `rms = 0.04738`, `peak = 0.55746`, `nonSilent = true`
- **Approval gate intact**: draft status remains `"drafting"` (nothing posted or uploaded; waits for Approve in `/video-drafts`).

## NEXT

- **UI smoke check**: load `/stock`, `/video-drafts`, and `/command` to finish UI verification.
