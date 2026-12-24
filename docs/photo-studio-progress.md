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

## DONE — Step 2: background picker

- New `lib/photoBackgrounds.js`: eight generic backgrounds, all generated
  procedurally in code (flat color, gradients, deterministic seeded
  wood-grain/marble-vein/felt-noise textures — no stock art, no brand
  imagery): **white** (marketplace standard), **light grey**,
  **soft gradient**, **wood**, **marble**, **felt**, **black display**, and
  **keep original** (applies nothing; the user's original photo is always
  kept untouched).
- `applyPhotoBackground()` composites the transparent cutout over the
  chosen background with a **soft contact shadow** (blurred, softened
  offset silhouette of the cutout's own alpha). Item RGB pixels under the
  opaque mask are composited untouched — verified byte-identical in tests.
- `POST /api/omni-lister/remove-bg` gained an optional `backgroundId`
  (validated against the list; unknown ids get a 400 listing the choices).
  Response adds `backgroundId`, `backgroundDataUrl` (null for keep-original),
  and the `backgrounds` list. No new route.
- `components/BackgroundRemovalTool.js`: background picker buttons
  (White … Keep original) above the existing Remove button, plus a
  **before/after preview** — "Before (original)" tile next to the
  white-square, transparent-cutout, and "After — <background>" tiles. The
  applied result also carries a `backgroundFile` for the existing
  use/undo flow. Original photo is always retained (Undo / keep original).
- Buddy: the existing `photo_background_remove` tool (Step 1) gained an
  optional `backgroundId` argument — same tool/route coverage, no new
  route, `MAX_MISSING_ACTION_ROUTES` unchanged. Wired through
  `lib/buddy/server.ts` using the same `lib/photoBackgrounds.js`.
- Tests: new `scripts/test-photo-backgrounds.js` (in `npm test`) on a
  cutout derived from the real `oddish-handheld-test.png` fixture —
  exact 8-id list, UI picker ids in sync, every background renders as an
  opaque 1024px PNG, white/black/grey character checks, item pixels
  byte-identical where opaque, contact shadow visibly darkens below the
  item, keep-original returns the cutout unchanged, unknown ids rejected.

## DONE — Step 3: crop, rotate, brightness/contrast sliders

- New `lib/photoEdits.js`: `normalizePhotoEdit` (brightness/contrast as
  slider percents 50–150 clamped to 0.5–1.5×, rotate ±45°, crop aspects
  free/1:1/4:3/3:2/16:9 with unknown → free) + `applyPhotoEdit` (sharp:
  EXIF bake → rotate on transparent → centered aspect crop →
  brightness/contrast with the alpha channel preserved pixel-for-pixel).
  Input buffer is never modified; edits always produce a copy.
- `components/BackgroundRemovalTool.js`: editor section under the studio
  result — brightness & contrast sliders, rotate slider, crop pills,
  **live preview** (CSS filter/rotate over the result in the chosen crop
  frame), **one Save button** ("Save edit" renders exact crop/rotate/
  filter to a canvas PNG copy and hands it to the parent via the existing
  apply flow), and **"Back to original"** one tap (resets all controls;
  if an edit was saved-applied it also restores the parent to the
  original). The original photo/result objects stay untouched throughout.
- Buddy: `photo_background_remove` gained optional `brightness`,
  `contrast`, `rotate`, `cropAspect` args (same tool/route; no new route,
  parity ceiling unchanged). `server.ts` applies the edit last (after
  cutout/background) via `lib/photoEdits.js` and returns `editedDataUrl`.
- Tests: new `scripts/test-photo-edits.js` (in `npm test`) on the real
  fixtures — normalize/clamp rules, brightness up/down, contrast widening
  distance-from-midgrey, 1:1 crop on `wc-shorts.jpg`, 45° rotate grows the
  canvas, identity edit lossless, alpha channel pixel-identical after
  brightness+contrast on a real-fixture cutout.

## DONE — Step 4: studio on Lounge draft modal + Capture (small, shipped)

- ONE **"Edit photo"** button per photo (no other new buttons anywhere):
  - `pages/capture.js`: button on each capture thumbnail toggles the studio
    (`BackgroundRemovalTool`, compact) for that photo; applying replaces
    that photo's file/preview/dataUrl in the capture draft and persists it.
    Original files stay in place until an explicit apply.
  - `components/BatchIntake.js` (Lounge draft modal): button under each
    draft photo toggles the studio for that photo; applying uploads the
    edited copy (`editedFile`/`backgroundFile`/`cutoutFile`) and saves it
    over that draft photo (see PATCH below).
- **"Apply this background to all photos in this draft"**: a checkbox in
  the studio picker, rendered only when the host surface provides
  `onApplyBackgroundToAll`. When ticked, applying (Use cutout / Save edit)
  also runs every photo in the draft through free local cutout + the
  chosen background (Capture: from each kept `File`; Lounge: from each
  draft photo URL, uploaded back and saved per photo, sequentially).
  Errors surface in the studio instead of failing silently.
- Saving a Lounge photo back: `PATCH /api/intake`
  `{id, photoIndex, photoUrl}` on the **existing** route (no new route;
  route already Buddy-covered by `propose_add_draft_photos`), validated
  with `cleanPhotoUrls` + bounds check, applied via the store's
  `updateItem`. The Edit photo buttons need no new Buddy tool — they open
  the same studio whose actions are the existing
  `photo_background_remove` tool (cutout/background/edit). Parity ceiling
  unchanged.
- Tests: `scripts/test-photo-studio-surfaces.js` (in `npm test`) asserts
  the single Edit photo wiring in both surfaces, the apply-to-all control
  gating, and the PATCH replace-photo route.

## DONE — Step 5: edited photo is what eBay/other sites receive; original kept

- Verified end-to-end that every downstream path reads the draft's live
  `photos` (Step 4's PATCH already swapped the edited URL in):
  eBay preview (`dryRunEbayDraft` → `show.photos`), the eBay post payload
  (`inventory_item.product.imageUrls`), the stock-link row created at post
  time (`image_url: item.photos[0]`), and the pipeline draft product row.
- **Original kept explicitly**: new store helper `replaceItemPhoto()`
  snapshots the pre-edit `photos` into `originalPhotos` on the first studio
  replacement (later edits never overwrite that first snapshot) and swaps
  in the edited URL. `PATCH /api/intake` now goes through it (same existing
  route; no new route, no new Buddy tool — already covered).
- **Other sites in step**: the PATCH handler also best-effort updates the
  linked stock row's `image_url` to the edited first photo (only when
  Supabase is configured; never fails the draft save), so cross-site
  publishing sends the edited photo too.
- **Preview freshness**: the Lounge modal now reloads "See what eBay will
  show" (`loadPreview`) right after a single-photo save and after
  apply-background-to-all, so the preview always shows the edited photo.
- **Nothing uploads to eBay/sites until approval**: PATCH only updates the
  local draft store (+ local stock row image pointer). eBay posting still
  happens only through the existing approve → Confirm-card post flow,
  which sends the then-current (edited) photos. The Base Set 2
  Charizard 4/130 was not touched.
- Tests: `scripts/test-photo-studio-step5.js` (in `npm test`) — store
  snapshot semantics, and a fake-eBay dry run proving `show.photos` and
  the post payload carry the edited URL while the original stays only on
  the draft.

## NEXT — none specified (job steps 1–5 complete)

Future candidates if asked: polish pass on the studio layout, remembering
the last-used background/edit per surface, or applying edits (not just
backgrounds) to all photos in a draft.
