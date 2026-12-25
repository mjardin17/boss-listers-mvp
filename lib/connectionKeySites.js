"use strict";
// lib/connectionKeySites.js
// Client-safe (no server imports) definitions for the Connections screen:
// which sites take a pasted key instead of a browser sign-in, what each
// field is called, and — in plain words for every row — where the saved
// sign-in/key lives. Imported by pages/connected-accounts.js, the Buddy
// accounts helpers, the Connection Keeper and the server key vault, so the
// words stay identical everywhere. No secret VALUE belongs in this file.

const KEY_SITES = [
  {
    id: "bonanza",
    label: "Bonanza",
    keeperCheckId: "bonanza",
    // Field whose last 4 characters may be shown after a save.
    primaryField: "certId",
    fields: [
      {
        key: "devId",
        label: "Developer ID",
        secret: false,
        required: true,
        hint: "From your Bonanza developer app at api.bonanza.com.",
      },
      {
        key: "certId",
        label: "Cert ID",
        secret: true,
        required: true,
        hint: "The cert ID for the same Bonanza developer app.",
      },
      {
        key: "accessToken",
        label: "Seller access token",
        secret: true,
        required: false,
        hint: "Paste this after you approve access on Bonanza. You can add the keys first and paste the token later.",
      },
    ],
    storageText:
      "Saved encrypted in Boss Listers' secure vault (Supabase) — pasted once here on Connections, never in .env files and never shown again.",
  },
  {
    id: "facebook",
    label: "Facebook Marketplace",
    keeperCheckId: "facebook",
    primaryField: "pageAccessToken",
    fields: [
      {
        key: "pageAccessToken",
        label: "Page access token",
        secret: true,
        required: true,
        hint: "A Facebook Page access token for the Marketplace Page (from Meta Graph API Explorer).",
      },
      {
        key: "pageId",
        label: "Page ID",
        secret: false,
        required: true,
        hint: "The numeric ID of that Facebook Page.",
      },
    ],
    storageText:
      "Saved encrypted in Boss Listers' secure vault (Supabase) — pasted once here on Connections, never in .env files and never shown again.",
  },
];

const KEY_SITE_BY_ID = new Map(KEY_SITES.map((site) => [site.id, site]));

// Whatnot also takes a pasted token, but it keeps its existing encrypted
// tenant-connection store and connect route (pages/api/channels/whatnot/
// connect.js). It is listed here only so its row uses the same Add key
// button and the same plain storage wording.
const PASTE_TOKEN_ROWS = {
  whatnot: {
    label: "Whatnot",
    storageText:
      "Token saved encrypted in this workspace's secure vault (tenant connections in Supabase) after the check on this page. It is never shown again.",
  },
};

// Plain-words storage note for every Connections row, keyed by row id.
const STORAGE_TEXTS = {
  ebay: "Sign-in saved encrypted in Boss Listers' secure vault (tenant connections in Supabase). Nothing to paste or edit.",
  shopify: "Sign-in saved encrypted in Boss Listers' secure vault (tenant connections in Supabase). Nothing to paste or edit.",
  etsy: "Not used for this workspace — nothing is stored.",
  amazon: "Not used for this workspace — nothing is stored.",
  "tiktok-shop": "Not used for this workspace — nothing is stored.",
  whatnot: PASTE_TOKEN_ROWS.whatnot.storageText,
  facebook: KEY_SITES.find((site) => site.id === "facebook").storageText,
  bonanza: KEY_SITES.find((site) => site.id === "bonanza").storageText,
  pinterest:
    "Login and chosen board saved encrypted in the workspace Pinterest vault (Supabase). Boss Listers refreshes it automatically.",
  "social-tiktok": "Login tokens saved encrypted in Boss Listers' secure vault (Supabase) and refreshed automatically — no key to paste or edit.",
  "social-twitter": "Login tokens saved encrypted in Boss Listers' secure vault (Supabase) and refreshed automatically — no key to paste or edit.",
  "social-youtube": "Login tokens saved encrypted in Boss Listers' secure vault (Supabase) and refreshed automatically — no key to paste or edit.",
  "social-threads": "Login tokens saved encrypted in Boss Listers' secure vault (Supabase) and refreshed automatically — no key to paste or edit.",
  "social-linkedin": "Login tokens saved encrypted in Boss Listers' secure vault (Supabase) and refreshed automatically — no key to paste or edit.",
  "social-instagram": "Login tokens saved encrypted in Boss Listers' secure vault (Supabase) and refreshed automatically — no key to paste or edit.",
  "social-facebook": "Login tokens saved encrypted in Boss Listers' secure vault (Supabase) and refreshed automatically — no key to paste or edit.",
};

// The one primary button on each Connections row.
function actionKindForRow(id) {
  if (Object.hasOwn(STORAGE_TEXTS, id) && ["etsy", "amazon", "tiktok-shop"].includes(id)) return "none";
  if (KEY_SITE_BY_ID.has(id) || id === "whatnot") return "add_key";
  if (Object.hasOwn(STORAGE_TEXTS, id)) return "reconnect";
  return "none";
}

function storageTextForRow(id) {
  return STORAGE_TEXTS[id] || "Saved in Boss Listers' secure vault (Supabase) — never in .env files.";
}

function getKeySite(id) {
  return KEY_SITE_BY_ID.get(String(id || "").trim().toLowerCase()) || null;
}

// Only ever show the last 4 characters of a key — and only after it was
// tested and saved. Short values show nothing but dots.
function last4(value) {
  const text = String(value || "");
  if (text.trim().length <= 4) return "••••";
  return text.trim().slice(-4);
}

// Public field metadata for forms (labels/hints only — never values).
function publicKeySite(site) {
  if (!site) return null;
  return {
    id: site.id,
    label: site.label,
    storageText: site.storageText,
    fields: site.fields.map(({ key, label, secret, required, hint }) => ({ key, label, secret, required, hint })),
  };
}

module.exports = {
  KEY_SITES,
  PASTE_TOKEN_ROWS,
  STORAGE_TEXTS,
  actionKindForRow,
  storageTextForRow,
  getKeySite,
  last4,
  publicKeySite,
};
