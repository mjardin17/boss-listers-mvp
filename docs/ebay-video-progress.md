# eBay Listing Video Progress (JOB-STOCK-TO-EBAY-VIDEO)

## Completed Step
Approved video drafts (including single-item stock commercials) can now be attached to an eBay listing's video section through BossListers' existing eBay Media API + listing API pipeline.

### What Was Extended
- **`lib/videoDraft.js`**:
  - Preserves eBay listing identifiers (`ebayListingId`, `ebayOfferId`, `listedOnEbay`, `slug`) on draft items and exposes `draft.ebayListing`.
  - Adds `APPROVED_DRAFT_STATUSES`, `isDraftApproved`, `extractDraftEbayListing`, `getDraftsDir`, and `recordDraftEbayVideoState`.
- **`lib/ebayListingVideo.js`**:
  - Extends `resolveAllowedVideoPath` to confine and resolve `draft:<draftId>` MP4 files inside `data/videoDrafts` (or owner `/commercials/`) with tenant isolation and symlink protection.
  - Adds `checkEbayVideoContentRules` to verify no outside links, tracked links, email addresses, phone numbers, social handles, off-eBay redirects, or stock-commercial buy-banner contact lines appear inside the eBay video (title, intro/outro, buy banner, burned-in captions, or spoken script), while keeping tracked links intact on social-only fields (`description`, `pinnedComment`, `trackedLink`, `siteVariants`).
  - Explicitly sends `description: ""` to `connector.createVideo` so social captions and tracked links never enter eBay video metadata.
  - Adds `evaluateVideoDraftForEbay`, `previewVideoDraftForEbay`, `sendVideoDraftToEbay`, and `pollVideoDraftEbayStatus` — reusing the existing `previewListingVideo`, `sendVideoToEbayListing`, and `pollEbayListingVideoJob` pipeline (ffmpeg prep keeping originals, `createVideo` -> `uploadVideo` -> `getVideo` until `LIVE`, Inventory API `product.videoIds` / Trading API `VideoDetails.VideoID`, deep before/after diff + safe rollback, and Base Set 2 Charizard 4/130 hard block).
- **`pages/api/channels/ebay/listing-video.js`**:
  - Adds owner-only actions `draft_preview`, `draft_send` (requires signed `approvalToken`, `approved: true`, and `SEND_VIDEO_TO_EBAY` — never automatic), and `draft_poll`.
- **`app/video-drafts/page.tsx` & `pages/stock.js`**:
  - Adds the single **"Put on eBay listing"** choice on approved single-item video drafts linked to an eBay item, with dry-run eBay rules check (plain-English failure reasons), explicit confirmation checkbox, upload + eBay processing poll status, and social-only tracked-link notice.
  - Passes eBay listing identifiers from `/stock` rows into new video drafts and enables **"Make video"** on listed eBay items too.
- **Buddy Parity (`lib/buddy/tools.ts`, `lib/buddy/server.ts`, `pages/api/buddy/confirm.ts`, `docs/buddy-parity.md`)**:
  - Adds Buddy tool `propose_video_draft_to_ebay` (and `draftId` support on `ebay_listing_video` + `confirm.ts` `ebay_listing_video_send` handler).
  - Fixes `confirm.ts` approval binding lookup (`preview.approvalBinding || preview.approval`).
  - `scripts/test-buddy-parity.js` passes without raising `MAX_MISSING_ACTION_ROUTES`.

### Verification
- `node --test scripts/test-ebay-listing-video.js scripts/test-buddy-parity.js scripts/test-stock-commercials.js`: 57/57 passed (includes injected fake eBay client tests for upload, `PROCESSING` -> `LIVE` polling, `videoIds` update, social-only tracked links, plain-English rule failures, non-automatic approval gate, Base Set 2 Charizard 4/130 hard block, and `propose_video_draft_to_ebay` Buddy tool).
- `npm run typecheck`: exit 0.
- `npm test`: exit 0 (2,231 Node tests + 13 Python tests passed).
- Live dev server probe on `http://127.0.0.1:3001`: `/command`, `/stock`, and `/video-drafts` all returned HTTP 200 with no error markers.
- Added-line secret/contact scan: 0 keys, emails, or phone numbers found across all added lines.
- Base Set 2 Charizard 4/130: permanently blocked and untouched.
