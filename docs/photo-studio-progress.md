# Photo Studio progress

Job: JOB-PHOTO-STUDIO — copy what eBay's own photo editor does inside
Boss Listers, free. Real item photos only; the item is never altered
besides the cutout.

## DONE — Step 1: free local cutout is the default

- `scripts/bg_remove_service.py` rewritten: the old hardcoded
  `C:\Users\…\commercial-maker-v6` RMBG-1.4 import is gone. It now uses the
  **`rembg` package with `isnet-general-use`** (Apache-2.0; `REMBG_MODEL=u2net`
  also allowed). Runs on CPU (no GPU, ~8GB RAM fine); the model downloads
  **once on first use** into rembg's cache and is reused after that.
  One-shot CLI (`--input/--output`) and the HTTP sidecar
  (`--serve`, `POST /remove-bg`, `GET /health`) both work.
- **BRIA RMBG is never used** — the Python service rejects any model outside
  the `isnet-general-use`/`u2net` allowlist, and `lib/localAi.js` no longer
  classifies a BRIA Pinokio app as a background-removal candidate.
- `lib/backgroundRemoval.js`: provider order is now
  **1) free local rembg → 2) PhotoRoom → 3) Leonardo**, where the paid two run
  **only if Joshua set `PHOTOROOM_API_KEY` / `LEONARDO_API_KEY` himself** and
  only after the local engine fails. Paid is never the default and never runs
  without a key. `BG_REMOVE_LOCAL=0` disables the local engine (tests/CI).
  Every provider still goes through the transparent-PNG normalization
  (centered 1024px transparent cutout + white-square preview).
- `pages/api/omni-lister/remove-bg.js`: simplified to the one pipeline above
  (removed the old sidecar/Pinokio/CLI fallback chain that ran the same
  script three ways). Same request/response shape, plus `model` in the
  response. Errors say the original photo is unchanged.
- `components/BackgroundRemovalTool.js`: copy now says the cutout is free,
  local, nothing uploaded, original never altered. (Step 2 will restyle.)
- Buddy parity: new tool **`photo_background_remove`** in
  `lib/buddy/tools.ts` (registry + `BUDDY_TOOL_ROUTES` +
  `TOOL_HELP` + handler), wired in `lib/buddy/server.ts` (owner-only; fetches
  the item's real photo URL, http/https only, 12MB cap, runs the same local
  pipeline). `/api/omni-lister/remove-bg` moved out of
  `MISSING_ACTION_ROUTES` in `lib/buddy/parity.js`;
  `MAX_MISSING_ACTION_ROUTES` unchanged (113).
  `scripts/test-buddy-parity.js` passes.
- Setup (once, on Joshua's machine):
  `pip install -r scripts/requirements-bg-removal.txt`
  (new file; `rembg[cpu]` + Pillow + numpy).

### Tests (real photos, no invented data)

- `scripts/test-background-removal.js` (in `npm test`):
  - real fixture `scripts/fixtures/bg-removal/oddish-handheld-test.png`
    through `removeBackground` with the local engine as default — asserts the
    paid fetch is **never called** without a key, provider/model reported,
    1024px normalized output;
  - `runLocalRembg` spawns `scripts/bg_remove_service.py --model
    isnet-general-use`, `REMBG_MODEL=u2net` allowed, a BRIA model name falls
    back to the default (never BRIA);
  - paid PhotoRoom→Leonardo order still works when keys are set by Joshua
    and local is disabled; 503 when nothing is available.
- `scripts/test_bg_removal_service.py` (added to `npm test`):
  - model allowlist incl. BRIA rejection (stdlib-only, always runs);
  - **real-model test** on the repo fixtures
    (`oddish-handheld-test.png`, `public/wc-shorts.jpg`): asserts a real
    cutout with transparency/coverage bounds and that RGB pixels under the
    opaque mask are **byte-identical to the original photo**.
    It runs when rembg + the downloaded model cache are present and skips
    with a clear reason otherwise.

### Honest verification note

In the sandbox used for this step, `rembg 2.0.91` was installed and the
service verified up to the model download, but the sandbox egress policy
blocks the model download host (`release-assets.githubusercontent.com`),
so the real-model inference assertion was **skipped here, not faked**. On
Joshua's machine the first cutout downloads the model once (needs normal
internet) and the Python real-photo test then runs for real. Nothing is
claimed as verified that wasn't.

## NEXT — Step 2: background picker

Background choices for the cutout (item pixels still untouched):

- white
- light grey
- soft gradient
- wood
- marble
- felt
- black display
- keep original (no background swap — original photo as-is)

Plus: soft contact shadow under the item, and a before/after comparison
view. (Step 3 candidate after that: crop & brighten, per the existing
Photo Studio parity backlog.)
