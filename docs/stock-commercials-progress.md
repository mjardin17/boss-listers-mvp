# Stock commercials progress

## DONE

- Steps 1-5: stock backgrounds, item placement, the Make video choice screen, roundups, and calendar entries.
- Step A: buy banner.
  - Choices: off (default), start and end (2 seconds each), or whole video. The last choice is remembered.
  - Words: WE BUY CARDS, WE BUY COMICS, WE BUY DIE-CAST, WE BUY FIGURES, and WE BUY COLLECTIBLES for other finds. Each can be edited.
  - Banner text and one contact line or link are saved from the Make video screen, under Stock commercial.
  - They are saved in `data/stock-banner-settings.json` (or in `DATA_DIR` when that is set). The file is gitignored. Never commit it.
  - The Remotion video, the Python video and the preview still all draw the banner.
  - A draft keeps the banner it was created with. Later settings changes apply to new drafts only.
  - The Buy Offer page (`/buy-offer`) needs a sign-in, so the banner does not link to it.
  - The Make video button on `/stock` now sends the sign-in token. Without it the draft request was refused.
- Step B: My Styles, on the same Make video screen under Stock commercial.
  - Plain boxes: background, intro line, outro line, buy banner and its words, font size (small, medium, big) and speed (calm, normal, fast).
  - A Start and an End preview still change as the boxes change.
  - One name and one Save keep the whole setup. Saving the same name in the same category replaces it.
  - Saved styles are listed first. One tap reuses a style and one tap deletes it.
  - Five ready-made styles, one per category, are always on the list. They cannot be deleted.
  - Only the styles for the picked category are shown, because each background belongs to one category.
  - They are saved in `data/stock-style-settings.json` (or in `DATA_DIR` when that is set). The file is gitignored. Never commit it.
  - The contact line is not part of a style. It stays in the banner settings and all styles share it.
  - Save also keeps the banner choice, so the separate Save banner button is gone.
  - Medium and normal keep the sizes and lengths from before. A single-item video is 11, 9 or 7 seconds for calm, normal or fast.
  - The Python video now uses the same intro and outro text sizes as the Remotion video and the preview.
  - A style only fills in the screen. It never posts or schedules anything.

## NEXT

- Nothing is planned after Step B yet. Joshua picks the next step.
