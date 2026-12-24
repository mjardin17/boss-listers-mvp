"use strict";

// lib/buddy/parity.js
// Scans every page in pages/ and app/ and every action route in pages/api and
// app/api, then checks Buddy tool coverage against lib/buddy/tools.ts.
//
// Any NEW action route added to pages/api or app/api MUST either:
//   1. Be covered by a Buddy tool in lib/buddy/tools.ts (BUDDY_TOOL_ROUTES), OR
//   2. Have an explicit entry with a concrete reason in PARITY_EXEMPTIONS below.
//
// Pre-existing unmapped routes from the Step 1 audit are tracked in
// MISSING_ACTION_ROUTES so Steps 2–6 can burn them down to zero without
// allowing any new feature to ship without a Buddy tool.

const fs = require("node:fs");
const path = require("node:path");

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ROUTE_FILE_RE = /\.(?:js|ts|tsx|mjs|cjs)$/;
const PAGE_FILE_RE = /\.(?:js|jsx|ts|tsx)$/;

const normalizePath = (value) => String(value || "").replace(/\\/g, "/").replace(/\/+/g, "/");

function walkFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, acc);
    else acc.push(full);
  }
  return acc;
}

function pageUrlFromFile(relFile) {
  const rel = normalizePath(relFile);
  if (rel.startsWith("pages/")) {
    let trimmed = rel.slice("pages/".length).replace(PAGE_FILE_RE, "");
    trimmed = trimmed.replace(/(?:^|\/)index$/, "");
    return "/" + trimmed;
  }
  if (rel.startsWith("app/")) {
    const trimmed = rel.slice("app/".length).replace(/(?:^|\/)page\.(?:js|jsx|ts|tsx)$/, "");
    return "/" + trimmed;
  }
  return "/" + rel;
}

function apiUrlFromFile(relFile) {
  const rel = normalizePath(relFile);
  if (rel.startsWith("pages/")) {
    let trimmed = rel.slice("pages/".length).replace(ROUTE_FILE_RE, "");
    trimmed = trimmed.replace(/(?:^|\/)index$/, "");
    return "/" + trimmed;
  }
  if (rel.startsWith("app/")) {
    const trimmed = rel.slice("app/".length).replace(/(?:^|\/)route\.(?:js|ts|tsx)$/, "");
    return "/" + trimmed;
  }
  return "/" + rel;
}

/**
 * Inspects a Next.js API route file and returns the HTTP methods it handles
 * and whether it is an action (mutating) route.
 */
function detectRouteMethods(filePath, sourceText) {
  const src = sourceText !== undefined ? sourceText : fs.readFileSync(filePath, "utf8");
  const rel = normalizePath(filePath);
  const methods = new Set();

  if (/(?:^|\/)app\//.test(rel)) {
    for (const verb of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
      const re = new RegExp(
        `export\\s+(?:async\\s+)?function\\s+${verb}\\b|export\\s+const\\s+${verb}\\b|export\\s*\\{[^}]*\\b${verb}\\b`,
      );
      if (re.test(src)) methods.add(verb);
    }
  } else {
    for (const verb of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const eqRe = new RegExp(`req\\.method\\s*(?:===|==|!==|!=)\\s*["']${verb}["']`);
      const caseRe = new RegExp(`case\\s+["']${verb}["']\\s*:`);
      const allowRe = new RegExp(`["']Allow["']\\s*,\\s*["'][^"']*\\b${verb}\\b`);
      const arrRe = new RegExp(`\\[[^\\]]*["']${verb}["'][^\\]]*\\]\\.includes\\(\\s*req\\.method`);
      const hasRe = /has\(\s*req\.method/;
      if (eqRe.test(src) || caseRe.test(src) || allowRe.test(src) || arrRe.test(src)) {
        methods.add(verb);
      } else if (hasRe.test(src) && new RegExp(`["']${verb}["']`).test(src)) {
        methods.add(verb);
      }
    }
    // Factory-wrapped webhook handlers (e.g. createAccountDeletionHandler) handle GET + POST.
    if (/createAccountDeletionHandler\s*\(/.test(src)) {
      methods.add("GET");
      methods.add("POST");
    }
    if (methods.size === 0) {
      if (/\breq\.body\b/.test(src)) methods.add("POST");
      else methods.add("GET");
    }
  }

  const list = [...methods];
  const isAction = list.some((m) => MUTATING_METHODS.has(m));
  return { methods: list, isAction };
}

/** Scans all UI pages in pages/ (non-API) and app/ (page.*). */
function scanPages(rootDir = process.cwd()) {
  const pagesRoot = path.join(rootDir, "pages");
  const appRoot = path.join(rootDir, "app");
  const pages = [];

  for (const full of walkFiles(pagesRoot)) {
    const rel = normalizePath(path.relative(rootDir, full));
    if (rel.startsWith("pages/api/")) continue;
    if (!PAGE_FILE_RE.test(rel)) continue;
    if (/^pages\/_(?:app|document)\./.test(rel)) continue;
    pages.push({ router: "pages", url: pageUrlFromFile(rel), file: rel });
  }

  for (const full of walkFiles(appRoot)) {
    const rel = normalizePath(path.relative(rootDir, full));
    if (!/(?:^|\/)page\.(?:js|jsx|ts|tsx)$/.test(rel)) continue;
    pages.push({ router: "app", url: pageUrlFromFile(rel), file: rel });
  }

  return pages.sort((a, b) => a.router.localeCompare(b.router) || a.url.localeCompare(b.url));
}

/** Scans all API routes in pages/api/ and app/api/. */
function scanApiRoutes(rootDir = process.cwd()) {
  const pagesApiRoot = path.join(rootDir, "pages", "api");
  const appApiRoot = path.join(rootDir, "app", "api");
  const routes = [];

  for (const full of walkFiles(pagesApiRoot)) {
    const rel = normalizePath(path.relative(rootDir, full));
    if (!ROUTE_FILE_RE.test(rel)) continue;
    if (/\/_[^/]+$/.test(rel)) continue;
    const { methods, isAction } = detectRouteMethods(full);
    routes.push({ router: "pages/api", url: apiUrlFromFile(rel), file: rel, methods, isAction });
  }

  for (const full of walkFiles(appApiRoot)) {
    const rel = normalizePath(path.relative(rootDir, full));
    if (!/(?:^|\/)route\.(?:js|ts|tsx)$/.test(rel)) continue;
    const { methods, isAction } = detectRouteMethods(full);
    routes.push({ router: "app/api", url: apiUrlFromFile(rel), file: rel, methods, isAction });
  }

  return routes.sort((a, b) => a.router.localeCompare(b.router) || a.url.localeCompare(b.url));
}

function scanActionRoutes(rootDir = process.cwd()) {
  return scanApiRoutes(rootDir).filter((r) => r.isAction);
}

/**
 * Small explicit exemptions list: routes that structurally should NEVER have a
 * Buddy tool (webhooks, OAuth callbacks, cron triggers, server-to-server
 * bridges, public buyer/Stripe checkout, and Buddy's own chat runtime).
 * Every entry MUST have a non-empty `reason`.
 */
const PARITY_EXEMPTIONS = {
  // External webhooks (machine-to-machine callbacks)
  "/api/ads-webhook": { category: "webhook", reason: "Signed external store attribution webhook; machine-to-machine only." },
  "/api/app-customizer/webhook": { category: "webhook", reason: "External Stripe webhook for App Customizer; machine-to-machine only." },
  "/api/channels/ebay/account-deletion": { category: "webhook", reason: "eBay Marketplace Account Deletion compliance webhook; external callback only." },
  "/api/channels/payhip/webhook": { category: "webhook", reason: "External Payhip sale webhook; machine-to-machine only." },
  "/api/inventory/ebay-webhook": { category: "webhook", reason: "External eBay notification webhook; machine-to-machine only." },
  "/api/listings/webhook": { category: "webhook", reason: "External marketplace listing sync webhook; machine-to-machine only." },
  "/api/outpost/webhook": { category: "webhook", reason: "External Stripe webhook for Jardins Outpost; machine-to-machine only." },
  "/api/store-return/order": { category: "webhook", reason: "Server-to-server marketplace order webhook for store-return; machine-to-machine only." },
  "/api/store-return/stripe-webhook": { category: "webhook", reason: "External Stripe webhook for store-return loyalty; machine-to-machine only." },

  // Browser OAuth redirect callbacks (Buddy never handles OAuth codes or passwords)
  "/api/channels/amazon/callback": { category: "oauth-callback", reason: "Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets." },
  "/api/channels/ebay/callback": { category: "oauth-callback", reason: "Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets." },
  "/api/channels/etsy/callback": { category: "oauth-callback", reason: "Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets." },
  "/api/channels/shopify/callback": { category: "oauth-callback", reason: "Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets." },
  "/api/channels/tiktok-shop/callback": { category: "oauth-callback", reason: "Browser OAuth redirect token exchange; Buddy never handles OAuth codes or secrets." },

  // Scheduled cron triggers (cron-secret gated; user actions have dedicated non-cron routes)
  "/api/cron/checker": { category: "cron", reason: "Scheduled cron trigger (cron-secret gated); user-facing check is /api/checker." },
  "/api/cron/launch-check": { category: "cron", reason: "Scheduled cron trigger (cron-secret gated); machine-only health job." },
  "/api/cron/morning-run": { category: "cron", reason: "Scheduled daily cron trigger (cron-secret gated); individual tasks have user-facing routes." },
  "/api/cron/post-check": { category: "cron", reason: "Scheduled cron trigger (cron-secret gated); user-facing route is /api/post-check/run." },
  "/api/cron/signin-watcher": { category: "cron", reason: "Scheduled cron trigger (cron-secret gated); user-facing route is /api/signin/check-all." },
  "/api/cron/social-connections": { category: "cron", reason: "Scheduled cron trigger (cron-secret gated); user-facing social status lives under /api/social/*." },
  "/api/cron/stock-sync": { category: "cron", reason: "Scheduled cron trigger (cron-secret gated); user-facing sync lives under /api/inventory/sync-*." },
  "/api/cron/store-return": { category: "cron", reason: "Scheduled cron trigger (cron-secret gated); machine-only background job." },
  "/api/cron/weekly-video-calendar": { category: "cron", reason: "Scheduled Monday cron trigger (cron-secret gated); user-facing route is /api/video-calendar." },
  "/api/dropship/cron": { category: "cron", reason: "Scheduled dropship monitor cron trigger (cron-secret gated); user-facing route is /api/dropship/monitor." },

  // Server-to-server Empire OS, Outpost storefront, and telemetry bridges
  "/api/app-customizer/report-error": { category: "s2s-bridge", reason: "Machine-to-machine error telemetry from deployed copies (x-copy-report-token)." },
  "/api/empire/ads/[decision]": { category: "s2s-bridge", reason: "Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/ads." },
  "/api/empire/books/draft": { category: "s2s-bridge", reason: "Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/kdp/book-draft." },
  "/api/empire/builders": { category: "s2s-bridge", reason: "Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/builders." },
  "/api/empire/bundles/[decision]": { category: "s2s-bridge", reason: "Server-to-server Empire OS bridge (X-Empire-Key); BossListers confirmation runs via /api/buddy/confirm." },
  "/api/empire/event": { category: "s2s-bridge", reason: "Server-to-server Empire OS event ingest (X-Empire-Key); machine-to-machine only." },
  "/api/empire/item-edit": { category: "s2s-bridge", reason: "Server-to-server Shelfline item-edit bridge (X-Empire-Key); BossListers route is /api/stock." },
  "/api/empire/messages/[decision]": { category: "s2s-bridge", reason: "Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/assistant/decision." },
  "/api/empire/repricing/[decision]": { category: "s2s-bridge", reason: "Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/buddy/repricing." },
  "/api/empire/shipping/[decision]": { category: "s2s-bridge", reason: "Server-to-server Empire OS bridge (X-Empire-Key); BossListers confirmation runs via /api/buddy/confirm." },
  "/api/empire/stock/add": { category: "s2s-bridge", reason: "Server-to-server Empire OS bridge (X-Empire-Key); BossListers route is /api/stock." },
  "/api/store-return/checkout-complete": { category: "s2s-bridge", reason: "Server-to-server Outpost storefront thank-you lookup (store API key)." },
  "/api/store-return/loyalty": { category: "s2s-bridge", reason: "Server-to-server Outpost storefront loyalty lookup (store API key)." },
  "/api/store-return/redeem": { category: "s2s-bridge", reason: "Server-to-server Outpost checkout coupon reservation (store API key)." },
  "/api/store-return/release": { category: "s2s-bridge", reason: "Server-to-server Outpost checkout coupon release (store API key)." },

  // Public customer-facing or Stripe payment endpoints
  "/api/app-customizer/checkout": { category: "checkout-public", reason: "Stripe subscription checkout; Buddy never enters payment or card details." },
  "/api/billing": { category: "checkout-public", reason: "Stripe subscription checkout and webhook; Buddy never handles payment credentials." },
  "/api/outpost/checkout": { category: "checkout-public", reason: "Public guest buyer Stripe checkout on Jardins Outpost; customer-facing only." },
  "/api/store-return/signup": { category: "checkout-public", reason: "Public buyer loyalty signup form; customer-facing only." },
  "/api/store-return/unsubscribe": { category: "checkout-public", reason: "Public buyer email unsubscribe endpoint; customer-facing only." },

  // Buddy's own chat runtime plumbing (Buddy IS these routes)
  "/api/buddy/chat": { category: "buddy-runtime", reason: "Buddy chat runtime entry point itself (dispatches lib/buddy/tools.ts)." },
  "/api/buddy/confirm": { category: "buddy-runtime", reason: "Buddy Confirm-card execution runtime itself." },
  "/api/buddy/history": { category: "buddy-runtime", reason: "Internal Buddy chat history persistence used by the chat UI." },
  "/api/buddy/lessons": { category: "buddy-runtime", reason: "Internal Buddy correction-lesson store written automatically by chat." },
  "/api/buddy/memory": { category: "buddy-runtime", reason: "Internal Buddy memory store read and written automatically by chat." },
};

/**
 * Frozen Step-1 audit backlog of existing user-facing action routes that do NOT
 * yet have a Buddy tool in lib/buddy/tools.ts.
 *
 * Rules enforced by scripts/test-buddy-parity.js:
 *  - New action routes CANNOT be added without a Buddy tool or exemption.
 *  - This list may ONLY shrink (never grow above MAX_MISSING_ACTION_ROUTES) as
 *    Steps 2–6 implement Buddy tools and move routes into BUDDY_TOOL_ROUTES.
 */
const MAX_MISSING_ACTION_ROUTES = 156;

const MISSING_ACTION_ROUTES = {
  // Step 2: Lounge, Drafts, Listings, Stock & Variations
  "/api/buddy/photo": { step: "Step 2", note: "Photo-to-draft analysis (chat attachment flow exists; no direct Buddy tool yet)." },
  "/api/buddy/variation": { step: "Step 2", note: "Photo chunk analysis and variation grouping (handoff only; no Buddy tool yet)." },
  "/api/channels/ebay/card-draft-preview": { step: "Step 2", note: "Preview 'What eBay will show' for a card draft." },
  "/api/channels/manual-package": { step: "Step 2", note: "Build manual marketplace copy-paste listing package." },
  "/api/channels/manual-status": { step: "Step 2", note: "Mark manual marketplace listing status." },
  "/api/intake": { step: "Step 2", note: "Add a photo item to Buddy Lounge intake." },
  "/api/intake/bulk": { step: "Step 2", note: "Bulk-add photo sets to Buddy Lounge intake." },
  "/api/intake/combine": { step: "Step 2", note: "Group named Lounge drafts into one variation listing draft." },
  "/api/intake/group-drafts": { step: "Step 2", note: "Edit, approve, or split Lounge variation group drafts." },
  "/api/intake/matches": { step: "Step 2", note: "Apply matched eBay listing setup (title/category/condition/specifics) to a draft." },
  "/api/intake/run": { step: "Step 2", note: "Advance queued Lounge items through intake pipeline." },
  "/api/inventory": { step: "Step 2", note: "Create/publish a generated listing into tenant inventory." },
  "/api/inventory/analyze-product-image": { step: "Step 2", note: "Analyze product image into draft fields." },
  "/api/listings": { step: "Step 2", note: "App Router CRUD on tenant listings." },
  "/api/listings/variation-drafts": { step: "Step 2", note: "Save, edit, or delete variation listing drafts." },
  "/api/omni-lister/analyze": { step: "Step 2", note: "Omni-lister image analysis into listing fields." },
  "/api/omni-lister/copywrite": { step: "Step 2", note: "Generate marketplace listing copy." },
  "/api/omni-lister/ingest-url": { step: "Step 2", note: "Ingest product URL into omni-lister draft." },
  "/api/omni-lister/save": { step: "Step 2", note: "Save omni-lister draft to inventory." },
  "/api/post-everything": { step: "Step 2", note: "Multi-marketplace photo-to-listing publish flow." },
  "/api/stock": { step: "Step 2", note: "Partial: propose_price & set_parcel exist; add, edit title/specifics, approve, archive, restore, add photo missing." },
  "/api/storefronts/action": { step: "Step 2", note: "Publish or end a specific eBay offer." },
  "/api/uploads/image": { step: "Step 2", note: "Upload an item photo to storage for a draft." },
  "/api/analyze": { step: "Step 2", note: "App Router vision product scan analysis." },
  "/api/extract-from-photo": { step: "Step 2", note: "App Router extract listing details from photo." },
  "/api/scan": { step: "Step 2", note: "App Router barcode/item scan." },

  // Step 3: Video, Commercials, Roundup, Schedule & eBay Listing Video
  "/api/card-vault/[id]/reel": { step: "Step 3", note: "Generate a Card Showcase reel for a vaulted card." },
  "/api/channel-videos": { step: "Step 3", note: "Update channel-to-category video routing." },
  "/api/channels/ebay/listing-video": { step: "Step 3", note: "Attach or manage video on an eBay listing." },
  "/api/channels/ebay/listing-video-upload": { step: "Step 3", note: "Upload video file to eBay listing." },
  "/api/commercials": { step: "Step 3", note: "App Router render/manage product commercials." },
  "/api/creator-analytics": { step: "Step 3", note: "Record/refresh creator video analytics." },
  "/api/creator-publish-queue": { step: "Step 3", note: "Queue, approve, or schedule creator publish items." },
  "/api/creator-routing": { step: "Step 3", note: "Configure creator channel routing rules." },
  "/api/generate-captions": { step: "Step 3", note: "App Router generate social/video captions." },
  "/api/omni-lister/commercial-sites": { step: "Step 3", note: "Render per-site local product commercials." },
  "/api/omni-lister/cut-commercials": { step: "Step 3", note: "Cut/edit item or roundup commercials." },
  "/api/shelfline/drafts": { step: "Step 3", note: "Send approved video draft to Shelfline." },
  "/api/social/make-commercial": { step: "Step 3", note: "Create an item video/commercial locally." },
  "/api/stock-commercials": { step: "Step 3", note: "Create/manage stock commercials (category, style, banner)." },
  "/api/video-calendar": { step: "Step 3", note: "Build or update the weekly video calendar." },
  "/api/video-drafts": { step: "Step 3", note: "Create a video draft (item or roundup)." },
  "/api/video-drafts/[id]": { step: "Step 3", note: "Approve, decline, schedule, or edit a video draft." },
  "/api/video-drafts/[id]/variants": { step: "Step 3", note: "Generate or publish per-site variants of a video draft." },
  "/api/video-studio/projects": { step: "Step 3", note: "Create Video Studio project." },
  "/api/video-studio/projects/[id]": { step: "Step 3", note: "Update Video Studio project." },
  "/api/video-studio/render": { step: "Step 3", note: "Render Video Studio project to MP4." },

  // Step 4: Photo Studio (background removal, background picker, crop & brighten)
  "/api/omni-lister/remove-bg": { step: "Step 4", note: "Remove photo background (Photo Studio)." },
  "/api/omni-lister/styleframe": { step: "Step 4", note: "Apply Styleframe background/crop/brighten preset." },

  // Step 5: Accounts, Connections, YouTube Channels & Key Station
  "/api/channels/amazon/disconnect": { step: "Step 5", note: "Disconnect Amazon account." },
  "/api/channels/bonanza/fetch-token": { step: "Step 5", note: "Start Bonanza account connection (returns auth URL, never exposes token)." },
  "/api/channels/ebay/disconnect": { step: "Step 5", note: "Disconnect eBay account." },
  "/api/channels/etsy/disconnect": { step: "Step 5", note: "Disconnect Etsy account." },
  "/api/channels/facebook/test": { step: "Step 5", note: "Test Facebook connection." },
  "/api/channels/pinterest/boards": { step: "Step 5", note: "Create/select Pinterest board." },
  "/api/channels/pinterest/disconnect": { step: "Step 5", note: "Disconnect Pinterest account." },
  "/api/channels/shopify/disconnect": { step: "Step 5", note: "Disconnect Shopify account." },
  "/api/channels/test": { step: "Step 5", note: "Test a selling-site connection." },
  "/api/channels/tiktok-shop/disconnect": { step: "Step 5", note: "Disconnect TikTok Shop account." },
  "/api/channels/whatnot/connect": { step: "Step 5", note: "Connect Whatnot account (Key Station / guided connect, never expose secrets)." },
  "/api/channels/whatnot/disconnect": { step: "Step 5", note: "Disconnect Whatnot account." },
  "/api/channels/whatnot/settings": { step: "Step 5", note: "Update non-secret Whatnot draft defaults." },
  "/api/checker": { step: "Step 5", note: "Run live Checker connection/health pass." },
  "/api/shelfline/settings": { step: "Step 5", note: "Configure Shelfline connection settings." },
  "/api/signin/browser": { step: "Step 5", note: "Open Buddy browser to a site sign-in page (Buddy never types passwords)." },
  "/api/signin/check": { step: "Step 5", note: "Check sign-in status for one site." },
  "/api/signin/check-all": { step: "Step 5", note: "Check sign-in status across all sites." },
  "/api/signin/signout-everywhere": { step: "Step 5", note: "Sign out of saved browser sessions everywhere." },
  "/api/social/disconnect": { step: "Step 5", note: "Disconnect a social media account." },
  "/api/setup/auto-sync": { step: "Step 5", note: "Toggle automatic inventory sync setting." },
  "/api/setup/first-sync": { step: "Step 5", note: "Run initial onboarding sync." },
  "/api/setup/help": { step: "Step 5", note: "Ask setup guide helper." },
  "/api/setup/progress": { step: "Step 5", note: "Record setup checklist progress." },

  // Step 6: Money, Sync, Orders, Shipping Plan, Repricing, Offers & Weekly Mission Approve
  "/api/buddy/offers": { step: "Step 6", note: "Create or toggle Best Offer auto-responder rules." },
  "/api/buddy/repricing": { step: "Step 6", note: "Review, configure margin floor, approve/decline/undo repricing proposals." },
  "/api/channels/ebay/best-offers": { step: "Step 6", note: "Respond to pending eBay Best Offers." },
  "/api/channels/ebay/sync": { step: "Step 6", note: "Run eBay inventory/order sync now." },
  "/api/costs": { step: "Step 6", note: "Add or update item costs and business expenses." },
  "/api/costs/import": { step: "Step 6", note: "Import costs CSV." },
  "/api/costs/profit": { step: "Step 6", note: "Recalculate true profit ledger." },
  "/api/inventory/sync-ebay": { step: "Step 6", note: "Run eBay stock sync now." },
  "/api/inventory/sync-facebook": { step: "Step 6", note: "Run Facebook stock sync now." },
  "/api/inventory/sync-instagram": { step: "Step 6", note: "Run Instagram stock sync now." },
  "/api/inventory/sync-shopify": { step: "Step 6", note: "Run Shopify inbound stock sync." },
  "/api/inventory/sync-shopify-outbound": { step: "Step 6", note: "Push stock to Shopify." },
  "/api/listings/sync": { step: "Step 6", note: "App Router cross-channel listing sync." },
  "/api/meta/catalog-refresh": { step: "Step 6", note: "Refresh Meta commerce catalog." },
  "/api/mission": { step: "Step 6", note: "Partial: weekly_mission reads it; approving/declining weekly mission from chat is missing." },
  "/api/orders/[id]": { step: "Step 6", note: "Update order tracking/fulfillment details." },
  "/api/post-check/retry": { step: "Step 6", note: "Retry a failed marketplace post from Post Checker." },
  "/api/post-check/run": { step: "Step 6", note: "Run Post Checker audit across channels." },
  "/api/stock-alert-settings": { step: "Step 6", note: "Update stock alert thresholds and email settings." },
  "/api/stock-alerts": { step: "Step 6", note: "Acknowledge/resolve stock alerts." },

  // Post-Step-6 Backlog: Cards, Card Brain, Assistant Inbox, Sourcing, Research, Dropship, Store Return, KDP Exports, Other Modules
  "/api/app-customizer/build": { step: "Backlog", note: "Build a customized app copy." },
  "/api/app-customizer/styles": { step: "Backlog", note: "Save App Customizer style preset." },
  "/api/assistant/conversation": { step: "Backlog", note: "Update Jardins Assistant buyer conversation state." },
  "/api/assistant/decision": { step: "Backlog", note: "Approve/decline a Jardins Assistant buyer reply draft." },
  "/api/assistant/draft": { step: "Backlog", note: "Generate a Jardins Assistant buyer reply draft." },
  "/api/assistant/promises": { step: "Backlog", note: "Create or resolve a buyer promise." },
  "/api/assistant/settings": { step: "Backlog", note: "Update Jardins Assistant voice/reply settings." },
  "/api/buddy/browser": { step: "Backlog", note: "Run/manage Buddy saved browser skills." },
  "/api/buddy/builders": { step: "Backlog", note: "Partial: open/send works in chat.ts; create/delete saved builder chats missing." },
  "/api/buddy/repeat-buyer-preference": { step: "Backlog", note: "Mark a repeat buyer as opted out." },
  "/api/card-batch": { step: "Backlog", note: "Upload a batch of scanned trading cards." },
  "/api/card-batch/[id]": { step: "Backlog", note: "Edit a scanned card review row." },
  "/api/card-batch/identify": { step: "Backlog", note: "Identify scanned card crops via catalogs." },
  "/api/card-brain/actions": { step: "Backlog", note: "Execute a Card Brain batch action." },
  "/api/card-brain/batches": { step: "Backlog", note: "App Router create Card Brain batch." },
  "/api/card-brain/corrections": { step: "Backlog", note: "Add, edit, or delete Card Brain identification corrections." },
  "/api/card-brain/decisions": { step: "Backlog", note: "App Router record Card Brain sell/grade/hold decisions." },
  "/api/card-brain/graded-finder": { step: "Backlog", note: "Run or configure Card Brain 'Worth grading?' finder." },
  "/api/card-brain/offers": { step: "Backlog", note: "App Router create/update Card Brain buy offers." },
  "/api/card-brain/rules": { step: "Backlog", note: "App Router update Card Brain pricing/grading rules." },
  "/api/card-intel/buy-offer-intake": { step: "Backlog", note: "Ingest cards into buy-offer calculator." },
  "/api/card-intel/buy-offers": { step: "Backlog", note: "Create, update, or delete card buy offers." },
  "/api/card-intel/manual-prices": { step: "Backlog", note: "Save manual card price overrides." },
  "/api/card-intel/price-check": { step: "Backlog", note: "Run card-specific comps price check." },
  "/api/card-intel/pull-rates": { step: "Backlog", note: "Add or look up set pull rates." },
  "/api/card-intel/rules": { step: "Backlog", note: "Update card intel buying/pricing rules." },
  "/api/card-intel/set-lookup": { step: "Backlog", note: "Look up trading card set intelligence." },
  "/api/card-vault": { step: "Backlog", note: "Add a card to Card Vault." },
  "/api/card-vault/[id]/list-this": { step: "Backlog", note: "Create a listing draft from a vaulted card." },
  "/api/card-vault/value": { step: "Backlog", note: "Refresh Card Vault valuation." },
  "/api/council-monitor": { step: "Backlog", note: "App Router run council monitor check." },
  "/api/demand-factory": { step: "Backlog", note: "Run Demand Factory signal job." },
  "/api/dropship/find": { step: "Backlog", note: "Search dropship candidate products." },
  "/api/dropship/import": { step: "Backlog", note: "Import a dropship product draft." },
  "/api/dropship/monitor": { step: "Backlog", note: "Run dropship price/stock monitor." },
  "/api/dropship/orders": { step: "Backlog", note: "Update dropship order status." },
  "/api/identify-card": { step: "Backlog", note: "App Router identify a single trading card photo." },
  "/api/item-timeline/pinterest": { step: "Backlog", note: "Choose Pinterest board and authorize item timeline step." },
  "/api/item-timeline/retry": { step: "Backlog", note: "Retry a failed Item Follower timeline step." },
  "/api/kdp/exports/cover": { step: "Backlog", note: "App Router export KDP book cover." },
  "/api/kdp/exports/docx": { step: "Backlog", note: "App Router export KDP DOCX manuscript." },
  "/api/kdp/exports/epub": { step: "Backlog", note: "App Router export KDP EPUB." },
  "/api/kdp/exports/metadata": { step: "Backlog", note: "App Router export KDP metadata." },
  "/api/kdp/exports/pdf": { step: "Backlog", note: "App Router export KDP print-ready PDF." },
  "/api/kdp/packages": { step: "Backlog", note: "App Router create KDP book package." },
  "/api/keyword-funnel": { step: "Backlog", note: "Run/save keyword funnel analysis." },
  "/api/listofa/tools": { step: "Backlog", note: "Run Listofa helper tools." },
  "/api/research/card": { step: "Backlog", note: "Run trading card research lookup." },
  "/api/research/draft": { step: "Backlog", note: "Turn research result into a draft." },
  "/api/research/market": { step: "Backlog", note: "Run market research scan." },
  "/api/research/run": { step: "Backlog", note: "Run product research job." },
  "/api/research/sellability": { step: "Backlog", note: "Score item sellability." },
  "/api/sourcing": { step: "Backlog", note: "Save item to Sourcing Finder buy list." },
  "/api/specialist-bots": { step: "Backlog", note: "App Router trigger specialist bot monitor." },
  "/api/store-return/drop/[id]": { step: "Backlog", note: "Approve and send a Drop of the Day email." },
  "/api/store-return/owner": { step: "Backlog", note: "Update store-return loyalty discount settings." },
  "/api/store-return/site-coupon": { step: "Backlog", note: "Activate same-site return coupon." },
  "/api/tcgplayer/import": { step: "Backlog", note: "Import a TCGplayer CSV export." },
  "/api/tcgplayer/upload-file": { step: "Backlog", note: "Build TCGplayer Seller Portal upload CSV." },
  "/api/whatnot/show-prep": { step: "Backlog", note: "Save a Whatnot show-prep run list." },
  "/api/where-to-post/find": { step: "Backlog", note: "Search/discover communities in Group Finder." },
  "/api/where-to-post/recommend": { step: "Backlog", note: "Rank destination communities for a product." },
  "/api/where-to-post/registry": { step: "Backlog", note: "Add or update Where-to-Post destination registry." },
};

/**
 * Read-only (GET) API routes explicitly paired with Buddy tools in
 * lib/buddy/tools.ts (BUDDY_TOOL_ROUTES), verified to exist on disk.
 */
const COVERED_READ_ROUTES = {
  "/api/intake/ebay-preview": ["lounge_ebay_preview"],
};

/**
 * Pure parity evaluator used by scripts/test-buddy-parity.js (for both the real
 * repo and injected-fake unit tests).
 */
function evaluateActionRouteParity({
  actionRoutes,
  readRoutes = [],
  toolNames,
  coveredByRoute,
  exemptions = PARITY_EXEMPTIONS,
  knownMissing = MISSING_ACTION_ROUTES,
  maxMissing = MAX_MISSING_ACTION_ROUTES,
}) {
  const validTools = new Set(toolNames || []);
  const routeSet = new Set(actionRoutes.map((r) => r.url));
  const readRouteSet = new Set((readRoutes || []).map((r) => r.url));
  const validCoveredRouteSet = new Set([...routeSet, ...readRouteSet]);

  const unknownTools = [];
  for (const [route, tools] of Object.entries(coveredByRoute || {})) {
    for (const tool of tools || []) {
      if (!validTools.has(tool)) unknownTools.push({ route, tool });
    }
  }

  const invalidExemptions = [];
  for (const [route, entry] of Object.entries(exemptions || {})) {
    const reason = typeof entry === "string" ? entry : entry && entry.reason;
    if (typeof reason !== "string" || reason.trim().length < 5) {
      invalidExemptions.push(route);
    }
  }

  const duplicateClassifications = [];
  for (const route of routeSet) {
    const inCovered = Boolean(coveredByRoute[route] && coveredByRoute[route].length > 0);
    const inExempt = Object.prototype.hasOwnProperty.call(exemptions, route);
    const inMissing = Object.prototype.hasOwnProperty.call(knownMissing, route);
    const count = Number(inCovered) + Number(inExempt) + Number(inMissing);
    if (count > 1) {
      duplicateClassifications.push({ route, inCovered, inExempt, inMissing });
    }
  }

  const unmapped = [];
  for (const r of actionRoutes) {
    const hasTool = Boolean(coveredByRoute[r.url] && coveredByRoute[r.url].length > 0);
    const isExempt = Object.prototype.hasOwnProperty.call(exemptions, r.url);
    const isTrackedMissing = Object.prototype.hasOwnProperty.call(knownMissing, r.url);
    if (!hasTool && !isExempt && !isTrackedMissing) {
      unmapped.push(r);
    }
  }

  const staleCovered = Object.keys(coveredByRoute || {}).filter((route) => !validCoveredRouteSet.has(route));
  const staleExemptions = Object.keys(exemptions || {}).filter((route) => !routeSet.has(route));
  const staleMissing = Object.keys(knownMissing || {}).filter((route) => !routeSet.has(route));

  const missingCount = Object.keys(knownMissing || {}).length;
  const missingExceeded = typeof maxMissing === "number" && missingCount > maxMissing;

  const ok =
    unmapped.length === 0 &&
    unknownTools.length === 0 &&
    invalidExemptions.length === 0 &&
    duplicateClassifications.length === 0 &&
    staleCovered.length === 0 &&
    staleExemptions.length === 0 &&
    staleMissing.length === 0 &&
    !missingExceeded;

  return {
    ok,
    unmapped,
    unknownTools,
    invalidExemptions,
    duplicateClassifications,
    staleCovered,
    staleExemptions,
    staleMissing,
    missingCount,
    maxMissing,
    missingExceeded,
    summary: {
      totalActionRoutes: actionRoutes.length,
      covered: actionRoutes.filter((r) => coveredByRoute[r.url] && coveredByRoute[r.url].length > 0).length,
      coveredRead: (readRoutes || []).filter((r) => coveredByRoute[r.url] && coveredByRoute[r.url].length > 0).length,
      exempt: actionRoutes.filter((r) => Object.prototype.hasOwnProperty.call(exemptions, r.url)).length,
      missing: actionRoutes.filter((r) => Object.prototype.hasOwnProperty.call(knownMissing, r.url)).length,
      unmapped: unmapped.length,
    },
  };
}

module.exports = {
  normalizePath,
  pageUrlFromFile,
  apiUrlFromFile,
  detectRouteMethods,
  scanPages,
  scanApiRoutes,
  scanActionRoutes,
  PARITY_EXEMPTIONS,
  COVERED_READ_ROUTES,
  MISSING_ACTION_ROUTES,
  MAX_MISSING_ACTION_ROUTES,
  evaluateActionRouteParity,
};
