"use strict";
// Explicit route inventory: registry test compares every page/API file on disk.
const ROUTE_ENTRIES = [
  {
    "id": "page:/ai-settings",
    "name": "/ai-settings page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/ai-settings"
  },
  {
    "id": "route:/api/ads-webhook",
    "name": "API /api/ads-webhook",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/app-customizer/build",
    "name": "API /api/app-customizer/build",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/app-customizer/checkout",
    "name": "API /api/app-customizer/checkout",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/app-customizer/dashboard",
    "name": "API /api/app-customizer/dashboard",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/app-customizer/report-error",
    "name": "API /api/app-customizer/report-error",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/app-customizer/styles",
    "name": "API /api/app-customizer/styles",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/app-customizer/webhook",
    "name": "API /api/app-customizer/webhook",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/buyer",
    "name": "API /api/assistant/buyer",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/conversation",
    "name": "API /api/assistant/conversation",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/decision",
    "name": "API /api/assistant/decision",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/draft",
    "name": "API /api/assistant/draft",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/inbox",
    "name": "API /api/assistant/inbox",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/messages",
    "name": "API /api/assistant/messages",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/overview",
    "name": "API /api/assistant/overview",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/promises",
    "name": "API /api/assistant/promises",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/assistant/settings",
    "name": "API /api/assistant/settings",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/bible",
    "name": "API /api/bible",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/ads",
    "name": "API /api/buddy/ads",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/browser/status",
    "name": "API /api/buddy/browser/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/browser",
    "name": "API /api/buddy/browser",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/builders",
    "name": "API /api/buddy/builders",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/chat",
    "name": "API /api/buddy/chat",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/confirm",
    "name": "API /api/buddy/confirm",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/connection-health",
    "name": "API /api/buddy/connection-health",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/issues",
    "name": "API /api/buddy/issues",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/lessons",
    "name": "API /api/buddy/lessons",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/live-alerts",
    "name": "API /api/buddy/live-alerts",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/lounge-updates",
    "name": "API /api/buddy/lounge-updates",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/lounge",
    "name": "API /api/buddy/lounge",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/memory",
    "name": "API /api/buddy/memory",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/messages",
    "name": "API /api/buddy/messages",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/needs-josh",
    "name": "API /api/buddy/needs-josh",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/offers",
    "name": "API /api/buddy/offers",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/photo",
    "name": "API /api/buddy/photo",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/read",
    "name": "API /api/buddy/read",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/repeat-buyer-preference",
    "name": "API /api/buddy/repeat-buyer-preference",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/repricing",
    "name": "API /api/buddy/repricing",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/buddy/variation",
    "name": "API /api/buddy/variation",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/card-vault/:id/list-this",
    "name": "API /api/card-vault/:id/list-this",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/card-vault/:id/reel",
    "name": "API /api/card-vault/:id/reel",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/card-vault",
    "name": "API /api/card-vault",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/card-vault/value",
    "name": "API /api/card-vault/value",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/amazon/callback",
    "name": "API /api/channels/amazon/callback",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/amazon/disconnect",
    "name": "API /api/channels/amazon/disconnect",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/amazon/status",
    "name": "API /api/channels/amazon/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/bonanza/create-listing",
    "name": "API /api/channels/bonanza/create-listing",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/bonanza/fetch-token",
    "name": "API /api/channels/bonanza/fetch-token",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/bonanza/status",
    "name": "API /api/channels/bonanza/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/account-deletion",
    "name": "API /api/channels/ebay/account-deletion",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/best-offers",
    "name": "API /api/channels/ebay/best-offers",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/callback",
    "name": "API /api/channels/ebay/callback",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/category-suggest",
    "name": "API /api/channels/ebay/category-suggest",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/create-listing",
    "name": "API /api/channels/ebay/create-listing",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/disconnect",
    "name": "API /api/channels/ebay/disconnect",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/policies",
    "name": "API /api/channels/ebay/policies",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/status",
    "name": "API /api/channels/ebay/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/ebay/sync",
    "name": "API /api/channels/ebay/sync",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/etsy/callback",
    "name": "API /api/channels/etsy/callback",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/etsy/create-listing",
    "name": "API /api/channels/etsy/create-listing",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/etsy/disconnect",
    "name": "API /api/channels/etsy/disconnect",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/etsy/status",
    "name": "API /api/channels/etsy/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/facebook/create-listing",
    "name": "API /api/channels/facebook/create-listing",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/facebook/status",
    "name": "API /api/channels/facebook/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/facebook/test",
    "name": "API /api/channels/facebook/test",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels",
    "name": "API /api/channels",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/instagram/status",
    "name": "API /api/channels/instagram/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/manual-package",
    "name": "API /api/channels/manual-package",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/manual-status",
    "name": "API /api/channels/manual-status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/payhip/webhook",
    "name": "API /api/channels/payhip/webhook",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/shopify/callback",
    "name": "API /api/channels/shopify/callback",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/shopify/disconnect",
    "name": "API /api/channels/shopify/disconnect",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/shopify/status",
    "name": "API /api/channels/shopify/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/status",
    "name": "API /api/channels/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/test",
    "name": "API /api/channels/test",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/tiktok-shop/callback",
    "name": "API /api/channels/tiktok-shop/callback",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/tiktok-shop/disconnect",
    "name": "API /api/channels/tiktok-shop/disconnect",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/tiktok-shop/status",
    "name": "API /api/channels/tiktok-shop/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/whatnot/create-listing",
    "name": "API /api/channels/whatnot/create-listing",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/channels/whatnot/status",
    "name": "API /api/channels/whatnot/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/checker",
    "name": "API /api/checker",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/costs/import",
    "name": "API /api/costs/import",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/costs/profit",
    "name": "API /api/costs/profit",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/costs",
    "name": "API /api/costs",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/cron/checker",
    "name": "API /api/cron/checker",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/cron/morning-run",
    "name": "API /api/cron/morning-run",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/debug-buckets",
    "name": "API /api/debug-buckets",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/dropship/cron",
    "name": "API /api/dropship/cron",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/dropship/dashboard",
    "name": "API /api/dropship/dashboard",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/dropship/find",
    "name": "API /api/dropship/find",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/dropship/import",
    "name": "API /api/dropship/import",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/dropship/monitor",
    "name": "API /api/dropship/monitor",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/dropship/orders",
    "name": "API /api/dropship/orders",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/ads/:decision",
    "name": "API /api/empire/ads/:decision",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/books/draft",
    "name": "API /api/empire/books/draft",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/builders",
    "name": "API /api/empire/builders",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/bundles/:decision",
    "name": "API /api/empire/bundles/:decision",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/card-orders",
    "name": "API /api/empire/card-orders",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/checker",
    "name": "API /api/empire/checker",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/event",
    "name": "API /api/empire/event",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/health",
    "name": "API /api/empire/health",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/issues",
    "name": "API /api/empire/issues",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/item-edit",
    "name": "API /api/empire/item-edit",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/listings",
    "name": "API /api/empire/listings",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/messages/:decision",
    "name": "API /api/empire/messages/:decision",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/money",
    "name": "API /api/empire/money",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/overview",
    "name": "API /api/empire/overview",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/platforms",
    "name": "API /api/empire/platforms",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/repricing/:decision",
    "name": "API /api/empire/repricing/:decision",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/sales",
    "name": "API /api/empire/sales",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/shipping/:decision",
    "name": "API /api/empire/shipping/:decision",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/empire/stock/add",
    "name": "API /api/empire/stock/add",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/gift-cards",
    "name": "API /api/gift-cards",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/google-visibility",
    "name": "API /api/google-visibility",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/health",
    "name": "API /api/health",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/home",
    "name": "API /api/home",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/intake/decide",
    "name": "API /api/intake/decide",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/intake",
    "name": "API /api/intake",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/intake/run",
    "name": "API /api/intake/run",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/analyze-product-image",
    "name": "API /api/inventory/analyze-product-image",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/ebay-sync-status",
    "name": "API /api/inventory/ebay-sync-status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/ebay-webhook",
    "name": "API /api/inventory/ebay-webhook",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/post-to-platforms",
    "name": "API /api/inventory/post-to-platforms",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/sync-ebay",
    "name": "API /api/inventory/sync-ebay",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/sync-facebook",
    "name": "API /api/inventory/sync-facebook",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/sync-instagram",
    "name": "API /api/inventory/sync-instagram",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/sync-shopify-outbound",
    "name": "API /api/inventory/sync-shopify-outbound",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory/sync-shopify",
    "name": "API /api/inventory/sync-shopify",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/inventory",
    "name": "API /api/inventory",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/kdp/book-draft",
    "name": "API /api/kdp/book-draft",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/listings/suggest",
    "name": "API /api/listings/suggest",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/listings/variation-drafts",
    "name": "API /api/listings/variation-drafts",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/listofa/tools",
    "name": "API /api/listofa/tools",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/local-ai/models",
    "name": "API /api/local-ai/models",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/local-ai/status",
    "name": "API /api/local-ai/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/market/search",
    "name": "API /api/market/search",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/meta/catalog-refresh",
    "name": "API /api/meta/catalog-refresh",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/my-store/attribution",
    "name": "API /api/my-store/attribution",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/my-store",
    "name": "API /api/my-store",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/oauth/:platform/callback",
    "name": "API /api/oauth/:platform/callback",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/oauth/authorize",
    "name": "API /api/oauth/authorize",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/omni-lister/analyze",
    "name": "API /api/omni-lister/analyze",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/omni-lister/commercial-sites",
    "name": "API /api/omni-lister/commercial-sites",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/omni-lister/copywrite",
    "name": "API /api/omni-lister/copywrite",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/omni-lister/cut-commercials",
    "name": "API /api/omni-lister/cut-commercials",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/omni-lister/ingest-url",
    "name": "API /api/omni-lister/ingest-url",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/omni-lister/remove-bg",
    "name": "API /api/omni-lister/remove-bg",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/omni-lister/save",
    "name": "API /api/omni-lister/save",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/omni-lister/styleframe",
    "name": "API /api/omni-lister/styleframe",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/orders/:id",
    "name": "API /api/orders/:id",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/orders",
    "name": "API /api/orders",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/outpost/checkout",
    "name": "API /api/outpost/checkout",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/outpost/webhook",
    "name": "API /api/outpost/webhook",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/post-everything",
    "name": "API /api/post-everything",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/price-signals",
    "name": "API /api/price-signals",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/products/:sku",
    "name": "API /api/products/:sku",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/public/app-icon",
    "name": "API /api/public/app-icon",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/research/card",
    "name": "API /api/research/card",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/research/draft",
    "name": "API /api/research/draft",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/research/market",
    "name": "API /api/research/market",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/research/run",
    "name": "API /api/research/run",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/research/sellability",
    "name": "API /api/research/sellability",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/social/disconnect",
    "name": "API /api/social/disconnect",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/social/make-commercial",
    "name": "API /api/social/make-commercial",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/social/post-video",
    "name": "API /api/social/post-video",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/social/status",
    "name": "API /api/social/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/social/tiktok-creator",
    "name": "API /api/social/tiktok-creator",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/sourcing",
    "name": "API /api/sourcing",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/status",
    "name": "API /api/status",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/stock-alert-settings",
    "name": "API /api/stock-alert-settings",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/stock-alerts",
    "name": "API /api/stock-alerts",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/stock",
    "name": "API /api/stock",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/storefronts/action",
    "name": "API /api/storefronts/action",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/storefronts-all",
    "name": "API /api/storefronts-all",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/storefronts",
    "name": "API /api/storefronts",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "route:/api/uploads/image",
    "name": "API /api/uploads/image",
    "group": "API routes",
    "proof": "Registered endpoint; execution is not attempted because route side effects vary.",
    "checkType": "cannot_check",
    "reason": "Route execution may read private records or trigger writes; no safe generic fixture exists."
  },
  {
    "id": "page:/app-customizer-sales",
    "name": "/app-customizer-sales page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/app-customizer-sales"
  },
  {
    "id": "page:/app-customizer",
    "name": "/app-customizer page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/app-customizer"
  },
  {
    "id": "page:/assistant",
    "name": "/assistant page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/assistant"
  },
  {
    "id": "page:/bible",
    "name": "/bible page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/bible"
  },
  {
    "id": "page:/buddy-live",
    "name": "/buddy-live page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/buddy-live"
  },
  {
    "id": "page:/buddy-memory",
    "name": "/buddy-memory page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/buddy-memory"
  },
  {
    "id": "page:/capture",
    "name": "/capture page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/capture"
  },
  {
    "id": "page:/card-scan",
    "name": "/card-scan page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/card-scan"
  },
  {
    "id": "page:/card-vault",
    "name": "/card-vault page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/card-vault"
  },
  {
    "id": "page:/cards",
    "name": "/cards page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/cards"
  },
  {
    "id": "page:/channels/amazon-callback",
    "name": "/channels/amazon-callback page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/channels/amazon-callback"
  },
  {
    "id": "page:/channels/create-listing",
    "name": "/channels/create-listing page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/channels/create-listing"
  },
  {
    "id": "page:/channels/ebay-callback",
    "name": "/channels/ebay-callback page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/channels/ebay-callback"
  },
  {
    "id": "page:/channels/etsy-callback",
    "name": "/channels/etsy-callback page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/channels/etsy-callback"
  },
  {
    "id": "page:/channels/shopify-callback",
    "name": "/channels/shopify-callback page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/channels/shopify-callback"
  },
  {
    "id": "page:/channels/tiktok-shop-callback",
    "name": "/channels/tiktok-shop-callback page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/channels/tiktok-shop-callback"
  },
  {
    "id": "page:/channels",
    "name": "/channels page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/channels"
  },
  {
    "id": "page:/checker",
    "name": "/checker page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/checker"
  },
  {
    "id": "page:/command",
    "name": "/command page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/command"
  },
  {
    "id": "page:/connected-accounts",
    "name": "/connected-accounts page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/connected-accounts"
  },
  {
    "id": "page:/costs",
    "name": "/costs page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/costs"
  },
  {
    "id": "page:/dropship",
    "name": "/dropship page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/dropship"
  },
  {
    "id": "page:/gift-cards",
    "name": "/gift-cards page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/gift-cards"
  },
  {
    "id": "page:/google-visibility",
    "name": "/google-visibility page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/google-visibility"
  },
  {
    "id": "page:/history",
    "name": "/history page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/history"
  },
  {
    "id": "page:/home",
    "name": "/home page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/home"
  },
  {
    "id": "page:/inbox",
    "name": "/inbox page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/inbox"
  },
  {
    "id": "page:/inventory/add-product",
    "name": "/inventory/add-product page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/inventory/add-product"
  },
  {
    "id": "page:/inventory",
    "name": "/inventory page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/inventory"
  },
  {
    "id": "page:/kdp-book-engine",
    "name": "/kdp-book-engine page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/kdp-book-engine"
  },
  {
    "id": "page:/listofa",
    "name": "/listofa page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/listofa"
  },
  {
    "id": "page:/login",
    "name": "/login page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/login"
  },
  {
    "id": "page:/my-store/attribution",
    "name": "/my-store/attribution page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/my-store/attribution"
  },
  {
    "id": "page:/my-store-attribution",
    "name": "/my-store-attribution page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/my-store-attribution"
  },
  {
    "id": "page:/my-store",
    "name": "/my-store page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/my-store"
  },
  {
    "id": "page:/omni-lister",
    "name": "/omni-lister page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/omni-lister"
  },
  {
    "id": "page:/orders",
    "name": "/orders page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/orders"
  },
  {
    "id": "page:/post",
    "name": "/post page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/post"
  },
  {
    "id": "page:/privacy",
    "name": "/privacy page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/privacy"
  },
  {
    "id": "page:/research",
    "name": "/research page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/research"
  },
  {
    "id": "page:/social",
    "name": "/social page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/social"
  },
  {
    "id": "page:/sourcing",
    "name": "/sourcing page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/sourcing"
  },
  {
    "id": "page:/stock",
    "name": "/stock page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/stock"
  },
  {
    "id": "page:/storefronts-all",
    "name": "/storefronts-all page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/storefronts-all"
  },
  {
    "id": "page:/storefronts",
    "name": "/storefronts page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/storefronts"
  },
  {
    "id": "page:/styleframe",
    "name": "/styleframe page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/styleframe"
  },
  {
    "id": "page:/terms",
    "name": "/terms page",
    "group": "Pages",
    "proof": "Route is present in the Next.js page tree.",
    "checkType": "page_loads",
    "path": "/terms"
  }
];

module.exports = { ROUTE_ENTRIES };
