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

## NEXT

- Step B: My Styles. Not started.
