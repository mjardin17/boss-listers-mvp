# Channel Videos — BossListers → Shelfline Hand-off Contract

This document defines the JSON contract between BossListers and Shelfline (Joshua's Google AI Studio app) for JOB-CHANNEL-VIDEOS. The Shelfline builder job should implement the endpoints below to match.

## Architecture principle

**BossListers never stores YouTube tokens.** Shelfline holds the YouTube channel connections (Joshua signs each channel in once there). BossListers holds only channel metadata (id, name, niche, group, connected status) and video drafts.

## Endpoints BossListers calls on Shelfline

### GET /api/channels/list

BossListers reads the channel list to populate the Make-video channel picker.

Request headers: `X-Shelfline-Key: <SHELFLINE_KEY>`

Response (200):
```json
{
  "ok": true,
  "channels": [
    {
      "id": "ch_001",
      "name": "Cards",
      "niche": "cards",
      "group": "Cards",
      "connected": true,
      "uploadsLeft": 6,
      "youtubeChannelId": "UC...",
      "styleNotes": "Trading cards (Pokemon, sports, other cards)...",
      "defaultTags": ["#tradingcards", "#pokecards"],
      "defaultDescriptionFooter": "Sold prices are suggestions only, not appraisals..."
    },
    {
      "id": "ch_002",
      "name": "Diecast",
      "niche": "diecast",
      "group": "Diecast",
      "connected": false,
      "uploadsLeft": 6,
      "youtubeChannelId": null,
      "styleNotes": "Hot Wheels and other diecast cars...",
      "defaultTags": ["#hotwheels", "#diecast"],
      "defaultDescriptionFooter": "Sold prices are suggestions only, not appraisals..."
    }
  ]
}
```

- `connected`: true once Joshua has signed the channel in on Shelfline.
- `uploadsLeft`: YouTube Data API uploads remaining today (~6 of 10,000 daily quota at 1600 units/upload).
- `youtubeChannelId`: set once connected; null while not_connected.

### POST /api/drafts

BossListers POSTs a completed video draft for Shelfline review.

Request headers: `X-Shelfline-Key: <SHELFLINE_KEY>`, `Content-Type: application/json`

Request body:
```json
{
  "id": "vd_<uuid>",
  "source": "bosslisters",
  "channelId": "ch_001",
  "channel": { "name": "Cards", "niche": "cards", "group": "Cards" },
  "format": "short",
  "formatLabel": "Short (15-45s)",
  "status": "drafting",
  "title": "Pokemon Charizard Base Set 4/130 (3 items)",
  "titleLength": 42,
  "titleMax": 100,
  "description": "...",
  "tags": ["#tradingcards", "#pokecards", "#BossListers", "#ProductSpotlight"],
  "thumbnailFrame": "https://store.example/item/123/photo.jpg",
  "videoFilePath": "/data/videoDrafts/vd_<uuid>.mp4",
  "items": [
    { "id": "item_1", "title": "Pokemon Charizard Base Set 4/130", "set": "Base Set", "cardNumber": "4/130", "condition": "Near Mint", "priceMedian": 145.00, "priceSource": "eBay sold", "lane": "trading_cards" }
  ],
  "scripts": [
    { "generatedBy": "local-template", "topic": "Base Set #4/130 · condition: Near Mint · recent sold around $145.00", "beats": [...] }
  ],
  "createdAt": "2026-12-22T...",
  "tenantId": "<tenant>",
  "ownerUserId": "<user>"
}
```

Response (201):
```json
{
  "ok": true,
  "draftId": "vd_<uuid>",
  "status": "draft"
}
```

### GET /api/drafts/:id

BossListers polls this to show draft status back in the BossListers UI.

Request headers: `X-Shelfline-Key: <SHELFLINE_KEY>`

Response (200):
```json
{
  "ok": true,
  "id": "vd_<uuid>",
  "status": "approved",
  "videoUrl": "https://youtube.com/shorts/...",
  "error": null
}
```

Status values: `draft` | `approved` | `published` (with `videoUrl` link) | `failed` (with `error` reason).

## BossListers draft status lifecycle

1. `drafting` — draft created in BossListers, not yet sent to Shelfline.
2. `ready_for_review` — Joshua tapped "Approve" in BossListers. Draft sent to Shelfline via POST /api/drafts.
3. `approved` — Shelfline approved the draft. Ready for Joshua to publish in Shelfline.
4. `published` — Shelfline reports the video is published on YouTube, with a public link.
5. `failed` — Shelfline could not process the draft; `error` carries the reason.

BossListers never uploads or publishes to YouTube. Publishing happens only in Shelfline after Joshua taps approve there.

## Shelfline settings (BossListers side)

BossListers has a Settings row where Joshua types:
- `SHELFLINE_URL` — base URL of Shelfline (e.g. https://shelfline.example)
- `SHELFLINE_KEY` — API key for the X-Shelfline-Key header

Neither value is shown after saving. If Shelfline is off or not configured, BossListers says so in plain words and keeps drafts saved locally to send later.

## Channel → niche mapping (BossListers settings, editable)

Joshua's rule (CHANNEL RULES, 2026-12-22):
- Trading cards (Pokemon, sports, other cards) → channel group **"Cards"**
- Hot Wheels and other diecast cars → channel group **"Diecast"**
- Everything else → no default (he picks)

Channel groups in Shelfline are named: Cards, Diecast, Main.

## YouTube quota and rules notes (for Joshua)

- YouTube Data API v3 `videos.insert` costs **1,600 quota units per upload**.
- Default project quota is **10,000 units/day** → about **6 uploads/day** per project.
- Videos uploaded through an **unaudited API project are locked private** until Google audits the project.
- Steps Joshua must do himself:
  1. Create each YouTube channel (Cards, Diecast, etc.) in YouTube Studio.
  2. Connect each channel in Shelfline (sign in once per channel).
  3. Create a Google Cloud project, enable YouTube Data API v3.
  4. Request quota increase or audit if more than ~6 uploads/day is needed.
  5. Set `SHELFLINE_URL` and `SHELFLINE_KEY` in BossListers settings.

## What BossListers does NOT do

- No YouTube OAuth, no token storage, no upload to YouTube.
- No auto-publish. Nothing uploads from BossListers.
- No fake prices or claims. Prices are suggestions only.
- No Base Set 2 Charizard 4/130 in any video (standing safety rule).
